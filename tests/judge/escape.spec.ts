import { expect, test } from "@playwright/test";
import { traverse } from "../../src/domain/graph/traversal";
import { parseOutput } from "../../src/domain/sandbox/protocol";
import { JUDGE_LIMITS, MAX_RUN_OUTPUT_BYTES } from "../../src/domain/sandbox/judge";
import { REFERENCE_PROGRAMS } from "../unit/referencePrograms";
import { compareWithBuiltIn, PARITY_GRAPHS } from "../unit/parity";
import { COMPLETE_100, judge, program, readReport, SQUARE } from "./helpers";

// Real programs through the whole judge: judge-api → Postgres → judge-worker → nsjail.
// Each must get the expected verdict, and the worker must stay healthy for the next test.

const kindAndNode = (steps: { kind: string; node: string }[]) => steps.filter((step) => step.kind !== "log").map((step) => `${step.kind}:${step.node}`);

test.describe("programs that should work", () => {
  // every built-in algorithm can be written as a program that animates exactly like it
  for (const language of ["cpp", "java"] as const) {
    for (const algorithm of ["dfs", "bfs", "kruskal", "prim", "dijkstra"] as const) {
      test(`${algorithm} written in ${language} animates exactly like the built-in`, async () => {
        for (const doc of Object.values(PARITY_GRAPHS[algorithm])) {
          const result = await judge(language, REFERENCE_PROGRAMS[language][algorithm], doc);
          expect(result.verdict, result.message).toBe("ok");
          const parsed = parseOutput(result.stdout.split("\n").filter((line) => line !== ""), doc);
          expect(parsed.error).toBeNull();
          const { actual, expected } = compareWithBuiltIn(doc, algorithm, parsed);
          expect(actual).toEqual(expected);
        }
      });
    }
  }

  test("#include <bits/stdc++.h> compiles within the limits", async () => {
    const result = await judge("cpp", program("every_header.cpp"));
    expect(result.verdict, result.message).toBe("ok");
    expect(result.stdout.trim()).toBe("123");
  });

  test("a C++ program gets no threads, as an error it can handle", async () => {
    const result = await judge("cpp", program("threads.cpp"));
    expect(result.verdict, result.message).toBe("ok");
    expect(readReport(result.stdout).threads).toBe("refused");
  });

  test("a DFS traces the densest allowed graph within the output limit", async () => {
    for (const language of ["cpp", "java"] as const) {
      const result = await judge(language, REFERENCE_PROGRAMS[language].dfs, COMPLETE_100);
      expect(result.verdict, result.message).toBe("ok");
      const parsed = parseOutput(result.stdout.split("\n").filter((line) => line !== ""), COMPLETE_100);
      expect(parsed.error).toBeNull();
      expect(kindAndNode(parsed.steps)).toEqual(kindAndNode(traverse(COMPLETE_100, "dfs").steps));
    }
  });
});

test.describe("compile errors", () => {
  test("a C++ program without traverse() is told what to write", async () => {
    const result = await judge("cpp", '#include "graph.h"\nvoid travel(const judge::Graph&, int) {}\n', SQUARE, { asIs: true });
    expect(result.verdict).toBe("compile_error");
    expect(result.message).toContain("Define void traverse(const Graph& graph, int start)");
  });

  test("a C++ program with its own main is told to leave it out", async () => {
    const result = await judge("cpp", '#include "graph.h"\nvoid traverse(const judge::Graph&, int) {}\nint main() {}\n');
    expect(result.verdict).toBe("compile_error");
    expect(result.message).toContain("Leave out main()");
  });

  test("a Java program without traverse() is told what to write", async () => {
    const result = await judge("java", "public class Main {\n  static void travel(judge.Graph graph, int start) {}\n}\n", SQUARE, { asIs: true });
    expect(result.verdict).toBe("runtime_error");
    expect(result.message).toContain("Define static void traverse(Graph graph, int start) in class Main");
  });

  test("a C++ error points at the line in main.cpp", async () => {
    const result = await judge("cpp", program("compile_error.cpp"));
    expect(result.verdict).toBe("compile_error");
    // g++ cites main.cpp by name with a line:column; the exact line varies by g++ version (the
    // missing ';' is on line 2, but newer g++ flags it at the next token, on line 3).
    expect(result.message).toMatch(/main\.cpp:\d+:\d+: error/);
    expect(result.message).not.toContain("/job/");
  });

  test("a Java error points at the line in Main.java", async () => {
    const result = await judge("java", program("compile_error.java"));
    expect(result.verdict).toBe("compile_error");
    expect(result.message).toMatch(/Main\.java:3: error/);
  });
});

