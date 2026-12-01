import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { DATABASE_URL } from "./helpers";

// The Postgres queue on its own: claims, lease fencing, retries, quotas and privileges.
// Runs in a fresh database (so the docker-compose worker can't claim these jobs), with the
// services' roles taken on through SET ROLE.

const MIGRATION = readFileSync(join(import.meta.dirname, "../../services/db/migrations/001_judge.sql"), "utf8");
const EMPTY_GRAPH = JSON.stringify({ version: 1, directed: false, weighted: false, nodes: [], edges: [] });

test.describe.configure({ mode: "serial" });

let databaseName = "";
let databaseUrl = "";
// superuser, for setting up and for moving the clock (expiring leases, ageing rows)
let owner: Client;
let worker: Client;
let api: Client;

async function connectAs(role: "judge_worker" | "judge_api"): Promise<Client> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await client.query(`SET ROLE ${role}`);
  return client;
}

test.beforeAll(async () => {
  databaseName = `judge_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${databaseName}`);
  await admin.end();

  const url = new URL(DATABASE_URL);
  url.pathname = `/${databaseName}`;
  databaseUrl = url.toString();
  owner = new Client({ connectionString: databaseUrl });
  await owner.connect();
  await owner.query(MIGRATION);
  worker = await connectAs("judge_worker");
  api = await connectAs("judge_api");
});

