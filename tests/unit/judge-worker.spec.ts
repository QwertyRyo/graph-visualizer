import { expect, test } from "@playwright/test";
import { JAVA_HEAP_MB, JUDGE_LIMITS } from "../../src/domain/sandbox/judge";
import { nsjailArguments, TOOLCHAIN_PATHS } from "../../services/judge-worker/src/nsjail";
import { seccompPolicy } from "../../services/judge-worker/src/seccomp";
import {
  classifyRun,
  cleanMessage,
  describeCompileFailure,
  jailSetupFailure,
  type JailOutcome,
} from "../../services/judge-worker/src/verdict";

// The worker's pure parts: the exact nsjail command line, and the verdict for each way a jail ends.
// The jails themselves need Linux: see tests/judge.

const cppRun = JUDGE_LIMITS.cpp.run;
const javaRun = JUDGE_LIMITS.java.run;

function outcome(changes: Partial<JailOutcome> = {}): JailOutcome {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    outputExceeded: false,
    killedByWorker: false,
    cpuMs: 10,
    wallMs: 50,
    peakKb: 2048,
    oomKills: 0,
    jailLog: "",
    ...changes,
  };
}

test.describe("nsjail command line", () => {
  const request = (language: "cpp" | "java", phase: "compile" | "run") =>
    nsjailArguments({ language, phase, jobDirectory: "/var/judge/job-abc", limits: JUDGE_LIMITS[language][phase], toolchainPaths: TOOLCHAIN_PATHS, architecture: "x64" });

  // the value after each occurrence of a flag
  const valuesOf = (argumentList: string[], flag: string) =>
    argumentList.flatMap((argument, position) => (argument === flag ? [argumentList[position + 1]] : []));

  test("runs as nobody inside and outside the jail, never as root outside", () => {
    const argumentList = request("cpp", "run");
    expect(valuesOf(argumentList, "--user")).toEqual(["65534:65534"]);
    expect(valuesOf(argumentList, "--group")).toEqual(["65534:65534"]);
  });

  test("the job directory is writable only while compiling", () => {
    expect(valuesOf(request("cpp", "compile"), "--bindmount")).toContain("/var/judge/job-abc:/job");
    expect(valuesOf(request("cpp", "run"), "--bindmount")).not.toContain("/var/judge/job-abc:/job");
    expect(valuesOf(request("cpp", "run"), "--bindmount_ro")).toContain("/var/judge/job-abc:/job");
  });

  test("a C++ run mounts no toolchain: the program is linked statically", () => {
    const argumentList = request("cpp", "run");
    expect(valuesOf(argumentList, "--bindmount_ro")).toEqual(["/dev/zero", "/dev/urandom", "/var/judge/job-abc:/job"]);
    expect(request("cpp", "compile")).toContain("-static");
  });

  test("the toolchain is read-only and the only other writable things are /dev/null and /tmp", () => {
    const argumentList = request("java", "run");
    for (const path of TOOLCHAIN_PATHS) expect(valuesOf(argumentList, "--bindmount_ro")).toContain(path);
    expect(valuesOf(argumentList, "--bindmount")).toEqual(["/dev/null"]);
    expect(valuesOf(argumentList, "--mount")).toEqual([`none:/tmp:tmpfs:size=${64 * 1024 * 1024}`]);
  });

  test("seccomp, no network, a clean environment and the phase's limits", () => {
    const argumentList = request("java", "run");
    expect(valuesOf(argumentList, "--seccomp_string")).toEqual([seccompPolicy("java", "run", "x64")]);
    expect(argumentList).toContain("--iface_no_lo");
    expect(valuesOf(argumentList, "--env")).toEqual(["PATH=/usr/bin:/bin", "HOME=/tmp", "LANG=C.UTF-8"]);
    expect(valuesOf(argumentList, "--rlimit_cpu")).toEqual([String(javaRun.cpuSeconds)]);
    expect(valuesOf(argumentList, "--time_limit")).toEqual([String(javaRun.wallSeconds)]);
    expect(valuesOf(argumentList, "--max_cpus")).toEqual(["1"]);
  });

  test("a C++ run gets no /proc; compilers and the JVM do", () => {
    expect(request("cpp", "run")).toContain("--disable_proc");
    expect(request("cpp", "compile")).not.toContain("--disable_proc");
    expect(request("java", "run")).not.toContain("--disable_proc");
  });

  test("the command comes last, after --", () => {
    const argumentList = request("java", "run");
    const command = argumentList.slice(argumentList.indexOf("--") + 1);
    expect(command[0]).toBe("/usr/bin/java");
    expect(command).toContain(`-Xmx${JAVA_HEAP_MB}m`);
    // the judge's main, which calls the user's Main.traverse
    expect(command.at(-1)).toBe("judge.Harness");
    expect(request("cpp", "run").slice(-2)).toEqual(["--", "/job/main"]);
  });
});

