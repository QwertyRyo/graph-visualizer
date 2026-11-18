#!/usr/bin/env bash
# Runs one command isolated inside the runner container, using standard Linux tools that work under
# gVisor (nsjail doesn't: no cgroup namespace, its netlink setup fails, and PR_SET_SECUREBITS is refused).
#
# Usage: jail.sh --job DIR [--memory-mb N] [--pids N] [--seconds N] [--wall-seconds N]
#                [--rlimit-as-mb N] [--nproc N] [--tmp-mb N] [--env NAME=VALUE]... -- command [arguments...]
#
# Isolation:
#   - new mount, pid, net, ipc and uts namespaces (no network interfaces except a loopback that's down)
#   - a minimal root: the toolchain read-only, DIR at /job, a private tmpfs /tmp, /dev/{null,zero,urandom}
#   - runs as nobody, no capabilities (bounding set emptied), no_new_privs, empty environment
#   - a cgroup per run (v1 or v2) for memory and process count; rlimits; a wall-clock timeout
# Exit code: the command's own, or 125 when the jail itself couldn't be set up.
# Last line on stderr: "[jail] stats exit=N seconds=S oom_kill=N peak_mb=N"
set -u

JAIL_USER_ID=65534
CGROUP_ROOT=/sys/fs/cgroup
# what the jailed program can see, all read-only; symlinks (e.g. /bin -> usr/bin) are recreated as symlinks
READ_ONLY_PATHS=(/usr /lib /lib64 /lib32 /libx32 /bin /sbin /etc/alternatives /etc/java-21-openjdk /etc/ld.so.cache /opt/probe/programs)

fail() {
  echo "[jail] error: $*" >&2
  exit 125
}

# ------------------------------------------------------------------ inner: runs inside the new namespaces as root
if [ "${1:-}" = --inner ]; then
  shift
  root_directory=$(mktemp -d /tmp/jail-root.XXXXXX) || fail "mktemp"
  mount -t tmpfs -o size=16m,mode=755 jail-root "$root_directory" || fail "can't mount the jail's root tmpfs"

  for path in "${READ_ONLY_PATHS[@]}"; do
    [ -e "$path" ] || continue
    target="$root_directory$path"
    mkdir -p "$(dirname "$target")"
    if [ -L "$path" ]; then
      ln -s "$(readlink "$path")" "$target"
      continue
    fi
    if [ -d "$path" ]; then mkdir -p "$target"; else touch "$target"; fi
    mount --bind "$path" "$target" || fail "can't bind $path"
    mount -o remount,bind,ro "$target" || fail "can't make $path read-only"
  done

  mkdir -p "$root_directory/job" "$root_directory/tmp" "$root_directory/proc" "$root_directory/dev"
  mount --bind "$JAIL_JOB" "$root_directory/job" || fail "can't bind the job directory"
  mount -t tmpfs -o "size=${JAIL_TMP_MB}m,mode=1777,nosuid,nodev" jail-tmp "$root_directory/tmp" || fail "can't mount /tmp"
  # a fresh /proc for the new pid namespace: only the jail's own processes are visible
  mount -t proc -o nosuid,nodev,noexec proc "$root_directory/proc" || fail "can't mount /proc"
  for device in null zero urandom; do
    touch "$root_directory/dev/$device"
    mount --bind "/dev/$device" "$root_directory/dev/$device" || fail "can't bind /dev/$device"
  done
  mount -o remount,ro,bind "$root_directory" 2>/dev/null || mount -o remount,ro "$root_directory" || fail "can't make the root read-only"
  hostname jail 2>/dev/null

  # close every file descriptor above stderr, so nothing from the runner leaks in
  for descriptor_path in /proc/self/fd/*; do
    descriptor=${descriptor_path##*/}
    if [ "$descriptor" -gt 2 ] 2>/dev/null; then eval "exec ${descriptor}>&-" 2>/dev/null; fi
  done

  limit_flags=(--cpu="$JAIL_SECONDS" --nofile=256 --fsize=$((64 * 1024 * 1024)) --core=0)
  if [ -n "$JAIL_RLIMIT_AS_MB" ]; then limit_flags+=(--as=$((JAIL_RLIMIT_AS_MB * 1024 * 1024))); fi
  if [ -n "$JAIL_NPROC" ]; then limit_flags+=(--nproc="$JAIL_NPROC"); fi

  environment=(PATH=/usr/bin:/bin HOME=/tmp LANG=C.UTF-8)
  for variable in $JAIL_EXTRA_ENV; do environment+=("$variable"); done

  exec chroot "$root_directory" /usr/bin/setpriv \
    --reuid="$JAIL_USER_ID" --regid="$JAIL_USER_ID" --clear-groups \
    --inh-caps=-all --bounding-set=-all --no-new-privs \
    -- /usr/bin/env -i -C /job "${environment[@]}" \
    /usr/bin/prlimit "${limit_flags[@]}" -- "$@"
fi

