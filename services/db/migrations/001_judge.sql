-- 001_judge.sql: the judge's queue, its results, and the only functions the services may call.
--
-- The submissions table is the queue. Workers claim rows with FOR UPDATE SKIP LOCKED, and every
-- claim gets a new random lease_token that only the claiming worker knows: extend_lease and
-- complete_job do nothing without the current token, so a stale or compromised worker can't
-- overwrite a job someone else has reclaimed.
--
-- judge_owner owns every object here. judge_api and judge_worker have no table privileges at all and
-- can only EXECUTE their own SECURITY DEFINER functions. Login users join one of those two roles
-- (see infra/dev-logins.sql locally; Cloud SQL IAM users in production).
--
-- Run as a user that can create roles: the postgres user locally or in Cloud SQL.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'judge_owner') THEN
    CREATE ROLE judge_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'judge_api') THEN
    CREATE ROLE judge_api NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'judge_worker') THEN
    CREATE ROLE judge_worker NOLOGIN;
  END IF;
END $$;

-- lets this session create objects as judge_owner
GRANT judge_owner TO CURRENT_USER;

CREATE SCHEMA judge AUTHORIZATION judge_owner;

-- everything below is owned by judge_owner, so the SECURITY DEFINER functions run with its
-- privileges, never a superuser's
SET LOCAL ROLE judge_owner;

CREATE TYPE judge.language AS ENUM ('cpp', 'java');
CREATE TYPE judge.run_status AS ENUM ('queued', 'running', 'done', 'dead');
CREATE TYPE judge.verdict AS ENUM ('ok', 'compile_error', 'runtime_error', 'timeout', 'memory', 'output_limit');

-- One row per run, which is also the job: there is no separate queue table, outbox or relay.
-- Not partitioned: a partitioned table's primary key and unique constraints must include the
-- partition key, and one table is plenty at this volume.
CREATE TABLE judge.submissions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uid             text NOT NULL CHECK (char_length(uid) BETWEEN 1 AND 128),
  language        judge.language NOT NULL,
  source          text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 64000),
  source_sha256   bytea NOT NULL,
  graph           jsonb NOT NULL CHECK (jsonb_typeof(graph) = 'object' AND pg_column_size(graph) <= 4194304),
  vertex_count    int NOT NULL CHECK (vertex_count >= 0),
  edge_count      int NOT NULL CHECK (edge_count >= 0),
  status          judge.run_status NOT NULL DEFAULT 'queued',
  -- how many times a worker has claimed it; the third expired lease makes it dead
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- identifies one claim, not one worker; known only to the worker that claimed it
  lease_token     uuid,
  lease_until     timestamptz,
  -- for logs only, never for fencing
  worker_id       text,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  UNIQUE (uid, idempotency_key),
  -- a lease exists exactly while the job is running
  CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL))
);

-- a user's recent runs, for quotas and history
CREATE INDEX submissions_by_user ON judge.submissions (uid, created_at DESC);
-- claiming stays fast however big the table gets: only waiting jobs are indexed
CREATE INDEX submissions_queued ON judge.submissions (created_at) WHERE status = 'queued';
CREATE INDEX submissions_leased ON judge.submissions (lease_until) WHERE status = 'running';
-- for the retention delete
CREATE INDEX submissions_by_age ON judge.submissions (created_at);

