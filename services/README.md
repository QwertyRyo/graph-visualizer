# The judge: C++ and Java runs

Python runs in the browser. C++ and Java go to this server judge: the app sends the code to
`judge-api`, which queues it in Postgres. `judge-worker` claims the job, compiles and runs it in
nsjail, and stores the result. `judge-api` then streams the result back to the app.

```
App ──POST /runs──▶ judge-api ──create_submission()──▶ Postgres ◀──claim_job()── judge-worker
 ▲                      │                                  │                       │ nsjail: compile
 └──── SSE ─────────────┘◀────── NOTIFY run_updates ───────┘◀──complete_job()──────┘ nsjail: run
```

| Path | What it is |
|---|---|
| `db/migrations/001_judge.sql` | The queue (`submissions`), `results`, the roles, and the only functions the services may call |
| `judge-api/` | HTTP and SSE front end (Cloud Run in production) |
| `judge-worker/` | Claims jobs, jails each compile and each run with nsjail, and sets the verdict |
| `judge-worker/src/seccomp.ts` | The seccomp policies: an allow list for C++ runs, a deny list for compilers and the JVM |
| `judge-worker/lib/harness.cpp`, `lib/judge/Harness.java` | The judge's own `main`: reads the graph and calls the user's `traverse(graph, start)` |
| `judge-worker/lib/` | What user code builds against: `graph.h`, and the Java package `judge` |
| `build.mjs` | Bundles each service, together with the shared code in `src/domain/sandbox/`, into one file |
| `../infra/docker-compose.yml` | The whole judge on one machine |
| `../tests/judge/` | Tests against that judge |

The design and the reasons behind it are in the plan's Part 2.

## Run it and test it

You need:
- **Docker with Compose v2.** On Linux, the host must use cgroup v2: any distribution from 2021 on (Ubuntu 21.10+, Debian 11+, Fedora 31+), ideally kernel 5.14 or later. Docker Desktop on macOS or Windows also works.
- **Node 24 and npm**, for the tests.

From the repository root:

```sh
npm ci
npm run judge:up      # builds and starts Postgres, judge-api and judge-worker
npm run test:judge    # database, API and escape tests against it
npm run judge:down    # stops everything and deletes the database
```

The first `judge:up` takes several minutes, because nsjail is compiled from source. The judge
listens on `http://localhost:8090` and Postgres on `localhost:55432` (user and password `postgres`),
both reachable from this machine only.

To send a run by hand (`Dev alice` stands in for a Firebase sign-in, locally only):

```sh
curl -s localhost:8090/runs -H "Authorization: Dev alice" -H "Content-Type: application/json" -d '{
  "language": "cpp", "idempotencyKey": "my-first-run-1",
  "source": "#include <cstdio>\nint main() { std::puts(\"hello\"); }",
  "graph": {"version": 1, "directed": false, "weighted": false, "nodes": [], "edges": []}}'
# → {"id":"…"}
curl -s localhost:8090/runs/<id> -H "Authorization: Dev alice"
```

## When something fails

Start with the worker's log: `docker compose -f infra/docker-compose.yml logs judge-worker`.
It prints one JSON line per job, with ids, verdicts and timings, never code or output.

| Symptom | Likely cause |
|---|---|
| The worker exits with "needs cgroup v2" | The host uses cgroup v1. Use a newer distribution or Docker Desktop. |
| `job_failed` with `the compile jail couldn't start`, followed by `[E]`/`[F]` lines | nsjail itself failed, for example a mount or the seccomp policy. The lines say which. The job is retried twice, then marked `dead`. |
| Every test fails with "the job died after three attempts" | Same as above: every jail is failing to start. |
| `ECONNREFUSED` in the tests | The judge isn't up yet. Wait for `docker compose -f infra/docker-compose.yml ps` to show it running. |

## What runs where

| Tests | Needs |
|---|---|
| `tests/unit/judge-worker.spec.ts`: nsjail's command line and the verdict rules | Nothing: runs with `npm run test:unit` on any machine |
| `tests/judge/queue.spec.ts`: claims, fencing, retries, quotas, privileges | Postgres from docker-compose (it uses its own scratch database) |
| `tests/judge/api.spec.ts`: sign-in, ownership, validation, CORS, the event stream | The whole judge |
| `tests/judge/escape.spec.ts`: the network, file system, user, seccomp and every limit | The whole judge |

The production VM's own checks (no external IP, egress firewall, minimal service account) can only
be run after deployment.