# ------------------------------------------------------------------ outer: options, cgroups, timeout, stats
job_directory=""
memory_megabytes=256
process_limit=64
cpu_seconds=5
wall_seconds=""
rlimit_as_megabytes=""
nproc_limit=""
tmp_megabytes=64
extra_environment=""
while [ $# -gt 0 ] && [ "$1" != "--" ]; do
  case "$1" in
    --job) job_directory=$2; shift 2 ;;
    --memory-mb) memory_megabytes=$2; shift 2 ;;
    --pids) process_limit=$2; shift 2 ;;
    --seconds) cpu_seconds=$2; shift 2 ;;
    --wall-seconds) wall_seconds=$2; shift 2 ;;
    --rlimit-as-mb) rlimit_as_megabytes=$2; shift 2 ;;
    --nproc) nproc_limit=$2; shift 2 ;;
    --tmp-mb) tmp_megabytes=$2; shift 2 ;;
    --env) extra_environment="$extra_environment $2"; shift 2 ;;
    *) fail "unknown option $1" ;;
  esac
done
[ "${1:-}" = "--" ] || fail "missing -- before the command"
shift
[ $# -gt 0 ] || fail "no command"
[ -d "$job_directory" ] || fail "--job must be a directory"
wall_seconds=${wall_seconds:-$((cpu_seconds + 2))}

# a cgroup per run: v2 if delegated, otherwise v1 memory + pids
procs_files=()
created_cgroups=()
memory_cgroup=""
cgroup_version=none
memory_bytes=$((memory_megabytes * 1024 * 1024))
if [ -f "$CGROUP_ROOT/cgroup.controllers" ] && grep -qw memory "$CGROUP_ROOT/cgroup.subtree_control" 2>/dev/null; then
  memory_cgroup=$(mktemp -d "$CGROUP_ROOT/jail.XXXXXX") || fail "can't create a cgroup"
  echo "$memory_bytes" >"$memory_cgroup/memory.max" || fail "can't set memory.max"
  echo "$process_limit" >"$memory_cgroup/pids.max" || fail "can't set pids.max"
  if [ -f "$memory_cgroup/memory.swap.max" ]; then echo 0 >"$memory_cgroup/memory.swap.max"; fi
  procs_files=("$memory_cgroup/cgroup.procs")
  created_cgroups=("$memory_cgroup")
  cgroup_version=v2
elif [ -f "$CGROUP_ROOT/memory/memory.limit_in_bytes" ]; then
  memory_cgroup=$(mktemp -d "$CGROUP_ROOT/memory/jail.XXXXXX") || fail "can't create a memory cgroup"
  echo "$memory_bytes" >"$memory_cgroup/memory.limit_in_bytes" || fail "can't set memory.limit_in_bytes"
  if [ -f "$memory_cgroup/memory.memsw.limit_in_bytes" ]; then echo "$memory_bytes" >"$memory_cgroup/memory.memsw.limit_in_bytes"; fi
  procs_files=("$memory_cgroup/cgroup.procs")
  created_cgroups=("$memory_cgroup")
  if [ -d "$CGROUP_ROOT/pids" ]; then
    pids_cgroup=$(mktemp -d "$CGROUP_ROOT/pids/jail.XXXXXX") || fail "can't create a pids cgroup"
    echo "$process_limit" >"$pids_cgroup/pids.max" || fail "can't set pids.max"
    procs_files+=("$pids_cgroup/cgroup.procs")
    created_cgroups+=("$pids_cgroup")
  fi
  cgroup_version=v1
fi

export JAIL_JOB=$job_directory JAIL_SECONDS=$cpu_seconds JAIL_RLIMIT_AS_MB=$rlimit_as_megabytes \
  JAIL_NPROC=$nproc_limit JAIL_TMP_MB=$tmp_megabytes JAIL_EXTRA_ENV=$extra_environment

started_at=$(date +%s.%N)
(
  for procs_file in "${procs_files[@]}"; do echo "$BASHPID" >"$procs_file" || fail "can't join $procs_file"; done
  # --kill-child: if unshare is killed (by the timeout), the jail's pid 1 dies, and with it every process in the jail
  exec timeout --signal=KILL "$wall_seconds" \
    unshare --mount --pid --fork --kill-child --net --ipc --uts --propagation private \
    -- "$0" --inner "$@"
)
exit_code=$?
elapsed_seconds=$(awk -v start="$started_at" -v end="$(date +%s.%N)" 'BEGIN { printf "%.1f", end - start }')

oom_kills="n/a"
peak_megabytes="n/a"
if [ "$cgroup_version" = v2 ]; then
  oom_kills=$(awk '/^oom_kill /{print $2}' "$memory_cgroup/memory.events" 2>/dev/null)
  if [ -f "$memory_cgroup/memory.peak" ]; then peak_megabytes=$(($(cat "$memory_cgroup/memory.peak") / 1024 / 1024)); fi
elif [ "$cgroup_version" = v1 ]; then
  oom_kills=$(awk '/^oom_kill /{print $2}' "$memory_cgroup/memory.oom_control" 2>/dev/null)
  oom_kills=${oom_kills:-"n/a (failcnt $(cat "$memory_cgroup/memory.failcnt" 2>/dev/null))"}
  if [ -f "$memory_cgroup/memory.max_usage_in_bytes" ]; then peak_megabytes=$(($(cat "$memory_cgroup/memory.max_usage_in_bytes") / 1024 / 1024)); fi
fi
for cgroup_directory in "${created_cgroups[@]}"; do rmdir "$cgroup_directory" 2>/dev/null; done

echo "[jail] stats exit=$exit_code seconds=$elapsed_seconds cgroup=$cgroup_version oom_kill=$oom_kills peak_mb=$peak_megabytes" >&2
exit "$exit_code"
