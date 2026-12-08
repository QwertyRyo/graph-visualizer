import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { GraphDoc } from "../../src/domain/graph/schema";
import { isFinished, RunViewSchema, type JudgeLanguage, type RunResult, type RunView } from "../../src/domain/sandbox/judge";

// Shared by the judge tests, which run against the docker-compose judge (npm run test:judge).

export const API_URL = process.env.JUDGE_API_URL ?? "http://localhost:8090";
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

// the densest graph the app allows: 100 vertices, every pair joined, rooted at the first
const LABEL_COUNT = 100;
export const COMPLETE_100: GraphDoc = {
  version: 1,
  directed: false,
  weighted: false,
  indexMode: "alpha",
  nodes: Array.from({ length: LABEL_COUNT }, (_, index) => vertex(String(index + 1), `v${String(index).padStart(3, "0")}`, index === 0)),
  edges: Array.from({ length: LABEL_COUNT }, (_, from) =>
    Array.from({ length: LABEL_COUNT - from - 1 }, (_, offset) => edge(`e${from}-${from + offset + 1}`, String(from + 1), String(from + offset + 2))),
  ).flat(),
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

// The judge calls traverse(graph, start); the probe programs here are whole programs with their
// own main, so this turns main into a function that traverse calls. Sources that already define
// traverse (the reference programs) are sent as they are.
export function asTraversal(language: JudgeLanguage, source: string): string {
  if (/\btraverse\s*\(/.test(source)) return source;
  if (language === "cpp") {
    // main may leave out its return, another function may not: main is last in every probe, so
    // the return goes before the file's final brace
    const renamed = source.replace(/\bint main\s*\(\s*\)/, "static int probe_main()").trimEnd();
    return `${renamed.slice(0, -1)}  return 0;\n}\n#include "graph.h"\nvoid traverse(const judge::Graph&, int) { probe_main(); }\n`;
  }
  const end = source.lastIndexOf("}");
  return `${source.slice(0, end)}  static void traverse(judge.Graph graph, int start) throws Exception { main(new String[0]); }\n}\n`;
}

// submits as a new user and waits; fails unless the job finished (a dead job means the worker broke)
export async function judge(
  language: JudgeLanguage,
  source: string,
  graph: GraphDoc = SQUARE,
  options: { asIs?: boolean } = {},
): Promise<RunResult> {
  const uid = newUser();
  const sent = options.asIs ? source : asTraversal(language, source);
  const run = await waitForRun(uid, await submit(uid, language, sent, graph));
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
