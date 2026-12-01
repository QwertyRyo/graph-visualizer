import { spawnSync } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { Client, Pool } from "pg";
import { executeJob, InfrastructureError } from "./execute";
import { JUDGE_LANGUAGES } from "../../../src/domain/sandbox/judge";
import { TOOLCHAIN_PATHS, WORKER_PATHS } from "./nsjail";
import { currentArchitecture, seccompPolicy, type Architecture } from "./seccomp";
import { claimJob, completeJob, deleteExpiredSubmissions, extendLease, type ClaimedJob } from "./queue";

// judge-worker: LISTEN jobs → claim_job → nsjail compile → nsjail run → complete_job.
// It runs a fixed number of jobs at once, renews each lease every 10 s, and never runs user
// code outside nsjail. Logs record ids, verdicts and timings, never source or output.

const LEASE_RENEWAL_MILLISECONDS = 10_000;
// in case a notification is missed
const POLL_MILLISECONDS = 5_000;
const RETENTION_MILLISECONDS = 60 * 60 * 1000;
const SHUTDOWN_GRACE_MILLISECONDS = 60_000;

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

const config = {
  databaseUrl: requiredEnvironment("DATABASE_URL"),
  workerId: process.env.JUDGE_WORKER_ID || hostname(),
  concurrency: Number(process.env.JUDGE_CONCURRENCY || "2"),
  workDirectory: process.env.JUDGE_WORK_DIRECTORY || "/var/judge",
  cgroupParent: process.env.JUDGE_CGROUP_DIRECTORY || "/sys/fs/cgroup/jobs",
};

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, workerId: config.workerId, ...fields }));
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------- waking idle slots

let waiters: Array<() => void> = [];

function wakeAll() {
  const current = waiters;
  waiters = [];
  for (const wake of current) wake();
}

function waitForWork(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      waiters = waiters.filter((waiter) => waiter !== finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    waiters.push(finish);
  });
}

// ---------------------------------------------------------------------------- jobs

let stopping = false;

// what every jail on this machine shares
type Machine = { toolchainPaths: readonly string[]; architecture: Architecture };

async function handleJob(pool: Pool, job: ClaimedJob, machine: Machine) {
  const leaseLost = new AbortController();
  const renewal = setInterval(() => {
    extendLease(pool, job)
      .then((extended) => {
        if (!extended) leaseLost.abort();
      })
      .catch((error) => log("lease_renewal_failed", { jobId: job.id, error: errorText(error) }));
  }, LEASE_RENEWAL_MILLISECONDS);

  const startedAt = Date.now();
  try {
    const result = await executeJob(job, {
      workDirectory: config.workDirectory,
      cgroupParent: config.cgroupParent,
      ...machine,
      signal: leaseLost.signal,
    });
    if (leaseLost.signal.aborted) {
      log("lease_lost", { jobId: job.id, attempt: job.attempts });
      return;
    }
    const accepted = await completeJob(pool, job, result);
    log("job_done", {
      jobId: job.id,
      language: job.language,
      attempt: job.attempts,
      verdict: result.verdict,
      accepted,
      cpuMs: result.cpuMs,
      wallMs: result.wallMs,
      peakKb: result.peakKb,
      totalMs: Date.now() - startedAt,
    });
  } catch (error) {
    // left for its lease to expire, so another attempt can pick it up (three at most)
    const kind = error instanceof InfrastructureError ? "infrastructure" : "unexpected";
    log("job_failed", { jobId: job.id, attempt: job.attempts, kind, error: errorText(error) });
  } finally {
    clearInterval(renewal);
  }
}

async function runSlot(pool: Pool, machine: Machine) {
  while (!stopping) {
    let job: ClaimedJob | null;
    try {
      job = await claimJob(pool, config.workerId);
    } catch (error) {
      log("claim_failed", { error: errorText(error) });
      await waitForWork(POLL_MILLISECONDS);
      continue;
    }
    if (job === null) {
      await waitForWork(POLL_MILLISECONDS);
      continue;
    }
    await handleJob(pool, job, machine);
  }
}

// ---------------------------------------------------------------------------- startup

async function checkSetup() {
  await access(WORKER_PATHS.nsjail, constants.X_OK);
  await access(WORKER_PATHS.inCgroup, constants.X_OK);
  await access(config.workDirectory, constants.W_OK);
  // entrypoint.sh creates it and hands the controllers down to it
  await access(`${config.cgroupParent}/cgroup.subtree_control`, constants.R_OK);
  if (!Number.isInteger(config.concurrency) || config.concurrency < 1) throw new Error("JUDGE_CONCURRENCY must be a positive integer");
}

// Kafel compiles a policy only when a jail starts, and knows only this machine's system call
// names: compile every policy now, so a bad one stops the worker instead of failing every job
function checkPolicies(architecture: Architecture) {
  for (const language of JUDGE_LANGUAGES) {
    for (const phase of ["compile", "run"] as const) {
      const check = spawnSync(WORKER_PATHS.nsjail, ["--mode", "o", "--disable_proc", "--seccomp_string", seccompPolicy(language, phase, architecture), "--", "/nonexistent"], {
        encoding: "utf8",
        timeout: 10_000,
      });
      const output = `${check.stdout}${check.stderr}`;
      if (output.includes("Couldn't prepare sandboxing policy")) {
        const reason = output.split("\n").find((line) => line.includes("Could not compile policy")) ?? output;
        throw new Error(`the ${language} ${phase} seccomp policy doesn't compile on ${architecture}: ${reason}`);
      }
    }
  }
}

async function main() {
  await checkSetup();
  const architecture = currentArchitecture(process.arch);
  checkPolicies(architecture);
  const machine: Machine = { toolchainPaths: TOOLCHAIN_PATHS.filter((path) => existsSync(path)), architecture };

  const pool = new Pool({ connectionString: config.databaseUrl, max: config.concurrency + 2 });
  pool.on("error", (error) => log("database_pool_error", { error: errorText(error) }));

  // a dedicated connection that only listens; if it drops, restart the whole worker
  const listener = new Client({ connectionString: config.databaseUrl });
  listener.on("error", (error) => {
    log("listener_failed", { error: errorText(error) });
    process.exit(1);
  });
  listener.on("notification", wakeAll);
  await listener.connect();
  await listener.query("LISTEN jobs");

  const retention = setInterval(() => {
    deleteExpiredSubmissions(pool)
      .then((deleted) => log("retention", { deleted }))
      .catch((error) => log("retention_failed", { error: errorText(error) }));
  }, RETENTION_MILLISECONDS);

  log("started", { concurrency: config.concurrency, ...machine });
  const slots = Array.from({ length: config.concurrency }, () => runSlot(pool, machine));

  const shutDown = (signalName: string) => {
    if (stopping) return;
    stopping = true;
    log("stopping", { signal: signalName });
    wakeAll();
    setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MILLISECONDS).unref();
  };
  process.on("SIGTERM", () => shutDown("SIGTERM"));
  process.on("SIGINT", () => shutDown("SIGINT"));

  // finishes the jobs in progress before exiting
  await Promise.all(slots);
  clearInterval(retention);
  await listener.end();
  await pool.end();
  log("stopped");
}

main().catch((error) => {
  log("fatal", { error: errorText(error) });
  process.exit(1);
});