test.afterAll(async () => {
  await Promise.all([owner?.end(), worker?.end(), api?.end()]);
  const admin = new Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

test.beforeEach(async () => {
  await owner.query("TRUNCATE judge.submissions CASCADE");
});

type CreateRow = { outcome: string; submission_id: string | null };
type Claim = { id: string; lease_token: string; attempts: number };

async function createSubmission(client: Client, uid: string, idempotencyKey: string = randomUUID()): Promise<CreateRow> {
  const { rows } = await client.query<CreateRow>(
    "SELECT outcome, submission_id FROM judge.create_submission($1, 'cpp', 'int main() {}', $2, $3)",
    [uid, EMPTY_GRAPH, idempotencyKey],
  );
  return rows[0];
}

async function queueJob(): Promise<string> {
  const created = await createSubmission(api, `user-${randomUUID()}`);
  expect(created.outcome).toBe("created");
  return created.submission_id!;
}

async function claim(client: Client, workerId = "worker-a"): Promise<Claim | undefined> {
  const { rows } = await client.query<Claim>("SELECT id, lease_token, attempts FROM judge.claim_job($1)", [workerId]);
  return rows[0];
}

async function complete(client: Client, claimed: Pick<Claim, "id" | "lease_token">, stdout = "result"): Promise<boolean> {
  const { rows } = await client.query<{ accepted: boolean }>(
    "SELECT judge.complete_job($1, $2, 'ok', $3, '', 0, 1, 1, 1) AS accepted",
    [claimed.id, claimed.lease_token, stdout],
  );
  return rows[0].accepted;
}

const expireLease = (id: string) => owner.query("UPDATE judge.submissions SET lease_until = now() - interval '1 second' WHERE id = $1", [id]);

async function statusOf(id: string): Promise<string> {
  const { rows } = await owner.query<{ status: string }>("SELECT status FROM judge.submissions WHERE id = $1", [id]);
  return rows[0].status;
}

test("workers claiming at the same moment never get the same job", async () => {
  const jobIds = await Promise.all(Array.from({ length: 30 }, () => queueJob()));
  const workers = await Promise.all(Array.from({ length: 10 }, () => connectAs("judge_worker")));
  try {
    const claimedIds = (
      await Promise.all(
        workers.map(async (client, workerIndex) => {
          const ids: string[] = [];
          for (let round = 0; round < 3; round++) ids.push((await claim(client, `worker-${workerIndex}`))!.id);
          return ids;
        }),
      )
    ).flat();
    expect(new Set(claimedIds).size).toBe(30);
    expect(new Set(claimedIds)).toEqual(new Set(jobIds));
  } finally {
    await Promise.all(workers.map((client) => client.end()));
  }
});

test("an expired lease is taken over, and the stale worker's result is rejected", async () => {
  const jobId = await queueJob();
  const first = (await claim(worker, "worker-a"))!;
  await expireLease(jobId);
  const second = (await claim(worker, "worker-b"))!;
  expect(second.id).toBe(jobId);
  expect(second.lease_token).not.toBe(first.lease_token);
  expect(second.attempts).toBe(2);

  expect(await complete(worker, first, "stale")).toBe(false);
  expect(await complete(worker, second, "current")).toBe(true);
  const { rows } = await owner.query<{ stdout: string }>("SELECT stdout FROM judge.results WHERE submission_id = $1", [jobId]);
  expect(rows).toEqual([{ stdout: "current" }]);
});

test("fencing uses the claim's token, so reusing the worker id doesn't help a stale attempt", async () => {
  const jobId = await queueJob();
  const first = (await claim(worker, "worker-a"))!;
  await expireLease(jobId);
  const second = (await claim(worker, "worker-a"))!;
  expect(await complete(worker, first)).toBe(false);
  expect(await complete(worker, second)).toBe(true);
});

test("a forged token changes nothing", async () => {
  await queueJob();
  const claimed = (await claim(worker))!;
  const forged = { id: claimed.id, lease_token: randomUUID() };
  expect(await complete(worker, forged)).toBe(false);
  const { rows } = await worker.query<{ extended: boolean }>("SELECT judge.extend_lease($1, $2) AS extended", [claimed.id, forged.lease_token]);
  expect(rows[0].extended).toBe(false);
  expect(await statusOf(claimed.id)).toBe("running");
});

test("a result after the lease ran out, but before anyone reclaimed the job, is kept", async () => {
  const jobId = await queueJob();
  const claimed = (await claim(worker))!;
  await expireLease(jobId);
  expect(await complete(worker, claimed)).toBe(true);
  expect(await statusOf(jobId)).toBe("done");
});

test("extend_lease pushes the deadline out for the current claim", async () => {
  const jobId = await queueJob();
  const claimed = (await claim(worker))!;
  await owner.query("UPDATE judge.submissions SET lease_until = now() + interval '1 second' WHERE id = $1", [jobId]);
  const { rows } = await worker.query<{ extended: boolean }>("SELECT judge.extend_lease($1, $2) AS extended", [jobId, claimed.lease_token]);
  expect(rows[0].extended).toBe(true);
  const lease = await owner.query<{ seconds_left: number }>(
    "SELECT extract(epoch FROM lease_until - now())::float AS seconds_left FROM judge.submissions WHERE id = $1",
    [jobId],
  );
  expect(lease.rows[0].seconds_left).toBeGreaterThan(20);
});

test("the third expired lease makes the job dead", async () => {
  const jobId = await queueJob();
  for (let attempt = 1; attempt <= 3; attempt++) {
    const claimed = (await claim(worker))!;
    expect(claimed.attempts).toBe(attempt);
    await expireLease(jobId);
  }
  expect(await claim(worker)).toBeUndefined();
  expect(await statusOf(jobId)).toBe("dead");
});

test("the services' roles can't read or change any table", async () => {
  for (const client of [worker, api]) {
    await expect(client.query("SELECT * FROM judge.submissions")).rejects.toThrow(/permission denied/);
    await expect(client.query("SELECT * FROM judge.results")).rejects.toThrow(/permission denied/);
    await expect(client.query("UPDATE judge.submissions SET status = 'done'")).rejects.toThrow(/permission denied/);
  }
  // and each can only call its own functions
  await expect(createSubmission(worker, "someone")).rejects.toThrow(/permission denied/);
  await expect(claim(api)).rejects.toThrow(/permission denied/);
});

test("a run is only visible to the user who created it", async () => {
  const created = await createSubmission(api, "alice");
  const own = await api.query("SELECT id FROM judge.get_submission('alice', $1)", [created.submission_id]);
  const other = await api.query("SELECT id FROM judge.get_submission('mallory', $1)", [created.submission_id]);
  expect(own.rows).toHaveLength(1);
  expect(other.rows).toHaveLength(0);
});

test("a repeated idempotency key returns the first run instead of queuing another", async () => {
  const first = await createSubmission(api, "alice", "same-key-123");
  const second = await createSubmission(api, "alice", "same-key-123");
  expect(first.outcome).toBe("created");
  expect(second).toEqual({ outcome: "existing", submission_id: first.submission_id });
  const { rows } = await owner.query<{ count: string }>("SELECT count(*) FROM judge.submissions");
  expect(rows[0].count).toBe("1");
});

// what a worker would do, without one: every run of the user's is over
const finishRuns = (uid: string) =>
  owner.query("UPDATE judge.submissions SET status = 'done', lease_token = NULL, lease_until = NULL, finished_at = now() WHERE uid = $1", [uid]);

test("a user's second run waits until the first is over", async () => {
  expect((await createSubmission(api, "eager-user")).outcome).toBe("created");
  expect(await createSubmission(api, "eager-user")).toEqual({ outcome: "busy", submission_id: null });
  await owner.query("UPDATE judge.submissions SET status = 'running', lease_token = gen_random_uuid(), lease_until = now() + interval '30 seconds' WHERE uid = 'eager-user'");
  expect((await createSubmission(api, "eager-user")).outcome).toBe("busy");
  await finishRuns("eager-user");
  expect((await createSubmission(api, "eager-user")).outcome).toBe("created");
  // other users are unaffected
  expect((await createSubmission(api, "someone-else")).outcome).toBe("created");
});

test("the 11th run in a minute is refused", async () => {
  for (let run = 0; run < 10; run++) {
    expect((await createSubmission(api, "busy-user")).outcome).toBe("created");
    await finishRuns("busy-user");
  }
  expect(await createSubmission(api, "busy-user")).toEqual({ outcome: "minute_quota", submission_id: null });
  expect((await createSubmission(api, "someone-else")).outcome).toBe("created");
});

test("the 151st run in a day is refused", async () => {
  // 150 finished runs from earlier today, so only the daily limit applies
  await owner.query(
    "INSERT INTO judge.submissions (uid, language, source, source_sha256, graph, vertex_count, edge_count, idempotency_key, status, created_at, finished_at) " +
      "SELECT 'daily-user', 'cpp', 'int main() {}', sha256(''), $1, 0, 0, 'daily-key-' || lpad(n::text, 4, '0'), 'done', now() - interval '2 hours', now() - interval '2 hours' " +
      "FROM generate_series(1, 150) AS n",
    [EMPTY_GRAPH],
  );
  expect(await createSubmission(api, "daily-user")).toEqual({ outcome: "day_quota", submission_id: null });
});

test("simultaneous requests can't slip past the limits together", async () => {
  const clients = await Promise.all(Array.from({ length: 10 }, () => connectAs("judge_api")));
  try {
    const outcomes = (
      await Promise.all(
        clients.map(async (client) => {
          const results: string[] = [];
          for (let request = 0; request < 4; request++) results.push((await createSubmission(client, "racing-user")).outcome);
          return results;
        }),
      )
    ).flat();
    // 40 requests at once: the advisory lock lets exactly one through
    expect(outcomes.filter((outcome) => outcome === "created")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "busy")).toHaveLength(39);
  } finally {
    await Promise.all(clients.map((client) => client.end()));
  }
});

test("claiming and completing notify run_updates with the run's id", async () => {
  const listener = new Client({ connectionString: databaseUrl });
  await listener.connect();
  try {
    const payloads: string[] = [];
    listener.on("notification", (notification) => payloads.push(notification.payload ?? ""));
    await listener.query("LISTEN run_updates");
    const jobId = await queueJob();
    await complete(worker, (await claim(worker))!);
    await expect.poll(() => payloads).toEqual([jobId, jobId]);
  } finally {
    await listener.end();
  }
});

test("runs older than 90 days are deleted with their results", async () => {
  const jobId = await queueJob();
  await complete(worker, (await claim(worker))!);
  await owner.query("UPDATE judge.submissions SET created_at = now() - interval '91 days' WHERE id = $1", [jobId]);
  await queueJob();
  const { rows } = await worker.query<{ deleted: string }>("SELECT judge.delete_expired_submissions() AS deleted");
  expect(rows[0].deleted).toBe("1");
  const remaining = await owner.query<{ count: string }>("SELECT count(*) FROM judge.results");
  expect(remaining.rows[0].count).toBe("0");
});
