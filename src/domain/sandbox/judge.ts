import * as z from "zod";
import { MAX_SOURCE_CHARS } from "./messages";
import { MAX_OUTPUT_CHARS } from "./protocol";

// The server judge for C++ and Java: what the app sends to judge-api, what it gets back, and the
// limits judge-worker enforces. Shared by the app, judge-api and judge-worker.

export const JUDGE_LANGUAGES = ["cpp", "java"] as const;
export type JudgeLanguage = (typeof JUDGE_LANGUAGES)[number];

export const RUN_STATUSES = ["queued", "running", "done", "dead"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

// "dead" means the job failed three times for reasons outside the user's code
export const isFinished = (status: RunStatus) => status === "done" || status === "dead";

export const VERDICTS = ["ok", "compile_error", "runtime_error", "timeout", "memory", "output_limit"] as const;
export type Verdict = (typeof VERDICTS)[number];

export type PhaseLimits = {
  // total memory of everything in the jail, including files written to /tmp
  memoryMb: number;
  cpuSeconds: number;
  wallSeconds: number;
};

// starting points; tighten them from the peaks the worker records (results.peak_kb)
export const JUDGE_LIMITS: Record<JudgeLanguage, { compile: PhaseLimits; run: PhaseLimits }> = {
  cpp: {
    compile: { memoryMb: 768, cpuSeconds: 10, wallSeconds: 15 },
    run: { memoryMb: 256, cpuSeconds: 2, wallSeconds: 5 },
  },
  java: {
    compile: { memoryMb: 768, cpuSeconds: 10, wallSeconds: 15 },
    run: { memoryMb: 512, cpuSeconds: 2, wallSeconds: 5 },
  },
};

// -Xmx for user programs; the rest of the 512 MB is the JVM's own memory
export const JAVA_HEAP_MB = 256;
// processes and threads together, per compile or run
export const MAX_PROCESSES = 64;
// the browser's parseOutput stops at the same size
export const MAX_RUN_OUTPUT_BYTES = MAX_OUTPUT_CHARS;
// compiler errors, stderr and explanations
export const MAX_MESSAGE_CHARS = 65_536;

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const CreateRunRequestSchema = z.object({
  language: z.enum(JUDGE_LANGUAGES),
  source: z.string().min(1).max(MAX_SOURCE_CHARS),
  // checked separately with parseGraphDoc, which also gives older documents integer ids
  graph: z.unknown(),
  // the same key twice returns the first run instead of starting another
  idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_PATTERN),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequestSchema>;

export const RunResultSchema = z.object({
  verdict: z.enum(VERDICTS),
  // the program's raw output; the app turns it into steps with parseOutput
  stdout: z.string().max(MAX_RUN_OUTPUT_BYTES),
  // compiler errors, stderr, or why the program was stopped
  message: z.string().max(MAX_MESSAGE_CHARS),
  exitCode: z.number().int().nullable(),
  cpuMs: z.number().int().nullable(),
  wallMs: z.number().int().nullable(),
  peakKb: z.number().int().nullable(),
});
export type RunResult = z.infer<typeof RunResultSchema>;

export const RunViewSchema = z.object({
  id: z.uuid(),
  language: z.enum(JUDGE_LANGUAGES),
  status: z.enum(RUN_STATUSES),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  result: RunResultSchema.nullable(),
});
export type RunView = z.infer<typeof RunViewSchema>;
