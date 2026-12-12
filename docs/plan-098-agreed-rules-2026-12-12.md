# Plan: 098, the five rules the August template agreed (12 Dec 2026)

**Numbering:** the handover called this 097, but 097 is now "only the Credit Head changes a decided case" (24 Nov). This build is **098**.

## What I found

- The engine that decides a case today is `fn_run_policy_engine` inside the database. It checks every switched-on row of `policy_rules`, one by one. The AWS engine runs only in the background (the `server_engine` switch is off), so it does not change any decisions.
- A rule has a "parameter" (the fact it reads), a limit, and what happens if it fails (REJECT or MAYBE). The engine has a fixed list of facts it knows how to read, so a new kind of fact needs a small change to the engine as well as a new row.
- The approval flow (074: the Head proposes, someone else approves, the change goes live on its date) can switch an **existing** rule on or off, or change its limit or result. It cannot add a rule that doesn't exist yet. So any new rule has to come in through a migration first.
- When a fact is missing, the engine marks the rule SKIPPED and counts it as a pass. 053 sends a case to a person if it has no bureau score, and 088 does the same if the bank analysis or income check is missing. A missing fact for one of the new rules needs the same protection.
- `bureau_reports.dpd_30_count_24m` (which the engine reads) already holds the 30-day count. Net salary is `income_assessments.eligible_net_salary`. Gross salary is on the salary slips (`salary_slips.gross`) and on Form 16 (`form16_monthly_equiv`).

## The rules

| Rule id | Name | Check | Fails to |
|---|---|---|---|
| LOAN-AMT-MIN | Minimum loan amount | loan asked for ≥ ₹1,00,000 | REJECT |
| LOAN-AMT-MAX | Maximum loan amount | loan asked for ≤ ₹18,00,000 | REJECT |
| INC-NET-MIN | Minimum net salary | eligible net salary ≥ ₹25,000 a month | REJECT |
| INC-DBR | Maximum DBR | (existing EMIs + this loan's EMI) ÷ gross monthly salary ≤ 45% | MAYBE |
| BUR-DPD30-24M | 30-day late payments, 24 months | count ≤ 2 | REJECT |

Gross monthly salary = the average gross on the case's salary slips; if there are no slips, Form 16 gross ÷ 12.

## Missing facts

If a new rule can't be checked, the case goes to a person (MAYBE) with one line naming what is missing, for example "Data missing: gross salary (for DBR)". Missing data never leads to an automatic reject. If 053 or 088 already refers the case for the whole report (no bureau score, no income check), that line isn't repeated.

## Steps (one commit each)

1. This plan.
2. Tests first: a "098" section in `tests/sql/run.mjs`. For each rule it checks a pass, a fail (giving the right result) and missing data (sent to a person), plus that the rules exist and can be changed through the approval flow like any other rule.
3. `sql/098_agreed_loan_rules.sql`: new reason codes, the five rows in `policy_rules`, and a small patch to the live engine (checked text changes, like 088 and 090). Written until the tests pass, and every older test must still pass.
4. Sameer runs it on Supabase (on his clipboard). I then check it live, read-only: the five rules exist, the engine is patched, and a test case gets the result we expect.
5. Push, and check that the GitHub Verify job is green.
6. Migration run log, `TASKS.md`, work notes, and a new handover `docs/handover-2026-12-12.md`.

## Not in this build

- The AWS engine's rules document (version 2026.08 on AWS) won't include these five rules until a new version is written there. It only runs in the background, so no decisions change. Listed as a follow-up.
- Minimum tenure (12 months) and variable income (20%) from the same template are not part of this list.