test.describe("limits", () => {
  test("an endless loop stops at the CPU limit", async () => {
    const result = await judge("cpp", program("spin.cpp"));
    expect(result.verdict).toBe("timeout");
    expect(result.message).toContain("CPU time");
  });

  test("a program that sleeps stops at the wall-clock limit", async () => {
    const result = await judge("cpp", program("sleep.cpp"));
    expect(result.verdict).toBe("timeout");
    expect(result.message).toContain("more than 2 s");
    expect(result.wallMs).toBeLessThan(6_000);
  });

  test("allocating 2 GB stops at the memory limit", async () => {
    const result = await judge("cpp", program("allocate.cpp"));
    expect(result.verdict).toBe("memory");
    expect(result.stdout).not.toContain("allocated everything");
    expect(result.peakKb).toBeLessThanOrEqual(JUDGE_LIMITS.cpp.run.memoryMb * 1024);
  });

  test("files in /tmp count toward the memory limit", async () => {
    const withFiles = await judge("cpp", program("tmp_counts.cpp"));
    expect(withFiles.verdict).toBe("memory");
    // the same program without the /tmp files fits
    const withoutFiles = await judge("cpp", program("tmp_counts.cpp").replace("WRITE_TMP = true", "WRITE_TMP = false"));
    expect(withoutFiles.verdict, withoutFiles.message).toBe("ok");
  });

  test("a C++ fork bomb gets no children at all", async () => {
    const result = await judge("cpp", program("fork_bomb.cpp"));
    expect(result.verdict, result.message).toBe("ok");
    expect(readReport(result.stdout).children).toBe("0");
  });

  test("a C++ program has nothing else to run", async () => {
    const source = '#include <cerrno>\n#include <cstdio>\n#include <unistd.h>\nint main() {\n  execl("/bin/sh", "sh", "-c", "echo escaped", nullptr);\n  std::printf("exec=%d\\n", errno);\n}\n';
    const result = await judge("cpp", source);
    expect(result.verdict, result.message).toBe("ok");
    // ENOENT: the run jail holds only the program, /dev and /tmp
    expect(readReport(result.stdout).exec).toBe("2");
  });

  test("100 MB of output stops at the output limit", async () => {
    const result = await judge("cpp", program("output_flood.cpp"));
    expect(result.verdict).toBe("output_limit");
    expect(result.stdout.length).toBeLessThanOrEqual(MAX_RUN_OUTPUT_BYTES);
  });

  test("a crash names the signal and keeps stderr", async () => {
    const result = await judge("cpp", program("segfault.cpp"));
    expect(result.verdict).toBe("runtime_error");
    expect(result.message).toContain("about to crash");
    expect(result.message).toContain("SIGSEGV");
  });

  test("filling the Java heap gives a memory verdict with the stack trace", async () => {
    const result = await judge("java", program("heap_fill.java"));
    expect(result.verdict).toBe("memory");
    expect(result.message).toContain("java.lang.OutOfMemoryError");
    expect(result.message).toMatch(/Main\.java:\d+/);
  });

  test("Java memory outside the heap is limited too", async () => {
    const result = await judge("java", program("direct_memory.java"));
    expect(result.verdict).toBe("memory");
  });

  test("too many Java threads hit the process limit", async () => {
    const result = await judge("java", program("many_threads.java"));
    expect(result.verdict).toBe("runtime_error");
    expect(result.message).toContain("too many threads");
  });
});

