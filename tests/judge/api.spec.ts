import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { RunViewSchema } from "../../src/domain/sandbox/judge";
import { REFERENCE_PROGRAMS } from "../unit/referencePrograms";
import { api, newUser, SQUARE, submit, waitForRun } from "./helpers";

// judge-api over HTTP: sign-in, ownership, validation, idempotency, CORS and the event stream.

const RANDOM_RUN = `/runs/${randomUUID()}`;

test("requests without a sign-in are refused", async () => {
  expect((await api(RANDOM_RUN)).status).toBe(401);
  expect((await api("/runs", { body: {} })).status).toBe(401);
});

test("a run can be read by its owner only", async () => {
  const owner = newUser();
  const runId = await submit(owner, "cpp", REFERENCE_PROGRAMS.cpp.bfs);
  expect((await api(`/runs/${runId}`, { uid: owner })).status).toBe(200);
  expect((await api(`/runs/${runId}`, { uid: newUser() })).status).toBe(404);
  expect((await api(`/runs/${runId}/events`, { uid: newUser() })).status).toBe(404);
});

test("a repeated idempotency key returns the same run", async () => {
  const uid = newUser();
  const body = { language: "cpp", source: REFERENCE_PROGRAMS.cpp.bfs, graph: SQUARE, idempotencyKey: randomUUID() };
  const first = await api("/runs", { uid, body });
  const second = await api("/runs", { uid, body });
  expect(first.status).toBe(201);
  expect(second.status).toBe(200);
  expect(await second.json()).toEqual(await first.json());
});

test("invalid requests say what's wrong", async () => {
  const uid = newUser();
  const valid = { language: "cpp", source: "int main() {}", graph: SQUARE, idempotencyKey: randomUUID() };
  const errorFor = async (body: unknown) => {
    const response = await api("/runs", { uid, body });
    expect(response.status).toBe(400);
    return ((await response.json()) as { error: string }).error;
  };
  expect(await errorFor({ ...valid, language: "python" })).toMatch(/^language/);
  expect(await errorFor({ ...valid, source: "x".repeat(64_001) })).toMatch(/^source/);
  expect(await errorFor({ ...valid, graph: { nodes: "no" } })).toMatch(/^graph/);
  expect(await errorFor({ ...valid, idempotencyKey: "short" })).toMatch(/^idempotencyKey/);

  const notJson = await fetch(`${process.env.JUDGE_API_URL ?? "http://localhost:8090"}/runs`, {
    method: "POST",
    headers: { Authorization: `Dev ${uid}`, "Content-Type": "text/plain" },
    body: JSON.stringify(valid),
  });
  expect(notJson.status).toBe(415);
});

test("CORS answers the app's origin and refuses others", async () => {
  const allowed = await api("/runs", { method: "OPTIONS", headers: { Origin: "http://localhost:5173", "Access-Control-Request-Method": "POST" } });
  expect(allowed.status).toBe(204);
  expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");

  const other = await api("/runs", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
  expect(other.status).toBe(403);
  expect(other.headers.get("access-control-allow-origin")).toBeNull();
});

test("the event stream sends each status change and ends when the run is done", async () => {
  const uid = newUser();
  const runId = await submit(uid, "cpp", REFERENCE_PROGRAMS.cpp.bfs);
  const response = await api(`/runs/${runId}/events`, { uid });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  // the server closes the stream once the run is finished
  const text = await response.text();
  const runs = text
    .split("\n\n")
    .filter((block) => block.startsWith("event: run"))
    .map((block) => RunViewSchema.parse(JSON.parse(block.slice(block.indexOf("data: ") + 6))));
  const statuses = runs.map((run) => run.status);
  expect(statuses.at(-1)).toBe("done");
  expect(new Set(statuses).size).toBe(statuses.length);
  expect(runs.at(-1)!.result!.verdict).toBe("ok");
  // the stream and a plain GET agree
  expect((await waitForRun(uid, runId)).result).toEqual(runs.at(-1)!.result);
});
