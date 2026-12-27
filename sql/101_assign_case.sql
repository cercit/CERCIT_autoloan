-- =============================================================================
-- 101: a manager or the Head assigns a case to an officer (27 Dec 2026)
-- =============================================================================
-- Officers are held to their own and unassigned cases (B2, 099), but nothing
-- could make a case someone's: all 1,211 open cases were unassigned.
-- Sameer's choice: the manager or the Head assigns it, from the case page.
--
--   fn_assignable_officers   who the case can go to, with how many open cases
--                            each already has, fewest first
--   fn_assign_case           assigns it (or takes it back, with no officer), and
--                            writes CASE_ASSIGNED to the audit log
--
-- Only while a case is waiting for a decision. The officer must be active and
-- allowed to decide; a real customer's case only goes to someone who may see
-- real customers; practice logins only assign among themselves.
-- Run order: after 099. Safe to re-run.
-- =============================================================================

CREATE OR REPLACE FUNCTION fn_case_for_assigning(p_application_id TEXT)
RETURNS applications
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_app applications%ROWTYPE;
  sc    RECORD;
BEGIN
  PERFORM fn_require_permission('app.decide');
  SELECT * INTO sc FROM fn_staff_case_scope();
  IF NOT sc.sees_all THEN
    RAISE EXCEPTION 'Only a manager or the Credit Head can assign cases.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_app FROM applications WHERE application_id = p_application_id;
  IF v_app.id IS NULL OR (v_app.origin = 'CUSTOMER' AND NOT fn_is_trusted_operator() AND NOT fn_sees_real_customers()) THEN
    RAISE EXCEPTION 'application not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_app;
END;
$$;
REVOKE ALL ON FUNCTION fn_case_for_assigning(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION fn_can_take_case(p_officer UUID, p_origin TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM users u JOIN roles r ON r.code = u.role
    WHERE u.id = p_officer AND u.is_active AND u.auth_user_id IS NOT NULL
      AND u.role <> 'admin'
      AND 'app.decide' = ANY (fn_role_permissions(u.role))
      AND coalesce(r.is_practice, false) = fn_is_practice_user()
      AND (p_origin IS DISTINCT FROM 'CUSTOMER' OR 'pii.reveal' = ANY (fn_role_permissions(u.role))));
$$;
REVOKE ALL ON FUNCTION fn_can_take_case(UUID, TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION fn_assignable_officers(p_application_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_app applications%ROWTYPE;
BEGIN
  SELECT * INTO v_app FROM fn_case_for_assigning(p_application_id);
  RETURN jsonb_build_object(
    'assigned_to', v_app.assigned_officer_id,
    'can_assign', v_app.status IN ('SUBMITTED', 'DOCUMENTS_SUBMITTED', 'UNDER_ASSESSMENT', 'UNDER_REVIEW'),
    'officers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.full_name, 'role', o.role_name, 'open_cases', o.open_cases)
                                           ORDER BY o.open_cases, o.full_name, o.id), '[]'::jsonb)
                 FROM (SELECT u.id, u.full_name, r.name AS role_name,
                              (SELECT count(*) FROM applications a WHERE a.assigned_officer_id = u.id
                                 AND a.status IN ('SUBMITTED', 'DOCUMENTS_SUBMITTED', 'UNDER_ASSESSMENT', 'UNDER_REVIEW')) AS open_cases
                       FROM users u JOIN roles r ON r.code = u.role
                       WHERE fn_can_take_case(u.id, v_app.origin)) o));
END;
$$;

CREATE OR REPLACE FUNCTION fn_assign_case(p_application_id TEXT, p_officer UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff UUID := fn_require_permission('app.decide');
  v_app   applications%ROWTYPE;
  v_from  TEXT;
  v_to    TEXT;
BEGIN
  SELECT * INTO v_app FROM fn_case_for_assigning(p_application_id);
  SELECT * INTO v_app FROM applications WHERE id = v_app.id FOR UPDATE;
  IF v_app.status NOT IN ('SUBMITTED', 'DOCUMENTS_SUBMITTED', 'UNDER_ASSESSMENT', 'UNDER_REVIEW') THEN
    RAISE EXCEPTION 'Only a case waiting for a decision can be assigned.' USING ERRCODE = '22023';
  END IF;
  IF p_officer IS NOT NULL AND NOT fn_can_take_case(p_officer, v_app.origin) THEN
    RAISE EXCEPTION 'This person can''t take the case: the login must be active and allowed to decide it.' USING ERRCODE = '22023';
  END IF;
  SELECT full_name INTO v_from FROM users WHERE id = v_app.assigned_officer_id;
  SELECT full_name INTO v_to FROM users WHERE id = p_officer;

  IF v_app.assigned_officer_id IS DISTINCT FROM p_officer THEN
    UPDATE applications SET assigned_officer_id = p_officer WHERE id = v_app.id;
    INSERT INTO audit_events (event_type, actor_type, actor_id, application_id, event_detail)
    VALUES ('CASE_ASSIGNED', CASE WHEN v_staff IS NULL THEN 'SYSTEM' ELSE 'OFFICER' END, v_staff, v_app.id, jsonb_build_object(
      'application_id', p_application_id, 'from', v_from, 'to', v_to,
      'message', CASE WHEN p_officer IS NULL THEN 'Case taken back from ' || v_from ELSE 'Case assigned to ' || v_to END));
  END IF;
  RETURN jsonb_build_object('application_id', p_application_id, 'assigned_to', p_officer, 'officer_name', v_to);
END;
$$;

REVOKE ALL ON FUNCTION fn_assignable_officers(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION fn_assign_case(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION fn_assignable_officers(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION fn_assign_case(TEXT, UUID) TO authenticated;

-- Check after running:
-- SELECT to_regprocedure('fn_assign_case(text,uuid)') IS NOT NULL AND to_regprocedure('fn_assignable_officers(text)') IS NOT NULL;   -- true
