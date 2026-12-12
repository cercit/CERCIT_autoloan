-- =============================================================================
-- 098: the five rules the Aug template agreed, now checked by the engine (12 Dec 2026)
-- =============================================================================
-- The August scheme design (docs/scheme_design_template.xlsx) agreed these,
-- but no rule checked them (Documentation/04-scheme-design.md, "Not an engine
-- rule yet"):
--
--   LOAN-AMT-MIN   loan asked for at least Rs 1,00,000                 REJECT
--   LOAN-AMT-MAX   loan asked for at most Rs 18,00,000                 REJECT
--   INC-NET-MIN    eligible net salary at least Rs 25,000 a month      REJECT
--   INC-DBR        (existing EMIs + this loan's EMI) / gross monthly
--                  salary at most 45%                                  MAYBE
--   BUR-DPD30-24M  30-day late payments in 24 months: at most 2        REJECT
--
-- Gross monthly salary = the average gross on the case's salary slips; with no
-- slips, Form 16 gross / 12 (income_assessments.form16_monthly_equiv).
--
-- Sameer's decisions (12 Dec): they go live under 2026.08, as agreed in the
-- template (any later change goes through the Head-proposes / Admin-approves
-- flow of 074, like every other rule); DBR counts this loan's EMI too.
--
-- Missing facts: a rule here that can't be checked is SKIPPED (as before) and
-- the case goes to a person (MAYBE) with one line naming what is missing, e.g.
-- "Data missing: gross salary (for DBR)". Never an automatic reject. Not
-- repeated when 053 (no bureau score) or 088 (no income check) already refers
-- the case for the whole report.
--
-- How: five rows in policy_rules with their reason codes; the live engine is
-- patched in place (checked text changes, as 088 and 090).
-- Numbering: planned as 097 in the 3 Nov handover; 097 went to the decision change.
-- Run order: after 096. Does not need 097 (a different function). Safe to re-run.
-- =============================================================================

INSERT INTO reason_codes (code, category, severity, customer_message, internal_message, display_order) VALUES
  ('LOAN_AMT_LOW',   'LOAN',   'REJECT', 'The loan amount is below the minimum we offer',            'Loan asked for below Rs 1,00,000',                         60),
  ('LOAN_AMT_HIGH',  'LOAN',   'REJECT', 'The loan amount is above the maximum we offer',            'Loan asked for above Rs 18,00,000',                        61),
  ('NET_SALARY_LOW', 'INCOME', 'REJECT', 'Monthly income is below the minimum required',             'Eligible net salary below Rs 25,000 a month',              62),
  ('DBR_EXCEEDED',   'INCOME', 'MAYBE',  'Total monthly repayments are high compared with income',   'All EMIs incl. this loan above 45% of gross monthly salary', 63),
  ('DPD_30_REPEAT',  'BUREAU', 'REJECT', 'Repeated payment delays found on credit report',           'More than two 30-day late payments in 24 months',          64)
ON CONFLICT (code) DO NOTHING;

INSERT INTO policy_rules (rule_id, rule_name, category, parameter, operator, threshold_value, threshold_unit, severity_on_fail, reason_code, policy_version, display_order, description) VALUES
  ('LOAN-AMT-MIN',  'Minimum loan amount',          'LOAN',   'loan_amount',        'GTE', '100000',  'INR',     'REJECT', 'LOAN_AMT_LOW',   '2026.08', 5,  'Loan asked for must be at least Rs 1,00,000'),
  ('LOAN-AMT-MAX',  'Maximum loan amount',          'LOAN',   'loan_amount',        'LTE', '1800000', 'INR',     'REJECT', 'LOAN_AMT_HIGH',  '2026.08', 6,  'Loan asked for must not exceed Rs 18,00,000'),
  ('BUR-DPD30-24M', '30-day late payments, 24m',    'BUREAU', 'dpd_30_count_24m',   'LTE', '2',       'COUNT',   'REJECT', 'DPD_30_REPEAT',  '2026.08', 17, 'At most two 30-day late payments in the last 24 months'),
  ('INC-NET-MIN',   'Minimum net salary',           'INCOME', 'net_salary_monthly', 'GTE', '25000',   'INR',     'REJECT', 'NET_SALARY_LOW', '2026.08', 19, 'Eligible net salary must be at least Rs 25,000 a month'),
  ('INC-DBR',       'DBR maximum',                  'INCOME', 'dbr_pct',            'LTE', '45',      'PERCENT', 'MAYBE',  'DBR_EXCEEDED',   '2026.08', 22, 'Existing EMIs plus this loan''s EMI must not exceed 45% of gross monthly salary')
ON CONFLICT (rule_id) DO NOTHING;

DO $$
DECLARE
  d TEXT := pg_get_functiondef('fn_run_policy_engine(uuid)'::regprocedure);
  n TEXT;
BEGIN
  IF d LIKE '%098: agreed rules%' THEN
    RAISE NOTICE '098 already applied';
    RETURN;
  END IF;

  -- 1. two working values and the list of missing facts
  n := replace(d, 'rate_row rate_grid%ROWTYPE;', $q$rate_row rate_grid%ROWTYPE;
  gross_monthly_098 DECIMAL;  -- 098: agreed rules
  dbr_098 DECIMAL;
  missing_098 TEXT[] := '{}';$q$);
  IF n = d THEN RAISE EXCEPTION '098: declarations not found'; END IF; d := n;

  -- 2. gross monthly salary and DBR (all EMIs, this loan's included, over gross)
  n := replace(d, '-- Delete any previous results for this application', $q$-- 098: gross monthly salary (average of the slips, else Form 16 / 12) and DBR
  SELECT avg(s.gross) INTO gross_monthly_098 FROM salary_slips s WHERE s.application_id = p_application_id;
  gross_monthly_098 := coalesce(gross_monthly_098, income.form16_monthly_equiv);
  IF gross_monthly_098 > 0 THEN
    dbr_098 := round((total_obligations + proposed_emi) / gross_monthly_098 * 100, 2);
  END IF;

  -- Delete any previous results for this application$q$);
  IF n = d THEN RAISE EXCEPTION '098: results reset not found'; END IF; d := n;

  -- 3. the facts the new rules read
  n := regexp_replace(d, '(\n\s*ELSE\s*\n\s*actual_val := NULL;)', $q$
      WHEN 'loan_amount' THEN actual_val := app.loan_amount_requested;  -- 098
      WHEN 'net_salary_monthly' THEN actual_val := income.eligible_net_salary;
      WHEN 'dbr_pct' THEN actual_val := dbr_098;
      WHEN 'dpd_30_count_24m' THEN actual_val := bureau.dpd_30_count_24m;\1$q$);
  IF n = d THEN RAISE EXCEPTION '098: parameter list not found'; END IF; d := n;

  -- 4. a new rule that can't be checked: note what is missing (unless 053/088 already refer)
  n := replace(d, $q$result_label := 'SKIPPED';$q$,
    $q$result_label := 'SKIPPED';
      -- 098: a missing fact for these rules sends the case to a person
      IF (rule.parameter = 'loan_amount')
         OR (rule.parameter IN ('net_salary_monthly', 'dbr_pct') AND income.application_id IS NOT NULL)
         OR (rule.parameter = 'dpd_30_count_24m' AND bureau.score IS NOT NULL) THEN
        IF NOT (CASE rule.parameter WHEN 'loan_amount' THEN 'loan amount' WHEN 'net_salary_monthly' THEN 'net salary'
                  WHEN 'dbr_pct' THEN 'gross salary (for DBR)' ELSE '30-day late payment count' END) = ANY (missing_098) THEN
          missing_098 := missing_098 || (CASE rule.parameter WHEN 'loan_amount' THEN 'loan amount' WHEN 'net_salary_monthly' THEN 'net salary'
                  WHEN 'dbr_pct' THEN 'gross salary (for DBR)' ELSE '30-day late payment count' END);
        END IF;
      END IF;$q$);
  IF n = d THEN RAISE EXCEPTION '098: skipped rule not found'; END IF; d := n;

  -- 5. one line naming what is missing; the case goes to a person
  n := replace(d, '-- Update application status', $q$-- 098: facts the agreed rules need are missing: the case goes to a person.
  IF cardinality(missing_098) > 0 THEN
    flagged_count := flagged_count + 1;
    has_maybe := true;
    results := results || jsonb_build_array(jsonb_build_object(
      'rule_id', 'MISSING_DATA', 'rule_name', 'Data missing: ' || array_to_string(missing_098, ', '),
      'result', 'FAIL', 'actual', NULL, 'threshold', NULL, 'severity', 'MAYBE', 'reason_code', 'MISSING_DATA'));
  END IF;

  -- Update application status$q$);
  IF n = d THEN RAISE EXCEPTION '098: status update not found'; END IF; d := n;

  EXECUTE d;
END;
$$;

-- Check after running:
-- SELECT count(*) FROM policy_rules WHERE rule_id IN ('LOAN-AMT-MIN','LOAN-AMT-MAX','INC-NET-MIN','INC-DBR','BUR-DPD30-24M') AND is_active;  -- 5
-- SELECT pg_get_functiondef('fn_run_policy_engine(uuid)'::regprocedure) LIKE '%098: agreed rules%';                                       -- true