CREATE TABLE judge.results (
  submission_id uuid PRIMARY KEY REFERENCES judge.submissions (id) ON DELETE CASCADE,
  verdict       judge.verdict NOT NULL,
  -- the program's raw output, events and console lines; the app parses it
  stdout        text NOT NULL CHECK (char_length(stdout) <= 1000000),
  -- compiler errors, stderr, or why the program was stopped
  message       text NOT NULL CHECK (char_length(message) <= 65536),
  exit_code     int,
  cpu_ms        int CHECK (cpu_ms >= 0),
  wall_ms       int CHECK (wall_ms >= 0),
  peak_kb       bigint CHECK (peak_kb >= 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- wakes idle workers; they also poll every few seconds in case a notification is missed
CREATE FUNCTION judge.notify_new_jobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('jobs', '');
  RETURN NULL;
END $$;

CREATE TRIGGER submissions_notify_workers
  AFTER INSERT ON judge.submissions
  FOR EACH STATEMENT EXECUTE FUNCTION judge.notify_new_jobs();

-- ---------------------------------------------------------------------------- judge-api

-- Queues a run. The quota is checked under a per-user advisory lock, so two requests at the same
-- moment can't both slip under it. A repeated idempotency key returns the first run instead.
-- outcome: created | existing | busy | minute_quota | day_quota | queue_full
CREATE FUNCTION judge.create_submission(
  p_uid text, p_language judge.language, p_source text, p_graph jsonb, p_idempotency_key text)
RETURNS TABLE (outcome text, submission_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = judge, pg_temp AS $$
DECLARE
  existing_id uuid;
  created_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(4210, hashtext(p_uid));

  SELECT s.id INTO existing_id
  FROM submissions AS s
  WHERE s.uid = p_uid AND s.idempotency_key = p_idempotency_key;
  IF existing_id IS NOT NULL THEN
    RETURN QUERY SELECT 'existing'::text, existing_id;
    RETURN;
  END IF;

  -- one run at a time per user, so nobody can fill the queue
  IF EXISTS (SELECT FROM submissions AS s WHERE s.uid = p_uid AND s.status IN ('queued', 'running')) THEN
    RETURN QUERY SELECT 'busy'::text, NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM submissions AS s
      WHERE s.uid = p_uid AND s.created_at > now() - interval '1 minute') >= 10 THEN
    RETURN QUERY SELECT 'minute_quota'::text, NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM submissions AS s
      WHERE s.uid = p_uid AND s.created_at > now() - interval '1 day') >= 150 THEN
    RETURN QUERY SELECT 'day_quota'::text, NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM submissions AS s WHERE s.status = 'queued') >= 200 THEN
    RETURN QUERY SELECT 'queue_full'::text, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO submissions (uid, language, source, source_sha256, graph, vertex_count, edge_count, idempotency_key)
  VALUES (p_uid, p_language, p_source, sha256(convert_to(p_source, 'UTF8')), p_graph,
          jsonb_array_length(p_graph -> 'nodes'), jsonb_array_length(p_graph -> 'edges'), p_idempotency_key)
  RETURNING id INTO created_id;
  RETURN QUERY SELECT 'created'::text, created_id;
END $$;

