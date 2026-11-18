import * as z from "zod";
import { MAX_OUTPUT_CHARS } from "./protocol";

// The app and the sandbox live on different sites, so the browser keeps the sandbox away
// from the app's login and storage. These are the only origins each side talks to.
export const SANDBOX_ORIGINS = {
  development: "http://localhost:5174",
  production: "https://graph-visualizer-197db-sandbox.web.app",
} as const;

export const APP_ORIGINS = {
  development: ["http://localhost:5173"],
  production: ["https://graph-visualizer-197db.web.app", "https://graph-visualizer-197db.firebaseapp.com"],
} as const;

export const MAX_SOURCE_CHARS = 64_000;
export const MAX_INPUT_CHARS = 1_000_000;
export const DEFAULT_TIME_LIMIT_MS = 5_000;
// how long the first run may wait for Python to download and start
export const RUNTIME_LOAD_TIMEOUT_MS = 90_000;
// lines are sent to the app in batches of this size
export const OUTPUT_BATCH_LINES = 200;

export const LANGUAGES = ["python"] as const;
export type Language = (typeof LANGUAGES)[number];

export const RunRequestSchema = z.object({
  type: z.literal("run"),
  runId: z.string().min(1).max(64),
  language: z.enum(LANGUAGES),
  source: z.string().max(MAX_SOURCE_CHARS),
  input: z.string().max(MAX_INPUT_CHARS),
  timeLimitMs: z.number().int().min(100).max(30_000),
});
export type RunRequest = z.infer<typeof RunRequestSchema>;

export const OUTCOMES = ["ok", "error", "timeout", "output_limit", "crashed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const SandboxMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("phase"), runId: z.string(), phase: z.enum(["loading", "running"]) }),
  z.object({
    type: z.literal("output"),
    runId: z.string(),
    lines: z.array(z.string().max(MAX_OUTPUT_CHARS)).max(OUTPUT_BATCH_LINES),
  }),
  z.object({
    type: z.literal("done"),
    runId: z.string(),
    outcome: z.enum(OUTCOMES),
    message: z.string().max(10_000).optional(),
    errorLine: z.number().int().positive().optional(),
  }),
]);
export type SandboxMessage = z.infer<typeof SandboxMessageSchema>;
