#!/bin/sh
# Prepares cgroup v2 for per-job limits, then starts the worker.
#
# cgroup v2 only lets a cgroup hand its controllers to child cgroups while it has no processes of
# its own, so every process here first moves into /worker. Each jail then gets its own cgroup
# under /jobs, created by the worker (src/jail.ts).
set -eu
cgroup_root=/sys/fs/cgroup

if [ ! -f "$cgroup_root/cgroup.controllers" ]; then
  echo "judge-worker: needs cgroup v2 at $cgroup_root: run it privileged on a cgroup v2 host" >&2
  exit 1
fi

mkdir -p "$cgroup_root/worker" "$cgroup_root/jobs"
for process_id in $(cat "$cgroup_root/cgroup.procs"); do
  echo "$process_id" >"$cgroup_root/worker/cgroup.procs" 2>/dev/null || true
done
echo "+cpu +memory +pids" >"$cgroup_root/cgroup.subtree_control"
echo "+cpu +memory +pids" >"$cgroup_root/jobs/cgroup.subtree_control"

exec node /opt/judge/worker.cjs
