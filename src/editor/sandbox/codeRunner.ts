import { create } from "zustand";
import { JUDGE_LIMITS, JAVA_HEAP_MB, type Verdict } from "../../domain/sandbox/judge";
import type { Outcome } from "../../domain/sandbox/messages";
import { parseOutput, serializeGraph } from "../../domain/sandbox/protocol";
import { saveDraft } from "../persistence/draft";
import { useEditorStore } from "../store";
import { JudgeError, runOnJudge } from "./judgeClient";
import { pythonSandbox } from "./pythonClient";
import { hasFrame } from "./functionFrame";
import { CODE_LANGUAGES, STARTER_CODE, type CodeLanguage } from "./languages";

// Runs the code panel's program and turns its output into a run for the player: Python in the
// sandbox iframe, C++ and Java on the server judge. Both return raw output, which parseOutput
// checks against the graph, so there is one place where output is trusted or not.

export type RunPhase = "idle" | "loading" | "queued" | "running";

export type Report = {
  tone: "ok" | "warning" | "error";
  title: string;
  // a traceback, compiler errors, or why the program was stopped
  detail: string | null;
  errorLine: number | null;
  console: string[];
  steps: number;
};

type CodeState = {
  open: boolean;
  language: CodeLanguage;
  phase: RunPhase;
  report: Report | null;
};

export const useCodePanel = create<CodeState>(() => ({ open: false, language: "python", phase: "idle", report: null }));

export const DRAWER_WIDTH = "min(34rem, 100vw - 6rem)";

// how much of the right edge the code drawer takes, tab and margin included: the playback bar and
// the zoom controls stay clear of it (EditorPage sets it as --code-drawer)
export const CODE_DRAWER_SPACE = {
  open: `calc(${DRAWER_WIDTH} + 3.75rem)`,
  closed: "3.75rem",
} as const;

export const openCodePanel = () => useCodePanel.setState({ open: true });
export const closeCodePanel = () => useCodePanel.setState({ open: false });
export const toggleCodePanel = () => useCodePanel.setState((s) => ({ open: !s.open }));
export const setCodeLanguage = (language: CodeLanguage) => useCodePanel.setState({ language, report: null });

export const LIMITS_TEXT: Record<CodeLanguage, string> = {
  python: "2 s, 512 MB",
  cpp: `${JUDGE_LIMITS.cpp.run.cpuSeconds} s CPU, ${JUDGE_LIMITS.cpp.run.memoryMb} MB`,
  java: `${JUDGE_LIMITS.java.run.cpuSeconds} s CPU, ${JAVA_HEAP_MB} MB heap`,
};

// --- drafts, one per language, so a crashed tab or a reload loses nothing
const draftKey = (language: CodeLanguage) => `graph-visualizer:code:${language}`;

// a draft without the locked traverse() frame (one saved before it existed) can't be edited, so
// the language's empty starter replaces it
export function loadCode(language: CodeLanguage): string {
  const template = STARTER_CODE[language];
  try {
    const draft = localStorage.getItem(draftKey(language));
    return draft !== null && hasFrame(language, draft) ? draft : template;
  } catch {
    return template;
  }
}

export function saveCode(language: CodeLanguage, source: string): void {
  try {
    localStorage.setItem(draftKey(language), source);
  } catch {
    // storage full or blocked: the code stays in the editor
  }
}

export const isCodeLanguage = (value: string): value is CodeLanguage => (CODE_LANGUAGES as readonly string[]).includes(value);

// --- running
type Finished = { lines: string[]; title: string; tone: Report["tone"]; detail: string | null; errorLine: number | null };

const PYTHON_TITLES: Record<Outcome, string> = {
  ok: "Done",
  error: "Error",
  timeout: "Time limit",
  output_limit: "Too much output",
  crashed: "Sandbox crashed",
};

const VERDICT_TITLES: Record<Verdict, string> = {
  ok: "Done",
  compile_error: "Compile error",
  runtime_error: "Runtime error",
  timeout: "Time limit",
  memory: "Memory limit",
  output_limit: "Too much output",
};