-- A run and its result, only for the user who created it.
CREATE FUNCTION judge.get_submission(p_uid text, p_id uuid)
RETURNS TABLE (
  id uuid, language judge.language, status judge.run_status,
  created_at timestamptz, started_at timestamptz, finished_at timestamptz,
  verdict judge.verdict, stdout text, message text, exit_code int, cpu_ms int, wall_ms int, peak_kb bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = judge, pg_temp AS $$
  SELECT s.id, s.language, s.status, s.created_at, s.started_at, s.finished_at,
         r.verdict, r.stdout, r.message, r.exit_code, r.cpu_ms, r.wall_ms, r.peak_kb
  FROM submissions AS s
  LEFT JOIN results AS r ON r.submission_id = s.id
  WHERE s.id = p_id AND s.uid = p_uid
$$;

-- ---------------------------------------------------------------------------- judge-worker

-- Claims the oldest waiting job, or one whose lease ran out, with a fresh lease_token.
-- Returns no row when there is nothing to do.
CREATE FUNCTION judge.claim_job(p_worker_id text)
RETURNS TABLE (id uuid, language judge.language, source text, graph jsonb, lease_token uuid, attempts int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = judge, pg_temp AS $$
#variable_conflict use_column
DECLARE
  dead_id uuid;
  claimed submissions%ROWTYPE;
BEGIN
  -- a job whose third lease ran out is given up on
  FOR dead_id IN
    UPDATE submissions AS s
    SET status = 'dead', lease_token = NULL, lease_until = NULL, finished_at = now()
    WHERE s.id IN (
      SELECT expired.id FROM submissions AS expired
      WHERE expired.status = 'running' AND expired.lease_until < now() AND expired.attempts >= 3
      FOR UPDATE SKIP LOCKED)
    RETURNING s.id
  LOOP
    PERFORM pg_notify('run_updates', dead_id::text);
  END LOOP;

  UPDATE submissions AS s
  SET status = 'running', worker_id = p_worker_id, lease_token = gen_random_uuid(),
      lease_until = now() + interval '30 seconds', attempts = s.attempts + 1, started_at = now()
  WHERE s.id = (
    SELECT candidate.id FROM submissions AS candidate
    WHERE candidate.status = 'queued'
       OR (candidate.status = 'running' AND candidate.lease_until < now() AND candidate.attempts < 3)
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED)
  RETURNING s.* INTO claimed;

  IF claimed.id IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_notify('run_updates', claimed.id::text);
  RETURN QUERY SELECT claimed.id, claimed.language, claimed.source, claimed.graph, claimed.lease_token, claimed.attempts;
END $$;

-- Keeps a claim alive while the job runs. false: the lease is gone, so the worker must stop.
CREATE FUNCTION judge.extend_lease(p_id uuid, p_lease_token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = judge, pg_temp AS $$
BEGIN
  UPDATE submissions AS s
  SET lease_until = now() + interval '30 seconds'
  WHERE s.id = p_id AND s.status = 'running' AND s.lease_token = p_lease_token;
  RETURN FOUND;
END $$;

-- Stores the result, only for the current claim. false: the token is stale or forged, nothing changed.
-- An expired lease alone doesn't reject the result: until another worker reclaims the job, the
-- token is still current.
CREATE FUNCTION judge.complete_job(
  p_id uuid, p_lease_token uuid, p_verdict judge.verdict, p_stdout text, p_message text,
  p_exit_code int, p_cpu_ms int, p_wall_ms int, p_peak_kb bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = judge, pg_temp AS $$
BEGIN
  UPDATE submissions AS s
  SET status = 'done', lease_token = NULL, lease_until = NULL, finished_at = now()
  WHERE s.id = p_id AND s.status = 'running' AND s.lease_token = p_lease_token;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO results (submission_id, verdict, stdout, message, exit_code, cpu_ms, wall_ms, peak_kb)
  VALUES (p_id, p_verdict, left(coalesce(p_stdout, ''), 1000000), left(coalesce(p_message, ''), 65536),
          p_exit_code, p_cpu_ms, p_wall_ms, p_peak_kb);
  PERFORM pg_notify('run_updates', p_id::text);
  RETURN true;
END $$;

-- 90-day retention; results go with their submissions. The worker calls it once an hour.
CREATE FUNCTION judge.delete_expired_submissions() RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = judge, pg_temp AS $$
  WITH deleted AS (
    DELETE FROM submissions AS s WHERE s.created_at < now() - interval '90 days' RETURNING 1)
  SELECT count(*) FROM deleted
$$;

-- ---------------------------------------------------------------------------- analytics

-- CPU time against graph size per language, for the complexity charts (successful runs only)
CREATE VIEW judge.run_stats AS
SELECT s.language,
       s.vertex_count + s.edge_count AS graph_size,
       count(*) AS runs,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY r.cpu_ms) AS median_cpu_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY r.cpu_ms) AS p95_cpu_ms,
       max(r.peak_kb) AS max_peak_kb
FROM judge.submissions AS s
JOIN judge.results AS r ON r.submission_id = s.id
WHERE r.verdict = 'ok'
GROUP BY s.language, s.vertex_count + s.edge_count;

-- ---------------------------------------------------------------------------- privileges

REVOKE ALL ON SCHEMA judge FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA judge FROM PUBLIC;
-- functions added by later migrations start private too
ALTER DEFAULT PRIVILEGES FOR ROLE judge_owner IN SCHEMA judge REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

GRANT USAGE ON SCHEMA judge TO judge_api, judge_worker;
GRANT EXECUTE ON FUNCTION
  judge.create_submission(text, judge.language, text, jsonb, text),
  judge.get_submission(text, uuid)
TO judge_api;
GRANT EXECUTE ON FUNCTION
  judge.claim_job(text),
  judge.extend_lease(uuid, uuid),
  judge.complete_job(uuid, uuid, judge.verdict, text, text, int, int, int, bigint),
  judge.delete_expired_submissions()
TO judge_worker;

COMMIT;
