import type { Pool } from "pg";
import type { JudgeLanguage, RunResult } from "../../../src/domain/sandbox/judge";

// The worker's only ways into the database: four SECURITY DEFINER functions. Its role has no
// table privileges, so these are all an escaped program could ever call with the worker's login.

export type ClaimedJob = {
  id: string;
  language: JudgeLanguage;
  source: string;
  graph: unknown;
  leaseToken: string;
  attempts: number;
};

type ClaimRow = { id: string; language: JudgeLanguage; source: string; graph: unknown; lease_token: string; attempts: number };

export async function claimJob(pool: Pool, workerId: string): Promise<ClaimedJob | null> {
  const { rows } = await pool.query<ClaimRow>(
    "SELECT id, language, source, graph, lease_token, attempts FROM judge.claim_job($1)",
    [workerId],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, language: row.language, source: row.source, graph: row.graph, leaseToken: row.lease_token, attempts: row.attempts };
}

// false: the lease is gone (another worker reclaimed the job), so this worker must stop
export async function extendLease(pool: Pool, job: ClaimedJob): Promise<boolean> {
  const { rows } = await pool.query<{ extended: boolean }>("SELECT judge.extend_lease($1, $2) AS extended", [job.id, job.leaseToken]);
  return rows[0]?.extended === true;
}

// false: the result was rejected because this worker's claim is no longer the current one
export async function completeJob(pool: Pool, job: ClaimedJob, result: RunResult): Promise<boolean> {
  const { rows } = await pool.query<{ accepted: boolean }>(
    "SELECT judge.complete_job($1, $2, $3, $4, $5, $6, $7, $8, $9) AS accepted",
    [job.id, job.leaseToken, result.verdict, result.stdout, result.message, result.exitCode, result.cpuMs, result.wallMs, result.peakKb],
  );
  return rows[0]?.accepted === true;
}

export async function deleteExpiredSubmissions(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ deleted: string }>("SELECT judge.delete_expired_submissions() AS deleted");
  return Number(rows[0]?.deleted ?? 0);
}
