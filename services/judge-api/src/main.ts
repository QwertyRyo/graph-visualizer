import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Pool } from "pg";
import { parseGraphDoc } from "../../../src/domain/graph/schema";
import { CreateRunRequestSchema, isFinished, type RunView } from "../../../src/domain/sandbox/judge";
import { APP_ORIGINS } from "../../../src/domain/sandbox/messages";
import { createAuthenticator, type AuthConfig, type User } from "./auth";
import { applyCors, HttpError, readJsonBody, sendJson } from "./http";
import { createSubmission, getSubmission } from "./runs";
import { RunUpdates } from "./updates";

// judge-api (Cloud Run):
//   POST /runs             queue a C++ or Java run          → 201 {id} (200 for a repeated idempotency key)
//   GET  /runs/:id         the run and, once done, its result
//   GET  /runs/:id/events  Server-Sent Events: the run each time its status changes, until it finishes
// Every route needs a Firebase ID token and an App Check token. Logs never include source or output.

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const HEARTBEAT_MILLISECONDS = 15_000;
const STREAM_LIMIT_MILLISECONDS = 10 * 60_000;
const RUN_PATH = /^\/runs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/events)?$/;
const DEVELOPMENT_AUTH_VALUE = "insecure-local-only";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

function readAuthConfig(): AuthConfig {
  if (process.env.JUDGE_DEV_AUTH === DEVELOPMENT_AUTH_VALUE) {
    // Cloud Run sets K_SERVICE: never accept made-up users there
    if (process.env.K_SERVICE) throw new Error("JUDGE_DEV_AUTH is for local development only and is refused on Cloud Run");
    return { mode: "development" };
  }
  return {
    mode: "firebase",
    projectId: process.env.FIREBASE_PROJECT_ID || "graph-visualizer-197db",
    projectNumber: requiredEnvironment("FIREBASE_PROJECT_NUMBER"),
  };
}

const config = {
  port: Number(process.env.PORT || "8080"),
  databaseUrl: requiredEnvironment("DATABASE_URL"),
  auth: readAuthConfig(),
  allowedOrigins: new Set(
    (process.env.JUDGE_ALLOWED_ORIGINS || APP_ORIGINS.production.join(","))
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin !== ""),
  ),
  // the kill switch: new runs are refused, existing ones can still be read
  disabled: process.env.JUDGE_DISABLED === "1",
};

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}

const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on("error", (error) => log("database_pool_error", { error: error.message }));
const updates = new RunUpdates(config.databaseUrl, (error) => {
  log("listener_failed", { error: error.message });
  process.exit(1);
});
const authenticate = createAuthenticator(config.auth);

async function createRun(request: IncomingMessage, response: ServerResponse, user: User) {
  if (config.disabled) throw new HttpError(503, "Running C++ and Java is turned off for now. Try again later.");
  const parsed = CreateRunRequestSchema.safeParse(await readJsonBody(request, MAX_BODY_BYTES));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new HttpError(400, `${issue.path.join(".") || "request"}: ${issue.message}`);
  }
  let graph;
  try {
    graph = parseGraphDoc(parsed.data.graph);
  } catch {
    throw new HttpError(400, "graph: not a valid graph.");
  }
  const { language, source, idempotencyKey } = parsed.data;
  // Postgres text and jsonb can't hold NUL
  if (source.includes("\u0000") || JSON.stringify(graph).includes("\\u0000")) {
    throw new HttpError(400, "The code or the graph contains a NUL character.");
  }

  const { outcome, id } = await createSubmission(pool, user.uid, language, source, graph, idempotencyKey);
  switch (outcome) {
    case "created":
      log("run_created", { runId: id, language });
      return sendJson(response, 201, { id });
    case "existing":
      return sendJson(response, 200, { id });
    case "busy":
      throw new HttpError(429, "Your last run hasn't finished yet. Wait for it, then run again.", { "Retry-After": "5" });
    case "minute_quota":
      throw new HttpError(429, "That's 10 runs in the last minute. Wait a moment, then run again.", { "Retry-After": "60" });
    case "day_quota":
      throw new HttpError(429, "That's 150 runs today, the daily limit. Try again tomorrow.", { "Retry-After": "3600" });
    case "queue_full":
      throw new HttpError(503, "The judge is busy. Try again in a minute.", { "Retry-After": "30" });
  }
}

