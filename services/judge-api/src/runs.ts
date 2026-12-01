import type { Pool } from "pg";
import type { GraphDoc } from "../../../src/domain/graph/schema";
import type { JudgeLanguage, RunStatus, RunView, Verdict } from "../../../src/domain/sandbox/judge";

// judge-api's only ways into the database: two SECURITY DEFINER functions. Its role has no
// table privileges, and get_submission only returns the caller's own runs.

export type CreateOutcome = "created" | "existing" | "busy" | "minute_quota" | "day_quota" | "queue_full";

export async function createSubmission(
  pool: Pool,
  uid: string,
  language: JudgeLanguage,
  source: string,
  graph: GraphDoc,
  idempotencyKey: string,
): Promise<{ outcome: CreateOutcome; id: string | null }> {
  const { rows } = await pool.query<{ outcome: CreateOutcome; submission_id: string | null }>(
    "SELECT outcome, submission_id FROM judge.create_submission($1, $2, $3, $4, $5)",
    [uid, language, source, JSON.stringify(graph), idempotencyKey],
  );
  return { outcome: rows[0].outcome, id: rows[0].submission_id };
}

type SubmissionRow = {
  id: string;
  language: JudgeLanguage;
  status: RunStatus;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  verdict: Verdict | null;
  stdout: string | null;
  message: string | null;
  exit_code: number | null;
  cpu_ms: number | null;
  wall_ms: number | null;
  // bigint arrives as a string
  peak_kb: string | null;
};

export async function getSubmission(pool: Pool, uid: string, id: string): Promise<RunView | null> {
  const { rows } = await pool.query<SubmissionRow>("SELECT * FROM judge.get_submission($1, $2)", [uid, id]);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    language: row.language,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
    result:
      row.verdict === null
        ? null
        : {
            verdict: row.verdict,
            stdout: row.stdout ?? "",
            message: row.message ?? "",
            exitCode: row.exit_code,
            cpuMs: row.cpu_ms,
            wallMs: row.wall_ms,
            peakKb: row.peak_kb === null ? null : Number(row.peak_kb),
          },
  };
}
