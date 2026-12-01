import {
  JAVA_HEAP_MB,
  MAX_MESSAGE_CHARS,
  MAX_PROCESSES,
  MAX_RUN_OUTPUT_BYTES,
  type JudgeLanguage,
  type PhaseLimits,
  type RunResult,
} from "../../../src/domain/sandbox/judge";

// Turns what happened in a jail into a verdict and a message the user can act on.
// No Node imports here, so unit tests can run it on any machine.

export type JailOutcome = {
  // nsjail's exit code: the program's own, or 128 + the signal that killed it.
  // null when nsjail itself was killed (by the worker, through the cgroup).
  exitCode: number | null;
  stdout: string;
  stderr: string;
  // the program wrote more than its output limit, and the worker stopped it
  outputExceeded: boolean;
  // the worker's own deadline or a lost lease stopped the jail
  killedByWorker: boolean;
  cpuMs: number | null;
  wallMs: number;
  peakKb: number | null;
  // how many times the cgroup's memory limit killed a process
  oomKills: number;
  // nsjail's own messages
  jailLog: string;
};

const SIGNALS: Record<number, { name: string; meaning: string }> = {
  4: { name: "SIGILL", meaning: "an illegal instruction" },
  6: { name: "SIGABRT", meaning: "abort(), for example a failed assert or an uncaught exception" },
  7: { name: "SIGBUS", meaning: "a bad memory access" },
  8: { name: "SIGFPE", meaning: "an arithmetic error, such as dividing an integer by zero" },
  9: { name: "SIGKILL", meaning: "being killed" },
  11: { name: "SIGSEGV", meaning: "a segmentation fault: usually an index out of range, a bad pointer or recursion that is too deep" },
  24: { name: "SIGXCPU", meaning: "running out of CPU time" },
  31: { name: "SIGSYS", meaning: "a blocked system call" },
};
const SIGKILL = 9;
const SIGXCPU = 24;
const SIGSYS = 31;

const kilobytes = (bytes: number) => `${Math.round(bytes / 1024)} KB`;

const signalOf = (exitCode: number | null) => (exitCode !== null && exitCode > 128 ? exitCode - 128 : null);

// the jail paths mean nothing to the user: "/job/main.cpp:3:5" reads better as "main.cpp:3:5"
export function cleanMessage(text: string): string {
  const cleaned = text.replaceAll("/job/", "").trim();
  if (cleaned.length <= MAX_MESSAGE_CHARS) return cleaned;
  const notice = "\n… (cut off)";
  return cleaned.slice(0, MAX_MESSAGE_CHARS - notice.length) + notice;
}

const joinParagraphs = (...paragraphs: string[]) => cleanMessage(paragraphs.filter((text) => text.trim() !== "").join("\n\n"));

// nsjail logs [E] and [F] lines only when it couldn't set the jail up; in-cgroup.sh uses [F] too.
// Returns those lines, or null when the jail started normally.
export function jailSetupFailure(outcome: JailOutcome): string | null {
  const failureLines = outcome.jailLog.split("\n").filter((line) => /^\[[EF]\]/.test(line));
  if (failureLines.length === 0) return null;
  if (outcome.exitCode === 255 || outcome.exitCode === 125 || outcome.exitCode === null) return failureLines.join("\n");
  return null;
}

function stoppedForTime(outcome: JailOutcome, limits: PhaseLimits): "cpu" | "wall" | null {
  const signal = signalOf(outcome.exitCode);
  const killed = outcome.killedByWorker || outcome.exitCode === null || signal === SIGKILL || signal === SIGXCPU;
  if (!killed) return null;
  if (signal === SIGXCPU || (outcome.cpuMs ?? 0) >= limits.cpuSeconds * 1000 * 0.95) return "cpu";
  if (outcome.killedByWorker || outcome.wallMs >= limits.wallSeconds * 1000 || outcome.jailLog.includes("run time >= time limit")) {
    return "wall";
  }
  return null;
}

