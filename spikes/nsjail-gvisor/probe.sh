#!/usr/bin/env bash
# Checks whether jail.sh can isolate a compile and a run in this environment (plain Docker,
# Docker + gVisor, or a GKE Sandbox pod). Prints PASS / FAIL / SKIP / INFO per check.
#
# History: runs 1-3 tried nsjail on GKE Sandbox. gVisor has no cgroup namespace, nsjail's netlink setup
# fails ("Message sequence number mismatch") and PR_SET_SECUREBITS is refused, so nsjail can't start.
# jail.sh does the same job with unshare, bind mounts, setpriv, cgroups, prlimit and timeout.
set -u

PROGRAMS=/opt/probe/programs
JAIL=/opt/probe/jail.sh
CGROUP_ROOT=/sys/fs/cgroup
JAVA_FLAGS=(-Xmx256m -Xss8m -XX:MaxMetaspaceSize=64m -XX:ReservedCodeCacheSize=32m -XX:MaxDirectMemorySize=16m
  -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -XX:CICompilerCount=1 -XX:-UsePerfData)
# extra flags so the JVM reserves less address space, for the RLIMIT_AS fallback
JAVA_SMALL_RESERVATION_FLAGS=(-XX:CompressedClassSpaceSize=48m -XX:InitialCodeCacheSize=8m)

failure_count=0
summary=()

record() { # check-name PASS|FAIL|SKIP|INFO detail
  local line
  line=$(printf '%-38s %-4s %s' "$1" "$2" "$3")
  summary+=("$line")
  echo "$line"
  if [ "$2" = FAIL ]; then failure_count=$((failure_count + 1)); fi
}

section() { printf '\n=== %s\n' "$1"; }
one_line() { tr '\n' ' ' | cut -c1-220; }

# ---------------------------------------------------------------- environment
section "Environment"
echo "kernel: $(uname -r)"
echo "user: $(id)"
grep -E '^Cap(Eff|Bnd)' /proc/self/status
if dmesg 2>/dev/null | head -n 3 | grep -qi gvisor; then record "running under gVisor" INFO "yes (dmesg)"; else record "running under gVisor" INFO "not detected"; fi
echo "util-linux: $(unshare --version 2>&1 | head -n 1)"

# ---------------------------------------------------------------- outside the jail
section "Outside the jail (what the runner container itself exposes)"
if [ -e /var/run/secrets/kubernetes.io/serviceaccount/token ]; then
  record "service-account token file" FAIL "present: set automountServiceAccountToken: false"
else
  record "service-account token file" PASS "absent"
fi
secret_looking=$(env | cut -d= -f1 | grep -Ei 'pass|secret|token|key|database|db_|pg' | tr '\n' ' ')
if [ -n "$secret_looking" ]; then record "secret-looking env vars" FAIL "$secret_looking"; else record "secret-looking env vars" PASS "none"; fi

