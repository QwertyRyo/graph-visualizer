import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { GraphDoc } from "../../src/domain/graph/schema";
import { isFinished, RunViewSchema, type JudgeLanguage, type RunResult, type RunView } from "../../src/domain/sandbox/judge";

// Shared by the judge tests, which run against the docker-compose judge (npm run test:judge).

export const API_URL = process.env.JUDGE_API_URL ?? "http://localhost:8080";
export const DATABASE_URL = process.env.JUDGE_DATABASE_URL ?? "postgres://postgres:postgres@localhost:55432/judge";

// a fresh user per test keeps every test clear of the others' quotas
export const newUser = () => `test-${randomUUID()}`;

const vertex = (id: string, label: string, isRoot = false) => ({ id, label, x: Number(id) * 50, y: 0, color: "#fb923c", isRoot });
const edge = (id: string, source: string, target: string, weight = 1) => ({ id, source, target, weight, color: "#94a3b8" });

// A–B, A–C, B–D, C–D rooted at A, and E on its own (a second tree)
export const SQUARE: GraphDoc = {
  version: 1,
  directed: false,
  weighted: false,
  indexMode: "alpha",
  nodes: [vertex("1", "A", true), vertex("2", "B"), vertex("3", "C"), vertex("4", "D"), vertex("5", "E")],
  edges: [edge("e1", "1", "2"), edge("e2", "1", "3"), edge("e3", "2", "4"), edge("e4", "3", "4")],
};

export const program = (fileName: string) => readFileSync(join(import.meta.dirname, "programs", fileName), "utf8");

export function api(path: string, options: { uid?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...options.headers };
  if (options.uid) headers.Authorization = `Dev ${options.uid}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${API_URL}${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

export async function submit(uid: string, language: JudgeLanguage, source: string, graph: GraphDoc = SQUARE): Promise<string> {
  const response = await api("/runs", { uid, body: { language, source, graph, idempotencyKey: randomUUID() } });
  const body = await response.text();
  expect(response.status, body).toBe(201);
  return (JSON.parse(body) as { id: string }).id;
}

export async function waitForRun(uid: string, runId: string, timeoutMilliseconds = 90_000): Promise<RunView> {
  const deadline = Date.now() + timeoutMilliseconds;
  for (;;) {
    const response = await api(`/runs/${runId}`, { uid });
    expect(response.status).toBe(200);
    const run = RunViewSchema.parse(await response.json());
    if (isFinished(run.status)) return run;
    if (Date.now() > deadline) throw new Error(`run ${runId} is still ${run.status} after ${timeoutMilliseconds} ms`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// submits as a new user and waits; fails unless the job finished (a dead job means the worker broke)
export async function judge(language: JudgeLanguage, source: string, graph: GraphDoc = SQUARE): Promise<RunResult> {
  const uid = newUser();
  const run = await waitForRun(uid, await submit(uid, language, source, graph));
  expect(run.status, "the job died after three attempts: see `docker compose -f infra/docker-compose.yml logs judge-worker`").toBe("done");
  return run.result!;
}

// "key=value" lines from a probe program
export function readReport(stdout: string): Record<string, string> {
  return Object.fromEntries(
    stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}
