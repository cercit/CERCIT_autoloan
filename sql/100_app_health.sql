-- =============================================================================
-- 100: app health (27 Dec 2026)
-- =============================================================================
-- Sameer found the site slow while approving. Nothing recorded how long pages
-- and database calls take for the people using it, so there was nothing to look
-- at afterwards. Now the browser times each page and each database call, and
-- the App health page shows them.
--
--   app_metrics             one row per timing: page or call, its name, how long,
--                           whether it worked, size of the answer. Kept 90 days.
--                           No case numbers, no customer data, no person.
--   fn_record_app_metrics   signed-in staff only; at most 50 rows a call and
--                           20,000 a day, names checked, times capped at 2 minutes
--   fn_app_health(p_days)   typical (median) and slow (95th percentile) times,
--                           against the period before; failures; a daily trend;
--                           record counts; database size; the scheduled jobs
--
-- Numbering: 099 is kept for the security fixes of 5 Dec.
-- Run order: after 098. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS app_metrics (
  id    BIGINT GENERATED ALWAYS AS IDENTITY,
  at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind  TEXT        NOT NULL,
  name  TEXT        NOT NULL,
  ms    INTEGER     NOT NULL,
  ok    BOOLEAN     NOT NULL DEFAULT true,
  kb    INTEGER,
  CONSTRAINT pk_app_metrics PRIMARY KEY (id),
  CONSTRAINT ck_app_metrics_kind CHECK (kind IN ('page', 'call'))
);
CREATE INDEX IF NOT EXISTS idx_app_metrics_at ON app_metrics (at);

ALTER TABLE app_metrics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_metrics FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION fn_record_app_metrics(p JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n INTEGER;
BEGIN
  IF fn_current_staff_id() IS NULL THEN
    RAISE EXCEPTION 'staff sign-in required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 50 THEN
    RAISE EXCEPTION 'send a list of at most 50 timings' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM app_metrics WHERE at >= now() - interval '1 day') >= 20000 THEN
    RETURN 0;
  END IF;

  INSERT INTO app_metrics (kind, name, ms, ok, kb)
  SELECT x->>'kind', x->>'name',
         least(greatest((x->>'ms')::numeric, 0), 120000)::int,
         coalesce((x->>'ok')::boolean, true),
         CASE WHEN jsonb_typeof(x->'kb') = 'number' THEN least(greatest((x->>'kb')::numeric, 0), 100000)::int END
  FROM jsonb_array_elements(p) x
  WHERE x->>'kind' IN ('page', 'call')
    AND x->>'name' ~ '^[A-Za-z0-9_/$.-]{1,80}$'
    AND jsonb_typeof(x->'ms') = 'number'
    AND jsonb_typeof(coalesce(x->'ok', 'true'::jsonb)) = 'boolean';
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- old rows go a little at a time, so no scheduled job is needed
  IF random() < 0.02 THEN
    DELETE FROM app_metrics WHERE at < now() - interval '90 days';
  END IF;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION fn_app_health(p_days INTEGER DEFAULT 7)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t0    TIMESTAMPTZ := clock_timestamp();
  v_days  INTEGER := least(greatest(coalesce(p_days, 7), 1), 45);
  v_from  TIMESTAMPTZ;
  v_prior TIMESTAMPTZ;
  v_jobs  JSONB := '[]'::jsonb;
  v_out   JSONB;
