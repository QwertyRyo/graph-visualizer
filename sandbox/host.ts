import {
  APP_ORIGINS,
  ConnectMessageSchema,
  RUNTIME_LOAD_TIMEOUT_MS,
  RunRequestSchema,
  SANDBOX_ORIGINS,
  TOKEN_PATTERN,
  type RunRequest,
  type SandboxMessage,
} from "../src/domain/sandbox/messages";
import { MAX_OUTPUT_CHARS } from "../src/domain/sandbox/protocol";
import type { WorkerMessage, WorkerRequest } from "./runtimes/python.worker";
import { WORKER_PATHS, type SiteMode } from "./site";

// The sandbox page, inside the app's <iframe sandbox="allow-scripts">: an opaque origin with no
// storage. It never runs user code itself. It starts one worker per run, enforces the time limit,
// and passes the worker's output to the app as data over a private MessagePort.

const mode: SiteMode = import.meta.env.DEV ? "development" : "production";
const appOrigins: readonly string[] = [...APP_ORIGINS[mode], ...(mode === "production" ? APP_ORIGINS.development : [])];

// the token is for the handshake only: gone from the URL before any code runs
const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname + location.search);

let port: MessagePort | null = null;
let current: { runId: string; worker: Worker; workerUrl: string; timer: ReturnType<typeof setTimeout>; outputChars: number } | null = null;

function send(message: SandboxMessage) {
  port?.postMessage(message);
}

// A worker can't load a script from another origin, and an opaque origin is never the same as any
// other, so start it from a blob: URL that imports the real script. It inherits this page's CSP.
// The blob is a *classic* worker: Chromium won't start a module worker from a blob:null/ URL.
// It removes importScripts (Pyodide refuses classic workers by probing for it, and user code
// doesn't need it), then loads the real worker, an ES module, with import().
function startWorker(): { worker: Worker; workerUrl: string } {
  const script = new URL(WORKER_PATHS[mode], SANDBOX_ORIGINS[mode]).href;
  const bootstrap = [
    "self.importScripts = undefined;",
    `import(${JSON.stringify(script)}).catch((error) => postMessage({ type: "done", outcome: "crashed", message: "Python couldn't load: " + error }));`,
  ].join("\n");
  const workerUrl = URL.createObjectURL(new Blob([bootstrap], { type: "text/javascript" }));
  return { worker: new Worker(workerUrl), workerUrl };
}

function finish(runId: string, outcome: Extract<SandboxMessage, { type: "done" }>["outcome"], message?: string, errorLine?: number) {
  if (!current || current.runId !== runId) return;
  clearTimeout(current.timer);
  current.worker.terminate();
  URL.revokeObjectURL(current.workerUrl);
  current = null;
  send({ type: "done", runId, outcome, ...(message ? { message: message.slice(0, 10_000) } : {}), ...(errorLine ? { errorLine } : {}) });
}

function startRun(request: RunRequest) {
  if (current) finish(current.runId, "crashed", "Stopped by a newer run.");
  const { runId, source, input, timeLimitMs } = request;
  const { worker, workerUrl } = startWorker();
  const seconds = (milliseconds: number) => `${milliseconds / 1000} s`;
  const loadTimer = setTimeout(
    () => finish(runId, "crashed", `Python didn't start within ${seconds(RUNTIME_LOAD_TIMEOUT_MS)}.`),
    RUNTIME_LOAD_TIMEOUT_MS,
  );
  current = { runId, worker, workerUrl, timer: loadTimer, outputChars: 0 };

  worker.addEventListener("message", (event: MessageEvent<WorkerMessage>) => {
    if (!current || current.runId !== runId) return;
    // the worker runs user code, so its messages are checked like any other input
    const message = event.data as Partial<WorkerMessage> | null;
    switch (message?.type) {
      case "loaded":
        worker.postMessage({ source, input } satisfies WorkerRequest);
        return;
      case "running":
        clearTimeout(current.timer);
        current.timer = setTimeout(
          () => finish(runId, "timeout", `Stopped after ${seconds(timeLimitMs)}, the time limit.`),
          timeLimitMs,
        );
        send({ type: "phase", runId, phase: "running" });
        return;
      case "output": {
        const lines = Array.isArray(message.lines) ? message.lines.filter((line): line is string => typeof line === "string") : [];
        for (let start = 0; start < lines.length; start += 200) {
          const chunk = lines.slice(start, start + 200).map((line) => line.slice(0, MAX_OUTPUT_CHARS));
          current.outputChars += chunk.reduce((total, line) => total + line.length + 1, 0);
          if (current.outputChars > MAX_OUTPUT_CHARS) {
            finish(runId, "output_limit", `Output stopped at ${MAX_OUTPUT_CHARS.toLocaleString("en-US")} characters.`);
            return;
          }
          send({ type: "output", runId, lines: chunk });
        }
        return;
      }
      case "done": {
        const outcome = message.outcome === "ok" || message.outcome === "error" || message.outcome === "output_limit" ? message.outcome : "crashed";
        const text = typeof message.message === "string" ? message.message : undefined;
        const line = Number.isInteger(message.errorLine) && message.errorLine! > 0 ? message.errorLine : undefined;
        finish(runId, outcome, text, line);
        return;
      }
    }
  });
  // a failed script load or an uncaught error outside Python
  worker.addEventListener("error", (event) => {
    event.preventDefault();
    finish(runId, "crashed", "The sandbox crashed, probably out of memory.");
  });
  send({ type: "phase", runId, phase: "loading" });
}

function onPortMessage(event: MessageEvent) {
  const parsed = RunRequestSchema.safeParse(event.data);
  if (parsed.success) startRun(parsed.data);
}

window.addEventListener("message", (event) => {
  if (port || event.source !== window.parent || !appOrigins.includes(event.origin)) return;
  if (!ConnectMessageSchema.safeParse(event.data).success || !event.ports[0]) return;
  port = event.ports[0];
  port.onmessage = onPortMessage;
});

if (TOKEN_PATTERN.test(token)) window.parent.postMessage({ type: "ready", token }, "*");
