-- =============================================================================
-- 099: guards on who decides, on what, and at which terms (27 Dec 2026)
-- =============================================================================
-- From the security check of 5 Dec 2026. The screens already behaved; these are
-- the same rules inside the database, for calls that don't come from the screen.
--
--   1. Whose case. The lists show an officer their own and unassigned cases (B2),
--      but 15 functions that open, check or decide one case didn't ask. They do
--      now (fn_require_case_in_scope). Managers and the Head see every case, as
--      before: there are no teams set up yet.
--   2. Loan terms. An approval or a loan offer must have a rate between the
--      grid's lowest rate and its highest rate plus the highest employer loading
--      (or the engine's own rate for the case), 12 months up to the grid's
--      longest tenure, and no more than was asked for.
--   3. Status. Only a submitted or in-review case can be decided. Approved and
--      rejected ones change through the Head (097).
--   4. Sign-in. fn_record_failed_login can be called by anyone, so anyone could
--      lock a colleague out. It no longer locks: five wrong tries in a row write
--      a LOGIN_FAILURES entry to the audit log, at most one per person in each
--      lockout_minutes. It never stopped a real attack, which would go to the
--      sign-in service directly and not through this counter.
--   5. Leftover table rights of visitors and signed-in users that nothing uses.
--
-- How: live functions are patched in place, as 095, 097 and 098.
-- Run order: after 098 (100 may be in already). Safe to re-run.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Whose case
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_require_case_in_scope(p_application UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  sc      RECORD;
  v_owner UUID;
BEGIN
  -- Only a person whose right is "own cases" is held to it. Anyone else (customers,
  -- policy, audit) is judged by the calling function's own check.
  IF p_application IS NULL OR fn_is_trusted_operator() OR NOT fn_has_permission('app.view.own') THEN
    RETURN;
  END IF;
  SELECT * INTO sc FROM fn_staff_case_scope();
  IF sc.sees_all THEN
    RETURN;
  END IF;
  SELECT assigned_officer_id INTO v_owner FROM applications WHERE id = p_application;
  IF v_owner = sc.me OR (v_owner IS NULL AND sc.unassigned) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'This case is not assigned to you. Ask your manager to assign it or to decide it.' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION fn_require_case_in_scope(UUID) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  f RECORD;
  d TEXT;
  n TEXT;
  arg TEXT;
  done INTEGER := 0;
BEGIN
  FOR f IN
    SELECT p.oid, p.proname, p.proargnames[1] AS first_arg, p.proargtypes[0]::regtype::text AS first_type
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('fn_staff_customer_case', 'fn_staff_after_approval', 'fn_staff_bureau_detail',
                        'fn_staff_customer_action', 'fn_staff_customer_checks', 'fn_staff_customer_run_checks', 'fn_staff_disburse',
                        'fn_staff_document_checks', 'fn_staff_income_detail', 'fn_staff_issue_offer', 'fn_staff_rerun_document_checks',
                        'fn_record_model_scores', 'fn_decision_versions', 'fn_engine_decision')
  LOOP
    d := pg_get_functiondef(f.oid);
    done := done + 1;
    CONTINUE WHEN d LIKE '%099: whose case%';
    arg := CASE WHEN f.first_type = 'uuid' THEN f.first_arg
                ELSE format('(SELECT id FROM applications WHERE application_id = %s)', f.first_arg) END;
    n := regexp_replace(d, '(\n\s*BEGIN)(\s)',
      E'\\1\n  PERFORM fn_require_case_in_scope(' || arg || E');  -- 099: whose case\\2', '');
    IF n = d THEN RAISE EXCEPTION '099: BEGIN not found in %', f.proname; END IF;
    EXECUTE n;
  END LOOP;
  IF done <> 14 THEN RAISE EXCEPTION '099: expected 14 functions, found %', done; END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Loan terms
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_approval_limits()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'min_rate',   min(g.rate_pct),
    'max_rate',   max(g.rate_pct) + coalesce((SELECT max(c.rate_loading_pct) FROM employer_category_pricing c WHERE c.is_active), 0),
    'min_tenure', 12,
    'max_tenure', max(g.max_tenure_months))
  FROM rate_grid g
  WHERE g.vehicle_category = 'CAR' AND g.is_active AND g.rate_pct > 0;
$$;
REVOKE ALL ON FUNCTION fn_approval_limits() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION fn_approval_limits() TO authenticated;

CREATE OR REPLACE FUNCTION fn_check_loan_terms(p_application UUID, p_amount NUMERIC, p_rate NUMERIC, p_tenure INTEGER)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  l       JSONB := fn_approval_limits();
  v_asked NUMERIC;
  v_rec   NUMERIC;
BEGIN
  SELECT coalesce(a.loan_amount_requested, q.loan_amount_requested) INTO v_asked
  FROM applications a LEFT JOIN vehicle_quotations q ON q.application_id = a.id WHERE a.id = p_application LIMIT 1;
  SELECT r.recommended_rate INTO v_rec FROM recommendations r WHERE r.application_id = p_application ORDER BY r.created_at DESC LIMIT 1;

  IF coalesce(p_amount, 0) <= 0 OR p_amount > coalesce(v_asked, p_amount) THEN
    RAISE EXCEPTION 'The loan amount must be more than zero and not above the Rs % asked for.', round(coalesce(v_asked, 0)) USING ERRCODE = '22023';
  END IF;
  IF p_rate IS NULL OR p_rate <= 0
     OR (p_rate IS DISTINCT FROM v_rec AND (p_rate < (l->>'min_rate')::numeric OR p_rate > (l->>'max_rate')::numeric)) THEN
    RAISE EXCEPTION 'The rate must be between % and % percent, the limits of the rate grid.', l->>'min_rate', l->>'max_rate' USING ERRCODE = '22023';
  END IF;
  IF p_tenure IS NULL OR p_tenure < (l->>'min_tenure')::int OR p_tenure > (l->>'max_tenure')::int THEN
    RAISE EXCEPTION 'The tenure must be between % and % months.', l->>'min_tenure', l->>'max_tenure' USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION fn_check_loan_terms(UUID, NUMERIC, NUMERIC, INTEGER) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION trg_loan_terms()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'credit_decisions' THEN
    IF NEW.decided_by = 'OFFICER' AND upper(NEW.decision) = 'APPROVE' THEN
      PERFORM fn_check_loan_terms(NEW.application_id, NEW.sanctioned_amount, NEW.sanctioned_rate, NEW.sanctioned_tenure::int);
    END IF;
  ELSE
    PERFORM fn_check_loan_terms(NEW.application_id, NEW.sanctioned_amount, NEW.rate_pct, NEW.tenure_months::int);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION trg_loan_terms() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_credit_decisions_terms ON credit_decisions;
CREATE TRIGGER trg_credit_decisions_terms
  BEFORE INSERT OR UPDATE OF decision, decided_by, sanctioned_amount, sanctioned_rate, sanctioned_tenure ON credit_decisions
  FOR EACH ROW EXECUTE FUNCTION trg_loan_terms();
DROP TRIGGER IF EXISTS trg_loan_offers_terms ON loan_offers;
CREATE TRIGGER trg_loan_offers_terms
  BEFORE INSERT ON loan_offers
  FOR EACH ROW EXECUTE FUNCTION trg_loan_terms();

-- -----------------------------------------------------------------------------
-- 3. Status
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  d TEXT := pg_get_functiondef('fn_officer_decision(text,text,text,text[],numeric,numeric,integer,text)'::regprocedure);
  n TEXT;
BEGIN
  IF d LIKE '%099: only a case%' THEN RETURN; END IF;
  n := regexp_replace(d, '(app_uuid := app_row\.id;)',
    E'\\1\n\n  PERFORM fn_require_case_in_scope(app_uuid);  -- 099: whose case\n  -- 099: only a case that was sent in can be decided\n  IF app_row.status NOT IN (''SUBMITTED'', ''DOCUMENTS_SUBMITTED'', ''UNDER_ASSESSMENT'', ''UNDER_REVIEW'', ''APPROVED'', ''REJECTED'', ''DISBURSED'') THEN\n    RAISE EXCEPTION ''This case is %, so it cannot be decided. Only submitted cases can.'', lower(replace(app_row.status, ''_'', '' '')) USING ERRCODE = ''22023'';\n  END IF;', '');
  IF n = d THEN RAISE EXCEPTION '099: app_uuid line not found'; END IF;
  EXECUTE n;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Wrong passwords are noted, not locked
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_record_failed_login(p_email TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id    UUID;
  v_count INTEGER;
  v_mins  INTEGER := coalesce(fn_security_setting('lockout_minutes'), 30);
BEGIN
  UPDATE users u
  SET failed_login_count = u.failed_login_count + 1
  WHERE lower(u.email) = lower(trim(p_email))
    AND u.is_active
    AND NOT EXISTS (SELECT 1 FROM roles r WHERE r.code = u.role AND (r.is_public_demo OR r.is_practice))
  RETURNING u.id, u.failed_login_count INTO v_id, v_count;

  IF v_id IS NOT NULL AND v_count >= coalesce(fn_security_setting('lockout_threshold'), 5) THEN
    UPDATE users SET failed_login_count = 0 WHERE id = v_id;
    IF NOT EXISTS (SELECT 1 FROM audit_events e
                   WHERE e.event_type = 'LOGIN_FAILURES' AND e.actor_id = v_id AND e.created_at > now() - make_interval(mins => v_mins)) THEN
      INSERT INTO audit_events (event_type, actor_type, actor_id, event_detail)
      VALUES ('LOGIN_FAILURES', 'SYSTEM', v_id,
              jsonb_build_object('failed_attempts', v_count, 'message', 'Wrong passwords in a row on this account; it was not locked'));
    END IF;
  END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION fn_record_failed_login(TEXT) TO anon, authenticated;

UPDATE security_settings SET description = 'Wrong passwords in a row before it is noted in the audit log' WHERE setting_key = 'lockout_threshold';
UPDATE security_settings SET description = 'Minutes before the same account is noted again' WHERE setting_key = 'lockout_minutes';

-- -----------------------------------------------------------------------------
-- 5. Leftover table rights
-- -----------------------------------------------------------------------------
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;
REVOKE SELECT ON applications, customers, bureau_reports, credit_decisions, recommendations, vehicles, audit_events FROM anon;
DO $$
BEGIN
  IF current_setting('server_version_num')::int >= 170000 THEN
    EXECUTE 'REVOKE MAINTAIN ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE MAINTAIN ON TABLES FROM anon, authenticated';
  END IF;
END;
$$;

-- Check after running:
-- SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%099: whose case%') = 15
--    AND pg_get_functiondef('fn_officer_decision(text,text,text,text[],numeric,numeric,integer,text)'::regprocedure) LIKE '%099: only a case%'
--    AND NOT has_table_privilege('anon', 'public.applications', 'TRUNCATE');   -- true
-- SELECT fn_approval_limits();
