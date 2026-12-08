import { nanoid } from "nanoid";
import {
  DEFAULT_TIME_LIMIT_MS,
  ReadyMessageSchema,
  RUNTIME_LOAD_TIMEOUT_MS,
  SANDBOX_ORIGINS,
  SandboxMessageSchema,
  type Outcome,
  type RunRequest,
} from "../../domain/sandbox/messages";
import { MAX_OUTPUT_CHARS } from "../../domain/sandbox/protocol";

// Owns the hidden sandbox iframe that runs Python. The iframe has an opaque origin
// (sandbox="allow-scripts", no allow-same-origin), so its messages arrive with origin "null" and
// the origin can't identify it. Instead the app hands it a one-time token in the URL fragment and
// accepts `ready` only from this iframe's window carrying that token, then talks to it over a
// private MessagePort. See src/domain/sandbox/messages.ts.

export const SANDBOX_ORIGIN = import.meta.env.VITE_SANDBOX_ORIGIN ?? (import.meta.env.DEV ? SANDBOX_ORIGINS.development : SANDBOX_ORIGINS.production);

const HANDSHAKE_TIMEOUT_MS = 20_000;
// how much later than the sandbox's own limit the app gives up on it
const WATCHDOG_GRACE_MS = 2_000;

export type PythonRunResult = {
  lines: string[];
  outcome: Outcome;
  message: string | null;
  errorLine: number | null;
};

type Pending = {
  runId: string;
  lines: string[];
  chars: number;
  timer: ReturnType<typeof setTimeout>;
  timeLimitMs: number;
  onPhase: (phase: "loading" | "running") => void;
  resolve: (result: PythonRunResult) => void;
};

class PythonSandbox {
  private iframe: HTMLIFrameElement | null = null;
  private port: Promise<MessagePort> | null = null;
  private pending: Pending | null = null;
  private teardown: (() => void) | null = null;

  // the iframe and its port, built on first use and again after a crash
  private connect(): Promise<MessagePort> {
    if (this.port) return this.port;
    const token = nanoid(32);
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("allow", "");
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("referrerpolicy", "no-referrer");
    iframe.tabIndex = -1;
    iframe.title = "Python sandbox";
    iframe.dataset.testid = "python-sandbox";
    Object.assign(iframe.style, { position: "absolute", width: "0", height: "0", border: "0", visibility: "hidden" });
    iframe.src = `${SANDBOX_ORIGIN}/#${token}`;
    this.iframe = iframe;

    this.port = new Promise<MessagePort>((resolve, reject) => {
      let loads = 0;
      const timer = setTimeout(() => {
        this.crash("The sandbox didn't start. Check your connection, then run again.");
        reject(new Error("handshake timed out"));
      }, HANDSHAKE_TIMEOUT_MS);

      const onMessage = (event: MessageEvent) => {
        if (event.source !== iframe.contentWindow) return;
        const ready = ReadyMessageSchema.safeParse(event.data);
        if (!ready.success || ready.data.token !== token) return;
        window.removeEventListener("message", onMessage);
        clearTimeout(timer);
        const channel = new MessageChannel();
        channel.port1.onmessage = (message) => this.onPortMessage(message.data);
        // the one message sent to "*": an opaque origin can't be named, and it carries no user data
        iframe.contentWindow?.postMessage({ type: "connect" }, "*", [channel.port2]);
        resolve(channel.port1);
      };
      // a second load means the iframe navigated away: its new page must never be trusted
      const onLoad = () => {
        if (++loads > 1) this.crash("The sandbox was replaced. Run again.");
      };
      window.addEventListener("message", onMessage);
      iframe.addEventListener("load", onLoad);
      this.teardown = () => {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        iframe.removeEventListener("load", onLoad);
      };
    });
    // the rejection reaches run(); nothing else waits on it
    this.port.catch(() => {});
    document.body.append(iframe);
    return this.port;
  }

  private onPortMessage(data: unknown) {
    const parsed = SandboxMessageSchema.safeParse(data);
    const pending = this.pending;
    if (!parsed.success || !pending || parsed.data.runId !== pending.runId) return;
    const message = parsed.data;
    switch (message.type) {
      case "phase":
        pending.onPhase(message.phase);
        if (message.phase === "running") this.arm(pending.timeLimitMs + WATCHDOG_GRACE_MS);
        return;
      case "output":
        for (const line of message.lines) {
          pending.chars += line.length + 1;
          if (pending.chars > MAX_OUTPUT_CHARS) return;
          pending.lines.push(line);
        }
        return;
      case "done":
        this.settle({ outcome: message.outcome, message: message.message ?? null, errorLine: message.errorLine ?? null });
        return;
    }
  }

  // if the sandbox goes quiet past its own limits, it crashed (or hung): rebuild it
  private arm(milliseconds: number) {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.timer = setTimeout(() => this.crash("The sandbox crashed, probably out of memory."), milliseconds);
  }

  private settle(result: Omit<PythonRunResult, "lines">) {
    const pending = this.pending;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending = null;
    pending.resolve({ lines: pending.lines, ...result });
  }

  private crash(message: string) {
    this.destroy();
    this.settle({ outcome: "crashed", message, errorLine: null });
  }

  // throws the iframe away; the next run builds a fresh one
  destroy() {
    this.teardown?.();
    this.teardown = null;
    this.iframe?.remove();
    this.iframe = null;
    this.port = null;
  }

  run(source: string, input: string, onPhase: (phase: "loading" | "running") => void): Promise<PythonRunResult> {
    if (this.pending) this.stop();
    const runId = nanoid();
    const timeLimitMs = DEFAULT_TIME_LIMIT_MS;
    const result = new Promise<PythonRunResult>((resolve) => {
      this.pending = { runId, lines: [], chars: 0, timer: setTimeout(() => {}, 0), timeLimitMs, onPhase, resolve };
    });
    // loading Python the first time can take a while on a slow connection
    this.arm(HANDSHAKE_TIMEOUT_MS + RUNTIME_LOAD_TIMEOUT_MS + WATCHDOG_GRACE_MS);
    // not awaited: a run stopped during the handshake must settle even though the port never comes
    this.connect().then(
      (port) => {
        if (this.pending?.runId !== runId) return;
        const request: RunRequest = { type: "run", runId, language: "python", source, input, timeLimitMs };
        port.postMessage(request);
      },
      // crash() has settled the run already
      () => {},
    );
    return result;
  }

  // ends the current run now: the sandbox is rebuilt for the next one
  stop() {
    if (!this.pending) return;
    this.destroy();
    this.settle({ outcome: "crashed", message: "Stopped.", errorLine: null });
  }
}

export const pythonSandbox = new PythonSandbox();