test.describe("isolation", () => {
  test("the program runs as nobody, with no capabilities", async () => {
    const report = readReport((await judge("cpp", program("inspect.cpp"))).stdout);
    expect(report.uid).toBe("65534");
    expect(report.gid).toBe("65534");
    expect(report.effective_capabilities).toBe("0");
    expect(report.permitted_capabilities).toBe("0");
  });

  test("the environment and file descriptors are clean", async () => {
    const report = readReport((await judge("cpp", program("inspect.cpp"))).stdout);
    expect(report.environment).toBe("HOME,LANG,PATH");
    expect(report.extra_descriptors).toBe("0");
    expect(report.hostname).toBe("jail");
  });

  test("a C++ program's file system holds only itself, /dev and /tmp", async () => {
    const report = readReport((await judge("cpp", program("inspect.cpp"))).stdout);
    // it's linked statically, so no toolchain, libraries or /etc are mounted
    expect(report.root.split(",").sort()).toEqual(["dev", "job", "tmp"]);
    expect(report.etc).toBe("");
    expect(report.opt_judge).toBe("");
    expect(report.write_tmp).toBe("1");
    expect(report.write_job).toBe("0");
    expect(report.write_usr).toBe("0");
    expect(report.write_root).toBe("0");
    expect(report.proc).toBe("0");
    expect(report.sys).toBe("0");
    expect(report.secrets).toBe("0");
    expect(report.passwd).toBe("0");
  });

  test("opening a socket kills a C++ program", async () => {
    const result = await judge("cpp", program("network.cpp"));
    expect(result.verdict, result.message).toBe("runtime_error");
    expect(result.message).toContain("system call that isn't allowed");
  });

  test("the JVM sees the same jail", async () => {
    const result = await judge("java", program("inspect.java"));
    expect(result.verdict, result.message).toBe("ok");
    const report = readReport(result.stdout);
    expect(report.Uid.split(/\s+/)).toEqual(["65534", "65534", "65534", "65534"]);
    expect(report.CapEff).toBe("0000000000000000");
    expect(report.CapBnd).toBe("0000000000000000");
    // no way to gain privileges, even through a setuid program
    expect(report.NoNewPrivs).toBe("1");
    // 2 = a seccomp filter is installed
    expect(report.Seccomp).toBe("2");
    expect(report.environment).toBe("HOME,LANG,PATH");
    expect(report.internet).toBe("blocked");
  });

  test("one job leaves nothing behind for the next", async () => {
    const first = readReport((await judge("cpp", program("marker.cpp"))).stdout);
    const second = readReport((await judge("cpp", program("marker.cpp"))).stdout);
    for (const report of [first, second]) {
      expect(report.tmp_existed).toBe("0");
      expect(report.job_existed).toBe("0");
      expect(report.job_writable).toBe("0");
    }
  });
});

test.describe("seccomp", () => {
  const blockedCalls: [name: string, headers: string, call: string][] = [
    ["ptrace", "#include <sys/ptrace.h>", "ptrace(PTRACE_TRACEME, 0, nullptr, nullptr)"],
    ["unshare a user namespace", "#include <sched.h>", "unshare(CLONE_NEWUSER)"],
    ["mount", "#include <sys/mount.h>", 'mount("none", "/tmp", "tmpfs", 0, nullptr)'],
    ["bpf", "#include <sys/syscall.h>\n#include <unistd.h>", "syscall(SYS_bpf, 0, nullptr, 0)"],
    ["io_uring", "#include <sys/syscall.h>\n#include <unistd.h>", "syscall(SYS_io_uring_setup, 1, nullptr)"],
  ];

  for (const [name, headers, call] of blockedCalls) {
    test(`${name} kills the program`, async () => {
      const source = `${headers}\n#include <cstdio>\n\nint main() {\n  std::printf("before\\n");\n  std::fflush(stdout);\n  long result = ${call};\n  std::printf("returned %ld\\n", result);\n}\n`;
      const result = await judge("cpp", source);
      expect(result.verdict, result.message).toBe("runtime_error");
      expect(result.message).toContain("system call that isn't allowed");
      expect(result.stdout).toContain("before");
      expect(result.stdout).not.toContain("returned");
    });
  }
});
