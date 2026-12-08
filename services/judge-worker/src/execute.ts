import { chown, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseGraphDoc } from "../../../src/domain/graph/schema";
import { JUDGE_LIMITS, MAX_MESSAGE_CHARS, MAX_RUN_OUTPUT_BYTES, type RunResult } from "../../../src/domain/sandbox/judge";
import { serializeGraph } from "../../../src/domain/sandbox/protocol";
import { runInJail } from "./jail";
import { SOURCE_FILE } from "./nsjail";
import type { Architecture } from "./seccomp";
import type { ClaimedJob } from "./queue";
import { classifyRun, describeCompileFailure, jailSetupFailure, type JailOutcome } from "./verdict";

// One job: write the source into a fresh directory, compile it in one jail, run it in another.

// the user the jailed program runs as, inside and outside the jail
const NOBODY = 65534;

export type ExecuteOptions = {
  workDirectory: string;
  cgroupParent: string;
  toolchainPaths: readonly string[];
  architecture: Architecture;
  // aborted when the worker loses the job's lease or shuts down
  signal: AbortSignal;
};

// The jail itself failed, not the user's code. The job is left for its lease to expire, so
// another attempt (up to three) can pick it up.
export class InfrastructureError extends Error {}

function requireJailStarted(outcome: JailOutcome, phase: string) {
  const failure = jailSetupFailure(outcome);
  if (failure !== null) throw new InfrastructureError(`the ${phase} jail couldn't start:\n${failure}`);
}

export async function executeJob(job: ClaimedJob, options: ExecuteOptions): Promise<RunResult> {
  // validated by judge-api already; checked again because it came out of the database
  const input = serializeGraph(parseGraphDoc(job.graph));
  const limits = JUDGE_LIMITS[job.language];
  const jobDirectory = await mkdtemp(join(options.workDirectory, "job-"));
  try {
    // the jailed user may write here while compiling; the run sees it read-only
    await chown(jobDirectory, NOBODY, NOBODY);
    await writeFile(join(jobDirectory, SOURCE_FILE[job.language]), job.source, { mode: 0o644 });
    if (job.language === "java") {
      await mkdir(join(jobDirectory, "classes"));
      await chown(join(jobDirectory, "classes"), NOBODY, NOBODY);
    }
    const jailBase = {
      language: job.language,
      jobDirectory,
      cgroupParent: options.cgroupParent,
      toolchainPaths: options.toolchainPaths,
      architecture: options.architecture,
      signal: options.signal,
    };

    const compile = await runInJail({
      ...jailBase,
      phase: "compile",
      limits: limits.compile,
      stdin: "",
      outputLimitBytes: MAX_MESSAGE_CHARS,
    });
    requireJailStarted(compile, "compile");
    const compileFailure = describeCompileFailure(compile, limits.compile);
    if (compileFailure !== null) {
      return {
        verdict: "compile_error",
        stdout: "",
        message: compileFailure,
        exitCode: compile.exitCode,
        cpuMs: compile.cpuMs,
        wallMs: compile.wallMs,
        peakKb: compile.peakKb,
      };
    }

    const run = await runInJail({
      ...jailBase,
      phase: "run",
      limits: limits.run,
      stdin: input,
      outputLimitBytes: MAX_RUN_OUTPUT_BYTES,
    });
    requireJailStarted(run, "run");
    return classifyRun(job.language, run, limits.run);
  } finally {
    await rm(jobDirectory, { recursive: true, force: true });
  }
}
