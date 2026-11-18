import { JAVA_HEAP_MB, type JudgeLanguage, type PhaseLimits } from "../../../src/domain/sandbox/judge";

// How each compile and each run is jailed. No Node imports here, so unit tests can check the
// exact command line on any machine.

export type Phase = "compile" | "run";

export const WORKER_PATHS = {
  nsjail: "/usr/local/bin/nsjail",
  // joins a cgroup, then becomes nsjail, so the jail is limited from its first instruction
  inCgroup: "/opt/judge/in-cgroup.sh",
  seccompPolicy: "/opt/judge/seccomp.kafel",
  // graph.h, the judge package for Java (graph.jar)
  helperLibraries: "/opt/judge/lib",
} as const;

// What the jail may see of the worker image, all read-only. The worker passes only the ones that
// exist (for example, /lib64 is missing on arm64).
export const TOOLCHAIN_PATHS = [
  "/usr",
  "/lib",
  "/lib64",
  "/bin",
  "/etc/alternatives",
  "/etc/ld.so.cache",
  "/etc/java-21-openjdk",
  WORKER_PATHS.helperLibraries,
] as const;

// nobody, mapped to nobody outside the jail too (nsjail would otherwise map it to root outside)
const NOBODY = 65534;
const TMP_MEGABYTES = 64;
const FILE_SIZE_MEGABYTES = 64;
const STACK_MEGABYTES = 64;
const OPEN_FILES = 256;

export const SOURCE_FILE: Record<JudgeLanguage, string> = { cpp: "main.cpp", java: "Main.java" };

export const JAVA_RUN_FLAGS = [
  `-Xmx${JAVA_HEAP_MB}m`,
  "-Xss8m",
  "-XX:MaxMetaspaceSize=64m",
  "-XX:ReservedCodeCacheSize=32m",
  "-XX:MaxDirectMemorySize=16m",
  // one GC thread, the quick JIT only: fewer threads, less native memory, faster start
  "-XX:+UseSerialGC",
  "-XX:TieredStopAtLevel=1",
  // no hsperfdata files in /tmp
  "-XX:-UsePerfData",
];

// the command each phase runs, as the jail sees the file system
export function jailedCommand(language: JudgeLanguage, phase: Phase): string[] {
  const graphJar = `${WORKER_PATHS.helperLibraries}/graph.jar`;
  if (language === "cpp") {
    return phase === "compile"
      ? ["/usr/bin/g++", "-std=gnu++20", "-O2", "-pipe", `-I${WORKER_PATHS.helperLibraries}`, "-o", "/job/main", "/job/main.cpp"]
      : ["/job/main"];
  }
  return phase === "compile"
    ? [
        "/usr/bin/javac",
        "-J-Xmx384m",
        "-J-XX:+UseSerialGC",
        "-J-XX:TieredStopAtLevel=1",
        "-J-XX:-UsePerfData",
        "-encoding",
        "UTF-8",
        "-cp",
        graphJar,
        "-d",
        "/job/classes",
        "/job/Main.java",
      ]
    : ["/usr/bin/java", ...JAVA_RUN_FLAGS, "-cp", `/job/classes:${graphJar}`, "Main"];
}

export type JailRequest = {
  language: JudgeLanguage;
  phase: Phase;
  // the worker's directory for this job, mounted at /job (writable only while compiling)
  jobDirectory: string;
  limits: PhaseLimits;
  toolchainPaths: readonly string[];
};

// nsjail's own limits; memory and process count are the cgroup's job (see jail.ts)
export function nsjailArguments({ language, phase, jobDirectory, limits, toolchainPaths }: JailRequest): string[] {
  const compiling = phase === "compile";
  const argumentList = [
    "--mode", "o",
    // nsjail's own messages go to fd 3, apart from the program's stderr
    "--log_fd", "3",
    "--hostname", "jail",
    "--cwd", "/job",
    "--user", `${NOBODY}:${NOBODY}`,
    "--group", `${NOBODY}:${NOBODY}`,
    "--time_limit", String(limits.wallSeconds),
    "--max_cpus", "1",
    // memory is limited by the cgroup; an address-space limit would break the JVM
    "--rlimit_as", "inf",
    "--rlimit_cpu", String(limits.cpuSeconds),
    "--rlimit_fsize", String(FILE_SIZE_MEGABYTES),
    "--rlimit_nofile", String(OPEN_FILES),
    "--rlimit_stack", String(STACK_MEGABYTES),
    // an empty network namespace; leave even loopback down
    "--iface_no_lo",
    "--seccomp_policy", WORKER_PATHS.seccompPolicy,
    // nsjail clears the environment; these are the only variables the program gets
    "--env", "PATH=/usr/bin:/bin",
    "--env", "HOME=/tmp",
    "--env", "LANG=C.UTF-8",
    ...toolchainPaths.flatMap((path) => ["--bindmount_ro", path]),
    "--bindmount", "/dev/null",
    "--bindmount_ro", "/dev/zero",
    "--bindmount_ro", "/dev/urandom",
    compiling ? "--bindmount" : "--bindmount_ro", `${jobDirectory}:/job`,
    // counts toward the cgroup's memory limit, like everything else the program uses
    "--mount", `none:/tmp:tmpfs:size=${TMP_MEGABYTES * 1024 * 1024}`,
  ];
  // a compiled C++ program doesn't need /proc; the compilers and the JVM do
  if (language === "cpp" && !compiling) argumentList.push("--disable_proc");
  return [...argumentList, "--", ...jailedCommand(language, phase)];
}