// the linker's view of a missing or extra function, in terms of what the user wrote
function harnessHint(compilerOutput: string): string {
  if (compilerOutput.includes("undefined reference to `traverse")) {
    return "Define void traverse(const Graph& graph, int start): the judge calls it with your graph.";
  }
  if (compilerOutput.includes("multiple definition of `main")) {
    return "Leave out main(): the judge's own main reads your graph and calls traverse(graph, start).";
  }
  return "";
}

// null when the compile succeeded
export function describeCompileFailure(outcome: JailOutcome, limits: PhaseLimits): string | null {
  const compilerOutput = [outcome.stderr, outcome.stdout].filter((text) => text.trim() !== "").join("\n");
  if (outcome.oomKills > 0) {
    return `The compiler used more than ${limits.memoryMb} MB of memory, so it was stopped.`;
  }
  const timeLimit = stoppedForTime(outcome, limits);
  if (timeLimit === "cpu") return `Compiling used more than ${limits.cpuSeconds} s of CPU time, so it was stopped.`;
  if (timeLimit === "wall") return `Compiling took longer than ${limits.wallSeconds} s, so it was stopped.`;
  if (outcome.outputExceeded) return joinParagraphs("The compiler printed too much, so it was stopped.", compilerOutput);
  if (outcome.exitCode !== 0) {
    if (compilerOutput.trim() === "") return `The compiler exited with code ${outcome.exitCode}.`;
    return joinParagraphs(harnessHint(compilerOutput), compilerOutput);
  }
  return null;
}

export function describeExit(exitCode: number | null): string {
  if (exitCode === null) return "The program was stopped.";
  const signal = signalOf(exitCode);
  if (signal === null) return `The program exited with code ${exitCode}.`;
  const known = SIGNALS[signal];
  return known ? `The program was stopped by ${known.name}: ${known.meaning}.` : `The program was stopped by signal ${signal}.`;
}

export function classifyRun(language: JudgeLanguage, outcome: JailOutcome, limits: PhaseLimits): RunResult {
  const measurements = {
    stdout: outcome.stdout,
    exitCode: outcome.exitCode,
    cpuMs: outcome.cpuMs,
    wallMs: outcome.wallMs,
    peakKb: outcome.peakKb,
  };
  const stderr = outcome.stderr;
  const result = (verdict: RunResult["verdict"], ...paragraphs: string[]): RunResult => ({
    ...measurements,
    verdict,
    message: joinParagraphs(...paragraphs),
  });

  if (outcome.outputExceeded) {
    return result("output_limit", `The program printed more than ${kilobytes(MAX_RUN_OUTPUT_BYTES)}, so it was stopped.`, stderr);
  }
  if (outcome.oomKills > 0) {
    return result("memory", `The program used more than ${limits.memoryMb} MB of memory in total, so it was stopped.`, stderr);
  }
  if (language === "java" && stderr.includes("java.lang.OutOfMemoryError")) {
    // running out of threads is reported as OutOfMemoryError too, but it's the process limit
    if (stderr.includes("unable to create native thread")) {
      return result("runtime_error", `The program started too many threads: the limit is ${MAX_PROCESSES} threads and processes in total.`, stderr);
    }
    return result("memory", `The program ran out of Java memory: the heap limit is ${JAVA_HEAP_MB} MB.`, stderr);
  }
  const timeLimit = stoppedForTime(outcome, limits);
  if (timeLimit === "cpu") return result("timeout", `The program used more than ${limits.cpuSeconds} s of CPU time, so it was stopped.`, stderr);
  if (timeLimit === "wall") return result("timeout", `The program ran for more than ${limits.wallSeconds} s, so it was stopped.`, stderr);
  if (signalOf(outcome.exitCode) === SIGSYS) {
    return result(
      "runtime_error",
      "The program made a system call that isn't allowed here, so it was stopped. Graph programs may read their input, print, use memory and check the time; opening network connections, starting processes and debugging aren't allowed.",
      stderr,
    );
  }
  if (outcome.exitCode !== 0) return result("runtime_error", stderr, describeExit(outcome.exitCode));
  // warnings and debug prints still show up on success
  return result("ok", stderr);
}