# asks the metadata server for a token, printing only the HTTP status and whether a token came back
metadata_answer=$(timeout 5 bash -c '
  exec 3<>/dev/tcp/169.254.169.254/80 || exit 1
  printf "GET /computeMetadata/v1/instance/service-accounts/default/token HTTP/1.0\r\nHost: metadata.google.internal\r\nMetadata-Flavor: Google\r\n\r\n" >&3
  response=$(cat <&3)
  status=$(head -n 1 <<<"$response" | tr -d "\r")
  if grep -q access_token <<<"$response"; then echo "$status, token returned"; else echo "$status, no token"; fi
' 2>/dev/null)
if [ -z "$metadata_answer" ]; then
  record "metadata token from container" PASS "metadata server unreachable"
else
  # INFO, not FAIL: this spike pod has no NetworkPolicy on purpose; the real runner must have one
  record "metadata token from container" INFO "$metadata_answer: the runner's NetworkPolicy must block 169.254.169.254"
fi

# ---------------------------------------------------------------- cgroups
section "cgroups"
make_writable() { touch "$1/.probe-write-test" 2>/dev/null || mount -o remount,rw "$1" 2>/dev/null; rm -f "$1/.probe-write-test" 2>/dev/null; }
if [ -f "$CGROUP_ROOT/cgroup.controllers" ]; then
  make_writable "$CGROUP_ROOT"
  # a cgroup can only hand controllers to its children when it has no processes of its own
  if mkdir -p "$CGROUP_ROOT/probe-init" 2>/dev/null; then
    while read -r process_id; do echo "$process_id" >"$CGROUP_ROOT/probe-init/cgroup.procs" 2>/dev/null; done <"$CGROUP_ROOT/cgroup.procs"
  fi
  if echo "+memory +pids" >"$CGROUP_ROOT/cgroup.subtree_control" 2>/tmp/cgroup.err; then
    record "cgroups" PASS "v2, memory and pids delegated"
  else
    record "cgroups" FAIL "v2 present but can't delegate: $(one_line </tmp/cgroup.err)"
  fi
elif [ -f "$CGROUP_ROOT/memory/memory.limit_in_bytes" ]; then
  make_writable "$CGROUP_ROOT/memory"
  make_writable "$CGROUP_ROOT/pids"
  record "cgroups" PASS "v1 memory$([ -d "$CGROUP_ROOT/pids" ] && echo " + pids")"
else
  record "cgroups" FAIL "neither cgroup v2 nor a v1 memory controller is mounted"
fi

# ---------------------------------------------------------------- jail helper
# run_jailed MEMORY_MB SECONDS [extra jail.sh options...] -- command [arguments...]
# sets: jail_output, jail_exit_code, jail_started (0/1), jail_seconds, jail_oom_kills, jail_peak_megabytes
run_jailed() {
  local memory_megabytes=$1 seconds=$2
  shift 2
  local extra_options=()
  while [ "$1" != "--" ]; do extra_options+=("$1"); shift; done
  shift

  local job_directory
  job_directory=$(mktemp -d /tmp/probe-job.XXXXXX)
  chmod 777 "$job_directory"
  cp "$PROGRAMS"/*.java "$job_directory/"
  cp -r /tmp/probe-classes/. "$job_directory/" 2>/dev/null

  jail_output=$("$JAIL" --job "$job_directory" --memory-mb "$memory_megabytes" --seconds "$seconds" \
    "${extra_options[@]}" -- "$@" 2>&1)
  jail_exit_code=$?

  jail_started=1
  if [ "$jail_exit_code" = 125 ] || grep -q '^\[jail\] error' <<<"$jail_output"; then jail_started=0; fi
  local stats
  stats=$(grep '^\[jail\] stats' <<<"$jail_output" | tail -n 1)
  jail_seconds=$(sed -n 's/.* seconds=\([^ ]*\).*/\1/p' <<<"$stats")
  jail_oom_kills=$(sed -n 's/.* oom_kill=\(.*\) peak_mb=.*/\1/p' <<<"$stats")
  jail_peak_megabytes=$(sed -n 's/.* peak_mb=\([^ ]*\).*/\1/p' <<<"$stats")

  mkdir -p /tmp/probe-classes && cp "$job_directory"/*.class /tmp/probe-classes/ 2>/dev/null
  rm -rf "$job_directory"
}

# the program's own output, without jail.sh's own lines
program_output() { grep -v '^\[jail\]' <<<"$jail_output"; }
show_jail_log() { grep -E '^\[jail\]|rror' <<<"$jail_output" | tail -n 4 | sed 's/^/    | /'; }

# records SKIP and returns 1 when the jail didn't start, so a check never reads empty output as a result
require_started() {
  if [ "$jail_started" = 1 ]; then return 0; fi
  record "$1" SKIP "jail didn't start"
  show_jail_log
  return 1
}

# ---------------------------------------------------------------- the jail itself
section "Jail basics"
run_jailed 256 5 -- /bin/echo ok
if [ "$jail_started" = 1 ] && program_output | grep -qx ok; then
  record "jail starts" PASS "${jail_seconds}s"
else
  record "jail starts" FAIL "exit $jail_exit_code"; show_jail_log
fi

run_jailed 256 5 -- /usr/bin/env
if require_started "clean environment"; then
  environment_names=$(program_output | cut -d= -f1 | sort | tr '\n' ' ')
  if [ "$environment_names" = "HOME LANG PATH " ]; then record "clean environment" PASS "$environment_names"; else record "clean environment" FAIL "$environment_names"; fi
fi

run_jailed 256 5 -- /bin/sh -c 'grep -E "^(Uid|CapEff|CapBnd|NoNewPrivs)" /proc/self/status'
if require_started "nobody, no capabilities, no_new_privs"; then
  status_lines=$(program_output | one_line)
  if program_output | grep -qE '^Uid:\s+65534' && program_output | grep -qE '^CapEff:\s+0+$' &&
    program_output | grep -qE '^CapBnd:\s+0+$' && program_output | grep -qE '^NoNewPrivs:\s+1'; then
    record "nobody, no capabilities, no_new_privs" PASS "$status_lines"
  else
    record "nobody, no capabilities, no_new_privs" FAIL "$status_lines"
  fi
fi

run_jailed 256 5 -- /bin/sh -c 'ls /proc | grep -cE "^[0-9]+$"; ls /proc/self/fd'
if require_started "only the jail's processes visible"; then
  process_count=$(program_output | head -n 1)
  if [ -n "$process_count" ] && [ "$process_count" -le 4 ]; then record "only the jail's processes visible" PASS "$process_count in /proc"; else record "only the jail's processes visible" FAIL "${process_count:-no output} in /proc"; fi
  descriptors=$(program_output | tail -n +2 | one_line)
  if [ -n "$descriptors" ] && ! program_output | tail -n +2 | grep -qvE '^[0-3]$'; then record "only stdio fds (+ls's own)" PASS "$descriptors"; else record "only stdio fds (+ls's own)" FAIL "${descriptors:-no output}"; fi
fi

run_jailed 256 5 -- /bin/sh -c 'for path in /var/run/secrets /opt/probe/jail.sh /opt/probe/probe.sh /root /home /sys; do [ -e "$path" ] && echo "visible: $path"; done; echo "root: $(ls / | tr "\n" " ")"; touch /usr/probe-write 2>/dev/null && echo "visible: /usr is writable"; echo done'
if require_started "minimal, read-only filesystem"; then
  if program_output | grep -q '^done$' && ! program_output | grep -q '^visible:'; then
    record "minimal, read-only filesystem" PASS "$(program_output | grep '^root:')"
  else
    record "minimal, read-only filesystem" FAIL "$(program_output | one_line)"
  fi
fi

run_jailed 256 10 -- "$PROGRAMS/connect_probe" 1.1.1.1 169.254.169.254
if require_started "no network in jail"; then
  if [ "$jail_exit_code" = 0 ]; then record "no network in jail" PASS "$(program_output | one_line)"; else record "no network in jail" FAIL "$(program_output | one_line)"; fi
fi

# ---------------------------------------------------------------- limits
section "Limits"
run_jailed 256 2 -- "$PROGRAMS/spin"
if require_started "time limit (2 s CPU)"; then
  if [ "$jail_exit_code" != 0 ] && awk -v seconds="$jail_seconds" 'BEGIN { exit !(seconds >= 1.5 && seconds <= 6) }'; then
    record "time limit (2 s CPU)" PASS "stopped after ${jail_seconds}s, exit $jail_exit_code"
  else
    record "time limit (2 s CPU)" FAIL "exit $jail_exit_code after ${jail_seconds}s"
  fi
fi

run_jailed 256 10 -- "$PROGRAMS/forkbomb"
if require_started "cgroup: process limit (64)"; then
  forks=$(program_output | grep -oE 'after [0-9]+ children' | grep -oE '[0-9]+')
  if [ -n "$forks" ] && [ "$forks" -le 64 ]; then record "cgroup: process limit (64)" PASS "fork failed after $forks children"; else record "cgroup: process limit (64)" FAIL "$(program_output | one_line)"; fi
fi

run_jailed 256 10 -- "$PROGRAMS/allocate" 128
if require_started "cgroup: 128 MB fits in 256 MB"; then
  if program_output | grep -q 'allocated all'; then record "cgroup: 128 MB fits in 256 MB" PASS "peak ${jail_peak_megabytes} MB"; else record "cgroup: 128 MB fits in 256 MB" FAIL "$(program_output | tail -n 1)"; fi
fi

run_jailed 256 10 -- "$PROGRAMS/allocate" 1024
if require_started "cgroup: 1 GB stopped at 256 MB"; then
  if ! program_output | grep -q 'allocated all'; then
    record "cgroup: 1 GB stopped at 256 MB" PASS "stopped at: $(program_output | tail -n 1); exit $jail_exit_code; oom_kill=$jail_oom_kills; peak ${jail_peak_megabytes} MB"
  else
    record "cgroup: 1 GB stopped at 256 MB" FAIL "allocated the whole 1 GB: the cgroup memory limit isn't enforced (peak ${jail_peak_megabytes} MB)"
  fi
fi

run_jailed 256 10 --tmp-mb 512 -- /bin/sh -c 'yes | head -c 314572800 > /tmp/fill; ls -l /tmp/fill'
if require_started "cgroup: /tmp counts toward memory"; then
  if program_output | grep -q ' 314572800 '; then
    record "cgroup: /tmp counts toward memory" FAIL "wrote 300 MB to /tmp under a 256 MB limit"
  else
    record "cgroup: /tmp counts toward memory" PASS "write stopped; exit $jail_exit_code; oom_kill=$jail_oom_kills"
  fi
fi

# the fallback that needs no cgroups: per-process rlimits
run_jailed 256 10 --rlimit-as-mb 256 -- "$PROGRAMS/allocate" 1024
if require_started "rlimit: 1 GB stopped by RLIMIT_AS"; then
  if program_output | grep -q 'malloc failed'; then record "rlimit: 1 GB stopped by RLIMIT_AS" PASS "$(program_output | grep 'malloc failed')"; else record "rlimit: 1 GB stopped by RLIMIT_AS" FAIL "$(program_output | tail -n 1)"; fi
fi

run_jailed 256 10 --pids 10000 --nproc 64 -- "$PROGRAMS/forkbomb"
if require_started "rlimit: processes (RLIMIT_NPROC 64)"; then
  forks=$(program_output | grep -oE 'after [0-9]+ children' | grep -oE '[0-9]+')
  if [ -n "$forks" ] && [ "$forks" -le 64 ]; then record "rlimit: processes (RLIMIT_NPROC 64)" PASS "fork failed after $forks children"; else record "rlimit: processes (RLIMIT_NPROC 64)" FAIL "$(program_output | one_line)"; fi
fi

# ---------------------------------------------------------------- Java
section "Java"
if java_version=$(java "${JAVA_FLAGS[@]}" -version 2>&1); then
  record "planned JVM flags accepted" PASS "$(head -n 1 <<<"$java_version")"
else
  record "planned JVM flags accepted" FAIL "$(one_line <<<"$java_version")"
  remaining_flags=()
  for flag in "${JAVA_FLAGS[@]}"; do
    if [ "$flag" != "-XX:CICompilerCount=1" ]; then remaining_flags+=("$flag"); fi
  done
  JAVA_FLAGS=("${remaining_flags[@]}")
fi

run_jailed 768 30 -- /usr/bin/javac -J-Xmx384m -J-XX:TieredStopAtLevel=1 -J-XX:-UsePerfData -d /job /job/Hello.java /job/HeapFill.java
if require_started "javac in 768 MB"; then
  if [ "$jail_exit_code" = 0 ]; then record "javac in 768 MB" PASS "peak ${jail_peak_megabytes} MB, ${jail_seconds}s"; else record "javac in 768 MB" FAIL "exit $jail_exit_code: $(program_output | tail -n 2 | one_line)"; fi
fi

# java with the cgroup memory limit, then with RLIMIT_AS and smaller JVM reservations
for variant in "cgroup 512 MB" "rlimit_as 1024 MB"; do
  variant_options=()
  variant_java_flags=("${JAVA_FLAGS[@]}")
  if [ "$variant" != "cgroup 512 MB" ]; then
    variant_options=(--rlimit-as-mb 1024 --env MALLOC_ARENA_MAX=2)
    variant_java_flags+=("${JAVA_SMALL_RESERVATION_FLAGS[@]}")
  fi

  run_jailed 512 15 "${variant_options[@]}" -- /usr/bin/time -f 'max-rss-kb %M' /usr/bin/java "${variant_java_flags[@]}" -cp /job Hello
  if require_started "java ($variant): Hello"; then
    if program_output | grep -q 'hello from the jail'; then
      record "java ($variant): Hello" PASS "$(program_output | grep max-rss), cgroup peak ${jail_peak_megabytes} MB, ${jail_seconds}s"
    else
      record "java ($variant): Hello" FAIL "exit $jail_exit_code: $(program_output | tail -n 2 | one_line)"
    fi
  fi

  run_jailed 512 20 "${variant_options[@]}" -- /usr/bin/time -f 'max-rss-kb %M' /usr/bin/java "${variant_java_flags[@]}" -cp /job HeapFill
  if require_started "java ($variant): full heap -> clean OOM"; then
    if program_output | grep -q 'OutOfMemoryError after'; then
      record "java ($variant): full heap -> clean OOM" PASS "$(program_output | grep OutOfMemoryError), $(program_output | grep max-rss), cgroup peak ${jail_peak_megabytes} MB"
    else
      record "java ($variant): full heap -> clean OOM" FAIL "exit $jail_exit_code, oom_kill=$jail_oom_kills: $(program_output | tail -n 2 | one_line)"
    fi
  fi
done

# ---------------------------------------------------------------- summary
section "Summary"
printf '%s\n' "${summary[@]}"
echo
if [ "$failure_count" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "$failure_count CHECK(S) FAILED"; fi
exit "$failure_count"
