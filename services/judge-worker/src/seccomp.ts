import type { JudgeLanguage } from "../../../src/domain/sandbox/judge";

// seccomp policies (nsjail's Kafel language), passed to nsjail with --seccomp_string.
// No Node imports here, so unit tests can check them on any machine.
//
// - Running a C++ program is an allow list: the calls a statically linked graph program makes,
//   measured with strace on the templates and on programs using the standard containers,
//   sorting, exceptions, recursion, I/O, time and randomness. Anything else kills it (SIGSYS);
//   threads and processes are refused with an error the program can handle.
// - Everything else (the compilers, and the JVM, which needs ~45 calls and threads) gets a deny
//   list of the calls no such program needs: debugging, mounting, namespaces, BPF, io_uring,
//   keyrings, kernel modules. The jail's namespaces, mounts and cgroup do the rest.
//
// Kafel only knows the current architecture's system call names (arm64 has no open or
// arch_prctl) and uses the kernel's own (newfstat, newuname), so the C++ policy is built for the
// machine the worker runs on. The worker compiles every policy at startup.

export type Architecture = "x64" | "arm64";
export type Phase = "compile" | "run";

// CLONE_NEWNS, NEWCGROUP, NEWUTS, NEWIPC, NEWUSER, NEWPID, NEWNET
const CLONE_NAMESPACE_FLAGS = 0x7e020000;
const EPERM = 1;
const ENOTTY = 25;
const ENOSYS = 38;

const DENIED = [
  "ptrace", "process_vm_readv", "process_vm_writev",
  // umount is umount2(2): Kafel uses the kernel's name
  "mount", "umount", "pivot_root", "chroot", "unshare", "setns",
  "bpf", "perf_event_open", "userfaultfd",
  "io_uring_setup", "io_uring_enter", "io_uring_register",
  "keyctl", "add_key", "request_key",
  "init_module", "finit_module", "delete_module", "kexec_load", "kexec_file_load",
  "open_by_handle_at", "name_to_handle_at",
  "swapon", "swapoff", "reboot", "acct", "quotactl", "syslog", "fanotify_init",
];

const CPP_ALLOWED = [
  // nsjail installs the filter, then execs the program; the C++ jail holds nothing else to exec
  "execve",
  "read", "write", "readv", "writev", "lseek", "close",
  "brk", "mmap", "mprotect", "munmap", "mremap", "madvise",
  "futex", "getrandom", "prlimit64", "rseq", "set_robust_list", "set_tid_address",
  "exit", "exit_group",
  "clock_gettime", "clock_getres", "clock_nanosleep", "nanosleep", "gettimeofday", "getrusage", "times",
  // abort() signals itself, so a failed assert reports SIGABRT rather than a blocked call
  "getpid", "gettid", "tgkill",
  "rt_sigaction", "rt_sigprocmask", "rt_sigreturn", "sigaltstack",
  "sched_yield", "sched_getaffinity",
  // who and where the program is: read-only
  "getuid", "geteuid", "getgid", "getegid", "capget", "newuname",
  // files in /tmp (they count toward the memory limit) and the program's own /job
  "openat", "newfstatat", "statx", "readlinkat", "fcntl", "getdents64", "unlinkat", "ftruncate", "faccessat", "faccessat2",
];

// names that exist on one architecture only
const ARCHITECTURE_EXTRAS: Record<Architecture, { allowed: string[]; forks: string[] }> = {
  arm64: { allowed: ["newfstat"], forks: [] },
  x64: { allowed: ["newfstat", "newstat", "newlstat", "arch_prctl", "access", "readlink", "open", "poll"], forks: ["fork", "vfork"] },
};

const list = (names: string[]) => names.join(", ");

const DENY_POLICY = [
  "POLICY judge_deny {",
  `  KILL_PROCESS { ${list(DENIED)}, clone(flags) { (flags & ${CLONE_NAMESPACE_FLAGS}) != 0 } },`,
  // clone3's flags are in memory, where seccomp can't see them; glibc falls back to clone()
  `  ERRNO(${ENOSYS}) { clone3 }`,
  "}",
  "USE judge_deny DEFAULT ALLOW",
].join("\n");

function cppRunPolicy(architecture: Architecture): string {
  const extras = ARCHITECTURE_EXTRAS[architecture];
  return [
    "POLICY judge_cpp_run {",
    `  ALLOW { ${list([...CPP_ALLOWED, ...extras.allowed])} },`,
    // no threads and no processes: a refusal the program can report, rather than a kill
    `  ERRNO(${EPERM}) { ${list(["clone", "clone3", ...extras.forks])} },`,
    `  ERRNO(${ENOTTY}) { ioctl }`,
    "}",
    "USE judge_cpp_run DEFAULT KILL_PROCESS",
  ].join("\n");
}

export function seccompPolicy(language: JudgeLanguage, phase: Phase, architecture: Architecture): string {
  return language === "cpp" && phase === "run" ? cppRunPolicy(architecture) : DENY_POLICY;
}

export function currentArchitecture(nodeArchitecture: string): Architecture {
  if (nodeArchitecture === "x64" || nodeArchitecture === "arm64") return nodeArchitecture;
  throw new Error(`judge-worker has seccomp policies for x64 and arm64, not ${nodeArchitecture}`);
}