let current: { id: number; stop: () => void } | null = null;
let nextId = 1;

function splitOutput(stdout: string): string[] {
  const lines = stdout.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

async function runPython(source: string, input: string): Promise<Finished> {
  const result = await pythonSandbox.run(source, input, (phase) => useCodePanel.setState({ phase }));
  const where = result.outcome === "error" && result.errorLine ? ` on line ${result.errorLine}` : "";
  return {
    lines: result.lines,
    title: PYTHON_TITLES[result.outcome] + where,
    tone: result.outcome === "ok" ? "ok" : "error",
    detail: result.message,
    errorLine: result.errorLine,
  };
}

async function runJudged(language: "cpp" | "java", source: string, signal: AbortSignal): Promise<Finished> {
  const doc = useEditorStore.getState().doc;
  const run = await runOnJudge(language, source, doc, {
    signal,
    onStatus: (status) => useCodePanel.setState({ phase: status === "running" ? "running" : "queued" }),
  });
  if (run.status === "dead" || !run.result) {
    return { lines: [], title: "The judge failed", tone: "error", detail: "The run failed three times for reasons outside your code. Run again.", errorLine: null };
  }
  const { verdict, stdout, message } = run.result;
  const line = verdict === "compile_error" ? /(?:main\.cpp|Main\.java):(\d+)/.exec(message)?.[1] : undefined;
  return {
    lines: splitOutput(stdout),
    title: VERDICT_TITLES[verdict] + (line ? ` on line ${line}` : ""),
    tone: verdict === "ok" ? "ok" : "error",
    detail: message || null,
    errorLine: line ? Number(line) : null,
  };
}

export async function runCode(language: CodeLanguage, source: string): Promise<void> {
  current?.stop();
  const id = nextId++;
  const controller = new AbortController();
  let stopped = false;
  current = {
    id,
    stop: () => {
      stopped = true;
      controller.abort();
      if (language === "python") pythonSandbox.stop();
    },
  };
  // a run that crashes the tab must not lose the graph or the code
  saveDraft();
  saveCode(language, source);
  const doc = useEditorStore.getState().doc;
  useCodePanel.setState({ phase: language === "python" ? "loading" : "queued", report: null });

  let finished: Finished;
  try {
    finished = language === "python" ? await runPython(source, serializeGraph(doc)) : await runJudged(language, source, controller.signal);
  } catch (error) {
    const message = error instanceof JudgeError ? error.message : "Something went wrong. Run again.";
    finished = { lines: [], title: "Couldn't run", tone: "error", detail: stopped ? null : message, errorLine: null };
  }
  if (current?.id !== id) return;
  current = null;
  if (stopped) {
    useCodePanel.setState({ phase: "idle", report: { tone: "warning", title: "Stopped", detail: null, errorLine: null, console: [], steps: 0 } });
    return;
  }

  const parsed = parseOutput(finished.lines, doc);
  let { tone, detail } = finished;
  const notes: string[] = [];
  if (parsed.error) notes.push(`Steps after this were left out: ${parsed.error}`);
  const graphChanged = useEditorStore.getState().doc !== doc;
  if (graphChanged) notes.push("The graph changed while your code ran. Run again to animate it.");
  else if (parsed.steps.length > 0) useEditorStore.getState().startCustomRun(parsed.steps);
  else if (finished.tone === "ok") notes.push("No steps to animate: call the trace functions, such as visit() or discover(), inside traverse().");
  if (notes.length > 0) {
    if (tone === "ok") tone = "warning";
    detail = [detail, ...notes].filter(Boolean).join("\n\n");
  }

  useCodePanel.setState({
    phase: "idle",
    report: { tone, title: finished.title, detail, errorLine: finished.errorLine, console: parsed.console, steps: graphChanged ? 0 : parsed.steps.length },
  });
}

export function stopCode(): void {
  current?.stop();
}
