import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { MAX_MESSAGE_CHARS, MAX_PROCESSES } from "../../../src/domain/sandbox/judge";
import { nsjailArguments, WORKER_PATHS, type JailRequest } from "./nsjail";
import type { JailOutcome } from "./verdict";

// Runs one compile or one run: a fresh cgroup v2 for memory, process and CPU limits, and nsjail
// inside it for everything else. The cgroup is created here rather than by nsjail so its counters
// (oom_kill, memory.peak, cpu usage) can still be read after the jail is gone.

const MEGABYTE = 1024 * 1024;
const JAIL_LOG_LIMIT_BYTES = 64 * 1024;
// the worker's own deadline, in case nsjail's time limit doesn't fire
const BACKSTOP_EXTRA_MILLISECONDS = 2_000;

export type JailRun = JailRequest & {
  stdin: string;
  outputLimitBytes: number;
  // the directory under which each jail gets its own cgroup (set up by entrypoint.sh)
  cgroupParent: string;
  signal: AbortSignal;
};

// keeps the first `limit` bytes; reports when more arrived
class CappedBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  private readonly limit: number;
  exceeded = false;

  constructor(limit: number) {
    this.limit = limit;
  }

  append(chunk: Buffer): boolean {
    const room = this.limit - this.size;
    if (chunk.length > room) {
      this.exceeded = true;
      if (room > 0) this.chunks.push(chunk.subarray(0, room));
      this.size = this.limit;
      return false;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
    return true;
  }

  // invalid UTF-8 becomes U+FFFD; NUL is dropped because Postgres text can't hold it
  text(): string {
    return new TextDecoder("utf-8").decode(Buffer.concat(this.chunks)).replaceAll("\u0000", "");
  }
}

async function writeControl(cgroupDirectory: string, file: string, value: string, optional = false) {
  try {
    await writeFile(join(cgroupDirectory, file), value);
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

async function readControl(cgroupDirectory: string, file: string): Promise<string | null> {
  try {
    return await readFile(join(cgroupDirectory, file), "utf8");
  } catch {
    return null;
  }
}

const statLine = (text: string | null, key: string) => {
  const match = text?.match(new RegExp(`^${key} (\\d+)$`, "m"));
  return match ? Number(match[1]) : null;
};

// kills every process in the cgroup, nsjail included
async function killCgroup(cgroupDirectory: string) {
  try {
    await writeControl(cgroupDirectory, "cgroup.kill", "1");
    return;
  } catch {
    // cgroup.kill needs Linux 5.14; before that, kill each process by hand
  }
  const processIds = (await readControl(cgroupDirectory, "cgroup.procs")) ?? "";
  for (const line of processIds.split("\n")) {
    const processId = Number(line);
    if (!Number.isInteger(processId) || processId <= 0) continue;
    try {
      process.kill(processId, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

async function removeCgroup(cgroupDirectory: string) {
  // kills anything still inside, then waits for the kernel to empty it
  await killCgroup(cgroupDirectory);
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      await rmdir(cgroupDirectory);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (code !== "EBUSY") throw error;
      await sleep(20);
    }
  }
  throw new Error(`cgroup ${cgroupDirectory} still has processes after being killed`);
}

export async function runInJail(run: JailRun): Promise<JailOutcome> {
  const cgroupDirectory = join(run.cgroupParent, randomUUID());
  await mkdir(cgroupDirectory);
  try {
    await writeControl(cgroupDirectory, "memory.max", String(run.limits.memoryMb * MEGABYTE));
    await writeControl(cgroupDirectory, "memory.swap.max", "0", true);
    // one process over the limit kills the whole jail, not just that process
    await writeControl(cgroupDirectory, "memory.oom.group", "1");
    await writeControl(cgroupDirectory, "pids.max", String(MAX_PROCESSES));
    // one CPU's worth of time per period, however many threads
    await writeControl(cgroupDirectory, "cpu.max", "100000 100000");

    const stdout = new CappedBuffer(run.outputLimitBytes);
    // stderr is only ever shown as a message
    const stderr = new CappedBuffer(MAX_MESSAGE_CHARS);
    const jailLog = new CappedBuffer(JAIL_LOG_LIMIT_BYTES);
    let killedByWorker = false;

    const startedAt = performance.now();
    const child = spawn(WORKER_PATHS.inCgroup, [cgroupDirectory, WORKER_PATHS.nsjail, ...nsjailArguments(run)], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    const killJail = () => {
      killCgroup(cgroupDirectory).catch(() => child.kill("SIGKILL"));
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (!stdout.append(chunk)) killJail();
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));
    (child.stdio[3] as Readable).on("data", (chunk: Buffer) => jailLog.append(chunk));
    // the program may exit without reading all of its input
    child.stdin.on("error", () => {});
    child.stdin.end(run.stdin);

    const backstop = setTimeout(() => {
      killedByWorker = true;
      killJail();
    }, run.limits.wallSeconds * 1000 + BACKSTOP_EXTRA_MILLISECONDS);
    const onAbort = () => {
      killedByWorker = true;
      killJail();
    };
    run.signal.addEventListener("abort", onAbort);

    let exitCode: number | null;
    try {
      exitCode = await new Promise<number | null>((resolve, reject) => {
        child.on("error", reject);
        // after the streams have closed, so all output has been read
        child.on("close", (code) => resolve(code));
      });
    } finally {
      clearTimeout(backstop);
      run.signal.removeEventListener("abort", onAbort);
    }
    const wallMs = Math.round(performance.now() - startedAt);

    const memoryEvents = await readControl(cgroupDirectory, "memory.events");
    const cpuStat = await readControl(cgroupDirectory, "cpu.stat");
    // memory.peak needs Linux 5.19 or later
    const memoryPeak = await readControl(cgroupDirectory, "memory.peak");
    const cpuMicroseconds = statLine(cpuStat, "usage_usec");

    return {
      exitCode,
      stdout: stdout.text(),
      stderr: stderr.text(),
      outputExceeded: stdout.exceeded,
      killedByWorker,
      cpuMs: cpuMicroseconds === null ? null : Math.round(cpuMicroseconds / 1000),
      wallMs,
      peakKb: memoryPeak === null ? null : Math.round(Number(memoryPeak.trim()) / 1024),
      oomKills: statLine(memoryEvents, "oom_kill") ?? 0,
      jailLog: jailLog.text(),
    };
  } finally {
    await removeCgroup(cgroupDirectory);
  }
}