test.describe("verdicts", () => {
  test("a clean exit is ok, and stderr still shows", () => {
    const result = classifyRun("cpp", outcome({ stdout: '@@ {"e":"visit","v":0}\n', stderr: "debug line" }), cppRun);
    expect(result.verdict).toBe("ok");
    expect(result.stdout).toContain("visit");
    expect(result.message).toBe("debug line");
  });

  test("too much output wins over everything else", () => {
    const result = classifyRun("cpp", outcome({ outputExceeded: true, exitCode: null, oomKills: 1 }), cppRun);
    expect(result.verdict).toBe("output_limit");
  });

  test("a cgroup OOM kill is a memory verdict with the total limit", () => {
    const result = classifyRun("cpp", outcome({ exitCode: 137, oomKills: 1 }), cppRun);
    expect(result.verdict).toBe("memory");
    expect(result.message).toContain(`${cppRun.memoryMb} MB of memory in total`);
  });

  test("a Java OutOfMemoryError is a memory verdict that keeps the stack trace", () => {
    const stderr = 'Exception in thread "main" java.lang.OutOfMemoryError: Java heap space\n\tat Main.main(Main.java:7)';
    const result = classifyRun("java", outcome({ exitCode: 1, stderr }), javaRun);
    expect(result.verdict).toBe("memory");
    expect(result.message).toContain(`heap limit is ${JAVA_HEAP_MB} MB`);
    expect(result.message).toContain("Main.java:7");
  });

  test("running out of threads in Java is the process limit, not memory", () => {
    const stderr = "java.lang.OutOfMemoryError: unable to create native thread: possibly out of memory or process/resource limits reached";
    const result = classifyRun("java", outcome({ exitCode: 1, stderr }), javaRun);
    expect(result.verdict).toBe("runtime_error");
    expect(result.message).toContain("too many threads");
  });

  test("SIGXCPU or a kill near the CPU limit is a CPU timeout", () => {
    expect(classifyRun("cpp", outcome({ exitCode: 128 + 24, cpuMs: cppRun.cpuSeconds * 1000 + 1 }), cppRun).message).toContain(`${cppRun.cpuSeconds} s of CPU time`);
    expect(classifyRun("cpp", outcome({ exitCode: 137, cpuMs: 1990 }), cppRun).verdict).toBe("timeout");
  });

  test("nsjail's wall-clock limit, or the worker's backstop, is a wall-clock timeout", () => {
    const sleeping = outcome({ exitCode: 137, cpuMs: 3, wallMs: 5200, jailLog: "[I][...] pid=2 run time >= time limit (5 >= 5)" });
    expect(classifyRun("cpp", sleeping, cppRun).message).toContain(`more than ${cppRun.wallSeconds} s`);
    expect(classifyRun("cpp", outcome({ exitCode: null, killedByWorker: true, cpuMs: 3 }), cppRun).verdict).toBe("timeout");
  });

  test("a program that uses most of its CPU but exits on its own is fine", () => {
    expect(classifyRun("cpp", outcome({ exitCode: 0, cpuMs: 1990 }), cppRun).verdict).toBe("ok");
  });

  test("a seccomp kill explains the blocked system call", () => {
    const result = classifyRun("cpp", outcome({ exitCode: 128 + 31 }), cppRun);
    expect(result.verdict).toBe("runtime_error");
    expect(result.message).toContain("system call that isn't allowed");
  });

  test("a crash names the signal and keeps stderr", () => {
    const result = classifyRun("cpp", outcome({ exitCode: 128 + 11, stderr: "about to crash" }), cppRun);
    expect(result.verdict).toBe("runtime_error");
    expect(result.message).toContain("about to crash");
    expect(result.message).toContain("SIGSEGV");
    expect(classifyRun("cpp", outcome({ exitCode: 3 }), cppRun).message).toBe("The program exited with code 3.");
  });
});

