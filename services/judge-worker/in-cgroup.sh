#!/bin/sh
# Usage: in-cgroup.sh CGROUP_DIRECTORY command [arguments...]
# Joins the cgroup, then becomes the command, so the command and everything it starts are limited
# and counted from their first instruction. Errors go to fd 3, nsjail's log, as [F] lines, which
# the worker treats as "the jail couldn't start".
cgroup_directory=$1
shift
if ! echo $$ >"$cgroup_directory/cgroup.procs"; then
  echo "[F] in-cgroup.sh: couldn't join $cgroup_directory" >&3
  exit 125
fi
exec "$@"
