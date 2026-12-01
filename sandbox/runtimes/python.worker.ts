import { loadPyodide } from "pyodide";
import { MAX_OUTPUT_CHARS } from "../../src/domain/sandbox/protocol";
import { OUTPUT_BATCH_LINES, type Outcome } from "../../src/domain/sandbox/messages";
import { PYODIDE_PATH } from "../site";
import graphHelper from "./graph.py?raw";

// Runs one Python program and is then terminated: one worker per run, so nothing carries over.
// User code runs only here, never on the sandbox page. Don't try to restrict Python from inside
// Python (`import js` reaches this whole worker): the page's CSP, inherited by this worker,
// blocks the network, and the opaque origin leaves no storage to reach.

// --- what the sandbox page and this worker send each other
export type WorkerRequest = { source: string; input: string };
export type WorkerMessage =
  // listening: the page sends the request only now, since this module loads after the worker starts
  | { type: "loaded" }
  | { type: "running" }
  | { type: "output"; lines: string[] }
  | { type: "done"; outcome: Outcome; message?: string; errorLine?: number };

// A guardrail against accidental blowups, not a security boundary: Pyodide treats a failed grow
// as out of memory, so Python raises MemoryError and the tab survives.
const MEMORY_CAP_BYTES = 512 * 1024 * 1024;
const WASM_PAGE_BYTES = 65_536;
const FLUSH_EVERY_MS = 100;
const MAX_MESSAGE_CHARS = 10_000;
const FILE_NAME = "main.py";

const growMemory = WebAssembly.Memory.prototype.grow;
WebAssembly.Memory.prototype.grow = function (pages: number) {
  if (this.buffer.byteLength + pages * WASM_PAGE_BYTES > MEMORY_CAP_BYTES) {
    throw new RangeError(`WebAssembly memory is capped at ${MEMORY_CAP_BYTES / 1024 / 1024} MB`);
  }
  return growMemory.call(this, pages);
};

// this file is typed against the DOM; a dedicated worker's scope has the same postMessage shape
const scope = globalThis as unknown as {
  postMessage(message: WorkerMessage): void;
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerRequest>) => void, options?: { once: boolean }): void;
};
const post = (message: WorkerMessage) => scope.postMessage(message);

class OutputLimit extends Error {}
class MissingTraverse extends Error {}

let batch: string[] = [];
let lastFlush = Date.now();
let outputChars = 0;
let stopped = false;

function flush() {
  if (batch.length === 0) return;
  post({ type: "output", lines: batch });
  batch = [];
  lastFlush = Date.now();
}

// Python blocks this thread while it runs, so batches go out by size and by time, never on a timer
function writeLine(line: string) {
  if (stopped) throw new OutputLimit();
  outputChars += line.length + 1;
  if (outputChars > MAX_OUTPUT_CHARS) {
    stopped = true;
    flush();
    post({ type: "done", outcome: "output_limit", message: `Output stopped at ${MAX_OUTPUT_CHARS.toLocaleString("en-US")} characters.` });
    throw new OutputLimit();
  }
  batch.push(line);
  if (batch.length >= OUTPUT_BATCH_LINES || Date.now() - lastFlush >= FLUSH_EVERY_MS) flush();
}

// the last line of main.py the traceback mentions: where the error happened in the user's code
function errorLine(traceback: string): number | undefined {
  const lines = [...traceback.matchAll(new RegExp(`File "${FILE_NAME}", line (\\d+)`, "g"))];
  const last = lines[lines.length - 1];
  return last ? Number(last[1]) : undefined;
}

// drops Pyodide's own frames above the user's, so the traceback starts at main.py
function cleanTraceback(traceback: string): string {
  const lines = traceback.trimEnd().split("\n");
  const first = lines.findIndex((line) => line.includes(`File "${FILE_NAME}"`));
  const kept = first > 0 ? ["Traceback (most recent call last):", ...lines.slice(first)] : lines;
  return kept.join("\n").slice(-MAX_MESSAGE_CHARS);
}

// sys.exit() and sys.exit(0) end the program normally
const cleanExit = (traceback: string) => /^SystemExit(: (0|None))?$/m.test(traceback.trimEnd().split("\n").pop() ?? "");

async function run({ source, input }: WorkerRequest) {
  let stdinRead = false;
  const stderr: string[] = [];
  const pyodide = await loadPyodide({
    // this worker starts from a blob: URL, so resolve against the script's own URL on the sandbox site
    indexURL: new URL(PYODIDE_PATH, import.meta.url).href,
  });
  pyodide.setStdout({ batched: writeLine });
  pyodide.setStderr({ batched: (line: string) => void stderr.push(line) });
  // the whole graph at once, then end of file
  pyodide.setStdin({
    stdin: () => {
      if (stdinRead) return null;
      stdinRead = true;
      return input;
    },
  });
  pyodide.FS.writeFile(`/home/pyodide/graph.py`, graphHelper);
  pyodide.FS.writeFile(`/home/pyodide/${FILE_NAME}`, source);

  post({ type: "running" });
  try {
    const globals = pyodide.globals.get("dict")();
    await pyodide.runPythonAsync(source, { globals, filename: FILE_NAME });
    // like the built-in algorithms: the program is a function, run on the graph the user drew
    if (!globals.has("traverse")) throw new MissingTraverse();
    // traverse may be async (to await JavaScript promises); either way, wait for it
    await pyodide.runPythonAsync(
      "import graph as __judge_graph, inspect as __judge_inspect\n" +
        "__judge_result = __judge_graph._call_traverse(traverse)\n" +
        "if __judge_inspect.isawaitable(__judge_result):\n    await __judge_result\n",
      { globals, filename: "<judge>" },
    );
    if (stopped) return;
    flush();
    const message = stderr.join("\n").slice(-MAX_MESSAGE_CHARS);
    post({ type: "done", outcome: "ok", ...(message ? { message } : {}) });
  } catch (error) {
    if (stopped || error instanceof OutputLimit) return;
    flush();
    if (error instanceof MissingTraverse) {
      post({ type: "done", outcome: "error", message: "Define a function traverse(graph, start): the sandbox calls it with the graph you drew." });
      return;
    }
    const traceback = error instanceof Error ? error.message : String(error);
    if (cleanExit(traceback)) {
      post({ type: "done", outcome: "ok" });
      return;
    }
    const line = errorLine(traceback);
    post({ type: "done", outcome: "error", message: cleanTraceback(traceback), ...(line ? { errorLine: line } : {}) });
  }
}

scope.addEventListener(
  "message",
  (event) => {
    run(event.data).catch((error: unknown) => {
      post({ type: "done", outcome: "crashed", message: `Python couldn't start: ${error instanceof Error ? error.message : String(error)}` });
    });
  },
  { once: true },
);
post({ type: "loaded" });