test.describe("compiling", () => {
  const compileLimits = JUDGE_LIMITS.cpp.compile;

  test("a successful compile has no failure", () => {
    expect(describeCompileFailure(outcome(), compileLimits)).toBeNull();
  });

  test("compiler errors point at the user's file, not the jail's path", () => {
    const stderr = "/job/main.cpp:3:5: error: expected ';' before '}' token";
    expect(describeCompileFailure(outcome({ exitCode: 1, stderr }), compileLimits)).toBe("main.cpp:3:5: error: expected ';' before '}' token");
  });

  test("a compiler out of memory or time says so", () => {
    expect(describeCompileFailure(outcome({ exitCode: 137, oomKills: 1 }), compileLimits)).toContain("768 MB");
    expect(describeCompileFailure(outcome({ exitCode: 128 + 24, cpuMs: 10_050 }), compileLimits)).toContain("10 s of CPU time");
  });
});

test.describe("jail failures", () => {
  test("nsjail's own errors mean the jail didn't start, not that the user's code failed", () => {
    const jailLog = "[I][2026] Mode: STANDALONE_ONCE\n[E][2026][7] mountPt():123 mount('/lib64') failed\n[F][2026][7] Launching child process failed";
    expect(jailSetupFailure(outcome({ exitCode: 255, jailLog }))).toContain("mount('/lib64') failed");
    expect(jailSetupFailure(outcome({ exitCode: 125, jailLog: "[F] in-cgroup.sh: couldn't join /sys/fs/cgroup/jobs/x" }))).not.toBeNull();
  });

  test("a program that exits with 255 by itself is not a jail failure", () => {
    expect(jailSetupFailure(outcome({ exitCode: 255, jailLog: "[I][2026] pid=2 exited with status: 255" }))).toBeNull();
  });

  test("seccomp warnings don't count as a failed jail", () => {
    expect(jailSetupFailure(outcome({ exitCode: 159, jailLog: "[W][2026] pid=2 committed a syscall/seccomp violation" }))).toBeNull();
  });
});

test("long messages are cut off with a notice", () => {
  const message = cleanMessage("x".repeat(100_000));
  expect(message.length).toBe(65_536);
  expect(message.endsWith("(cut off)")).toBe(true);
});

test.describe("seccomp policies", () => {
  for (const architecture of ["x64", "arm64"] as const) {
    test(`a C++ run is an allow list: no threads, processes or sockets (${architecture})`, () => {
      const policy = seccompPolicy("cpp", "run", architecture);
      expect(policy).toMatch(/USE judge_cpp_run DEFAULT KILL_PROCESS$/);
      expect(policy).toMatch(/ERRNO\(1\) \{ clone, clone3/);
      for (const name of ["socket", "connect", "ptrace", "mount", "unshare", "bpf", "io_uring_setup", "execveat"]) {
        expect(policy, `allows ${name}`).not.toMatch(new RegExp(`\\b${name}\\b`));
      }
    });
  }

  test("names exist only on their own architecture", () => {
    expect(seccompPolicy("cpp", "run", "arm64")).not.toMatch(/\b(arch_prctl|open|access|fork)\b/);
    expect(seccompPolicy("cpp", "run", "x64")).toMatch(/\barch_prctl\b/);
  });

  test("compilers and the JVM get the deny list", () => {
    for (const policy of [seccompPolicy("cpp", "compile", "x64"), seccompPolicy("java", "compile", "x64"), seccompPolicy("java", "run", "arm64")]) {
      expect(policy).toMatch(/USE judge_deny DEFAULT ALLOW$/);
      expect(policy).toMatch(/KILL_PROCESS \{ ptrace,/);
    }
  });
});