async function getRun(response: ServerResponse, user: User, runId: string) {
  const run = await getSubmission(pool, user.uid, runId);
  if (!run) throw new HttpError(404, "There's no such run.");
  sendJson(response, 200, run);
}

async function streamRun(request: IncomingMessage, response: ServerResponse, user: User, runId: string) {
  const first = await getSubmission(pool, user.uid, runId);
  if (!first) throw new HttpError(404, "There's no such run.");

  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  let closed = false;
  let lastStatus: string | null = null;
  // one lookup at a time, so events go out in order
  let pending = Promise.resolve();

  const send = (run: RunView) => {
    if (closed || run.status === lastStatus) return;
    lastStatus = run.status;
    response.write(`event: run\ndata: ${JSON.stringify(run)}\n\n`);
    if (isFinished(run.status)) close();
  };
  const refresh = () => {
    pending = pending
      .then(async () => {
        if (closed) return;
        const run = await getSubmission(pool, user.uid, runId);
        if (run) send(run);
      })
      .catch((error: Error) => {
        log("stream_refresh_failed", { runId, error: error.message });
        close();
      });
  };
  // subscribe before the first send, so a change in between isn't missed
  const unsubscribe = updates.subscribe(runId, refresh);
  const heartbeat = setInterval(() => response.write(": keep-alive\n\n"), HEARTBEAT_MILLISECONDS);
  const deadline = setTimeout(() => close(), STREAM_LIMIT_MILLISECONDS);
  function close() {
    if (closed) return;
    closed = true;
    unsubscribe();
    clearInterval(heartbeat);
    clearTimeout(deadline);
    response.end();
  }
  request.on("close", close);
  send(first);
  // the run may have changed between the first lookup and subscribing
  refresh();
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", "no-store");
  const originAllowed = applyCors(request, response, config.allowedOrigins);
  if (!originAllowed) throw new HttpError(403, "This origin may not call the judge.");
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (request.method === "GET" && path === "/healthz") return sendJson(response, 200, { ok: true });

  const user = await authenticate(request);
  if (request.method === "POST" && path === "/runs") return createRun(request, response, user);
  const runMatch = RUN_PATH.exec(path);
  if (request.method === "GET" && runMatch) {
    return runMatch[2] ? streamRun(request, response, user, runMatch[1]) : getRun(response, user, runMatch[1]);
  }
  throw new HttpError(404, "Not found.");
}

const server = createServer((request, response) => {
  const startedAt = Date.now();
  response.on("finish", () => {
    // the path's run id stays out of the logs' route names, but the status and timing go in
    const route = (request.url ?? "").replace(/[0-9a-f-]{36}/, ":id").split("?")[0];
    log("request", { method: request.method, route, status: response.statusCode, ms: Date.now() - startedAt });
  });
  handle(request, response).catch((error: unknown) => {
    if (response.headersSent) {
      response.end();
      return;
    }
    if (error instanceof HttpError) {
      sendJson(response, error.status, { error: error.message }, error.headers);
      return;
    }
    log("unexpected_error", { error: error instanceof Error ? error.message : String(error) });
    sendJson(response, 500, { error: "Something went wrong on the judge." });
  });
});

async function main() {
  await updates.start();
  server.listen(config.port, () => {
    log("started", { port: config.port, auth: config.auth.mode, allowedOrigins: [...config.allowedOrigins] });
  });
  const shutDown = () => {
    server.close();
    updates.stop().finally(() => pool.end().finally(() => process.exit(0)));
  };
  process.on("SIGTERM", shutDown);
  process.on("SIGINT", shutDown);
}

main().catch((error: unknown) => {
  log("fatal", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
