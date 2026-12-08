import { nanoid } from "nanoid";
import { appCheckToken } from "../../data/appCheck";
import { auth } from "../../data/firebase";
import type { GraphDoc } from "../../domain/graph/schema";
import { isFinished, RunViewSchema, type JudgeLanguage, type RunStatus, type RunView } from "../../domain/sandbox/judge";

// Sends C++ and Java to the server judge (services/judge-api) and follows the run until it's done.
// The event stream is read with fetch, because EventSource can't send the Authorization header.

export const JUDGE_URL: string = import.meta.env.VITE_JUDGE_URL ?? (import.meta.env.DEV ? "http://localhost:8090" : "");

export class JudgeError extends Error {}

async function headers(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new JudgeError("Sign in to run C++ and Java.");
  // the local judge (docker-compose) takes the uid as is; it refuses this on Cloud Run
  if (import.meta.env.DEV) return { Authorization: `Dev ${user.uid}` };
  const [idToken, appCheck] = await Promise.all([user.getIdToken(), appCheckToken()]);
  return { Authorization: `Bearer ${idToken}`, ...(appCheck ? { "X-Firebase-AppCheck": appCheck } : {}) };
}

async function request(path: string, init: RequestInit): Promise<Response> {
  if (!JUDGE_URL) throw new JudgeError("Running C++ and Java isn't available here yet.");
  let response: Response;
  try {
    response = await fetch(`${JUDGE_URL}${path}`, { ...init, headers: { ...(await headers()), ...init.headers } });
  } catch (error) {
    if (error instanceof JudgeError || (error as Error).name === "AbortError") throw error;
    const hint = import.meta.env.DEV ? " Is it running? Start it with npm run judge:up." : " Try again in a moment.";
    throw new JudgeError(`Couldn't reach the judge.${hint}`);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new JudgeError(typeof body?.error === "string" ? body.error : `The judge answered ${response.status}.`);
  }
  return response;
}

// each Server-Sent Event's `run` payload, as the stream delivers them
async function* runEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<RunView> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) yield RunViewSchema.parse(JSON.parse(data));
    }
  }
}

export async function runOnJudge(
  language: JudgeLanguage,
  source: string,
  graph: GraphDoc,
  options: { signal: AbortSignal; onStatus: (status: RunStatus) => void },
): Promise<RunView> {
  const created = await request("/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ language, source, graph, idempotencyKey: nanoid() }),
    signal: options.signal,
  });
  const { id } = (await created.json()) as { id: string };
  options.onStatus("queued");

  const stream = await request(`/runs/${id}/events`, { signal: options.signal });
  if (stream.body) {
    for await (const run of runEvents(stream.body)) {
      options.onStatus(run.status);
      if (isFinished(run.status)) return run;
    }
  }
  // the stream ended early (a proxy timeout, say): ask once more
  const run = RunViewSchema.parse(await (await request(`/runs/${id}`, { signal: options.signal })).json());
  if (!isFinished(run.status)) throw new JudgeError("Lost track of the run. Run again.");
  return run;
}
