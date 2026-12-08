import * as z from "zod";
import { MAX_OUTPUT_CHARS } from "./protocol";

// The app and the sandbox live on different sites, so the browser keeps the sandbox away
// from the app's login and storage. These are the only origins each side talks to.
export { APP_ORIGINS, SANDBOX_ORIGINS } from "../../../sandbox/site";

export const MAX_SOURCE_CHARS = 16_000;
export const MAX_INPUT_CHARS = 1_000_000;
export const DEFAULT_TIME_LIMIT_MS = 2_000;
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

// The handshake, over window.postMessage:
//   1. the app loads the sandbox with a one-time token in the URL fragment
//   2. sandbox → app  {type: "ready", token}            (target "*": an opaque frame has no origin to name)
//   3. app → sandbox  {type: "connect"} + a MessagePort  (only if the sender is the iframe and the token matches)
// Everything after that goes over the port, which belongs to the document that received it: a page
// the iframe navigated to later can neither send on it nor receive from it.
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{21,64}$/;
export const ReadyMessageSchema = z.object({ type: z.literal("ready"), token: z.string().regex(TOKEN_PATTERN) });
export const ConnectMessageSchema = z.object({ type: z.literal("connect") });

// sandbox → app, over the port
export const SandboxMessageSchema = z.discriminatedUnion("type", [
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