BEGIN
  PERFORM fn_require_any_permission(ARRAY['audit.view', 'model.view']);
  v_from  := now() - make_interval(days => v_days);
  v_prior := v_from - make_interval(days => v_days);

  -- the scheduled jobs, where pg_cron is on
  IF to_regclass('cron.job_run_details') IS NOT NULL THEN
    BEGIN
      EXECUTE $q$
        SELECT coalesce(jsonb_agg(jsonb_build_object('name', j.jobname, 'schedule', j.schedule, 'active', j.active,
                 'status', d.status, 'started_at', d.start_time,
                 'seconds', round(extract(epoch FROM d.end_time - d.start_time)::numeric, 1)) ORDER BY j.jobname), '[]'::jsonb)
        FROM cron.job j
        LEFT JOIN LATERAL (SELECT r.status, r.start_time, r.end_time FROM cron.job_run_details r
                           WHERE r.jobid = j.jobid ORDER BY r.start_time DESC LIMIT 1) d ON true $q$ INTO v_jobs;
    EXCEPTION WHEN insufficient_privilege THEN
      v_jobs := '[]'::jsonb;
    END;
  END IF;

  WITH m AS (
    SELECT a.*, a.at >= v_from AS cur FROM app_metrics a WHERE a.at >= v_prior
  ),
  timings AS (
    SELECT kind, name,
           count(*) FILTER (WHERE cur) AS n,
           count(*) FILTER (WHERE cur AND NOT ok) AS failed,
           percentile_cont(0.5)  WITHIN GROUP (ORDER BY ms) FILTER (WHERE cur) AS p50,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) FILTER (WHERE cur) AS p95,
           max(ms) FILTER (WHERE cur) AS worst,
           avg(kb) FILTER (WHERE cur) AS kb,
           count(*) FILTER (WHERE NOT cur) AS prior_n,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE NOT cur) AS prior_p50
    FROM m GROUP BY kind, name
  ),
  records(name, total, added) AS (
    SELECT 'Applications', count(*), count(*) FILTER (WHERE created_at >= v_from) FROM applications
    UNION ALL SELECT 'Customers', count(*), count(*) FILTER (WHERE created_at >= v_from) FROM customers
    UNION ALL SELECT 'Decisions', count(*), count(*) FILTER (WHERE created_at >= v_from) FROM credit_decisions
    UNION ALL SELECT 'Documents', count(*), count(*) FILTER (WHERE created_at >= v_from) FROM documents
    UNION ALL SELECT 'Loans', count(*), count(*) FILTER (WHERE created_at >= v_from) FROM loan_accounts
    UNION ALL SELECT 'Audit entries', count(*), count(*) FILTER (WHERE created_at >= v_from) FROM audit_events
  )
  SELECT jsonb_build_object(
    'days', v_days,
    'as_of', now(),
    'first_seen', (SELECT min(at) FROM app_metrics),
    'timings', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'kind', kind, 'name', name, 'count', n, 'failed', failed,
        'typical_ms', round(p50::numeric), 'slow_ms', round(p95::numeric), 'worst_ms', worst,
        'kb', round(kb::numeric),
        'prior_count', prior_n, 'prior_typical_ms', round(prior_p50::numeric)) ORDER BY p95 DESC, name), '[]'::jsonb)
      FROM timings WHERE n > 0),
    'trend', (SELECT coalesce(jsonb_agg(t ORDER BY t->>'day'), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('day', to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
                 'page_ms', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE kind = 'page'))::numeric),
                 'call_ms', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE kind = 'call'))::numeric),
                 'failed', count(*) FILTER (WHERE NOT ok),
                 'count', count(*)) AS t
        FROM m WHERE cur GROUP BY to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')) q),
    'records', (SELECT jsonb_agg(jsonb_build_object('name', name, 'total', total, 'added', added) ORDER BY total DESC) FROM records),
    'database_mb', round(pg_database_size(current_database()) / 1048576.0),
    'jobs', v_jobs
  ) INTO v_out;

  RETURN v_out || jsonb_build_object('server_ms', round(extract(epoch FROM clock_timestamp() - v_t0) * 1000));
END;
$$;

REVOKE ALL ON FUNCTION fn_record_app_metrics(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION fn_app_health(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION fn_record_app_metrics(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION fn_app_health(INTEGER) TO authenticated;

-- Check after running:
-- SELECT to_regclass('public.app_metrics') IS NOT NULL
--    AND to_regprocedure('fn_record_app_metrics(jsonb)') IS NOT NULL
--    AND to_regprocedure('fn_app_health(integer)') IS NOT NULL;   -- true
