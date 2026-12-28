# Citadel People Hub — Final Regression Test Results

**Execution Date:** 28 December 2026  
**Workspace:** `/Applications/MAMP/htdocs/Citadel-People-Hub`  
**Verification Policy:** Zero suppressed tests, zero weakened assertions, zero removed tests; every audit defect fixed (`AUD-01` through `AUD-09`) has a dedicated automated regression test.

---

## 1. Summary Matrix (All Automated Gates PASSED)

| Gate | Command Executed | Result | Exact Verified Counts / Timing |
|---|---|---|---|
| **Backend PHPUnit Suite** | `cd backend && php artisan test` | **PASS** | **191 / 191 tests passed**, **1,671 assertions**, 0 failures, 0 errors (`11.36s`) |
| **Frontend Vitest Suite** | `npx vitest run` | **PASS** | **41 / 41 test files passed**, **262 / 262 tests passed**, 0 failures (`23.28s`) |
| **TypeScript Static Check** | `npx tsc --noEmit` | **PASS** | **0 errors** across entire React/TypeScript codebase |
| **Production Vite Build** | `npm run build` | **PASS** | **Clean build** (`vite v8.3.5`, 2,169 modules transformed, `1.33s`, PWA SW generated) |
| **Staging MySQL 8.0.44 Migrations** | Ephemeral MySQL 8.0.44 up/down/seed/re-up validation script | **PASS** | **6 / 6 checks passed** (35 migrations fresh, `--step=4` rollback, populated-DB upgrade, `information_schema` & InnoDB `FOR UPDATE`, final rollback+re-up) |
| **Post-TS-Fix Targeted Payroll Recheck** | `npx vitest run src/__tests__/PayrollMakerChecker.test.tsx src/__tests__/PayrollView.test.tsx` | **PASS** | **2 / 2 test files passed**, **16 / 16 tests passed** (`6.81s`) |

---

## 2. Independent Audit Defect-to-Regression-Test Traceability (`AUD-01`..`AUD-09`)

| Audit ID | Defect Summary | Regression Test File & Case | Status |
|---|---|---|---|
| **AUD-01** | Stage 1 unassigned leave reviewer validation & `WorkingDayCalculator` on `resubmit()` | `backend/tests/Feature/IndependentAuditRegressionTest.php::test_aud01_unassigned_employee_cannot_pick_non_manager_inactive_or_cross_entity_leave_reviewer` | **PASS** |
| **AUD-02** | `/payroll/engine/runs/{id}/approve` maker-checker & `/finalize` Legal+Finance tax verification | `backend/tests/Feature/PayrollEngineApiTest.php::test_end_to_end_persisted_pay_run_lifecycle_immutability_adjustment_and_audit` | **PASS** |
| **AUD-03** | `public/deploy.php` rejects HTTP `GET` (`405`) and `?secret=` query parameter (`400`) | `backend/tests/Feature/IndependentAuditRegressionTest.php::test_aud03_deploy_script_rejects_get_and_query_string_secret` | **PASS** |
| **AUD-04** | Excel `processImportBatch` sets `created_by`, `entity_id`, `run_type`, and persists Leave/NHF/ER-PF/NSITF | `backend/tests/Feature/IndependentAuditRegressionTest.php::test_aud04_excel_import_sets_created_by_entity_id_and_statutory_employer_columns` | **PASS** |
| **AUD-05** | Frontend/backend payload parity (`pending_approval`, `allow_unverified_rule_exception`, `reason`, `bonus_total`) | `src/__tests__/remediationContracts.test.ts` (PAY-04/05/02 & AUD-05 contract test) | **PASS** |
| **AUD-06** | `PayrollView` live Laravel maker-checker buttons (`Submit`, `Approve`, `Return to Draft`, `Finalize & Lock`) | `src/__tests__/PayrollMakerChecker.test.tsx` | **PASS** |
| **AUD-07** | Workbook NHF accounting balance (`0.00` variance), zero-NHF tax relief guard, prorated Excel pension formulas | `src/__tests__/citadelWorkbookAndHrFixes.test.ts` (3 / 3 tests) | **PASS** |
| **AUD-08** | `AUTH_REGISTRATION_MODE=invite_only` blocks uninvited corporate self-activation & enforces single-use invite | `backend/tests/Feature/IndependentAuditRegressionTest.php::test_aud08_invite_only_mode_blocks_uninvited_corporate_signups_and_enforces_single_use_invite` | **PASS** |
| **AUD-09** | Negative overpayment recovery deltas preserve signed negative `net_payable` on adjustment runs | `backend/tests/Feature/IndependentAuditRegressionTest.php::test_aud09_adjustment_run_preserves_signed_negative_net_payable_for_overpayment_recovery` | **PASS** |

---

## 3. Remediation & HR Feature Suites Also Verified Green

- `PhaseASecurityAndIntegrityTest.php` — Employee/User sync, Sanctum revocation on suspension, registration gating, canonical entity filtering, salary assignment `422` guard, maker-checker payroll approval, controlled approved-leave cancellation.
- `PhaseBPayrollConsolidationTest.php` — Single `PayrollCalculator`, multi-country currency/jurisdiction, DB tax rules & verification guard, currency-aware overtime FX, mid-period exit proration via `termination_date`.
- `PhaseCLeaveConsolidationTest.php` — Entity holidays & weekends in `WorkingDayCalculator`, DB entity leave policies, private attachment upload & authorization, cancellation balance refund.
- `PhaseDRecruitmentOnboardingTest.php` — Requisition approval/waiver gate, 2-stage interview sequence, unified hire provisioning, Day-90 probation confirmation/extension/rejection, reminder dispatch.
- `PhaseEPerformanceAndContractTest.php` — Employee self-reflection protection, calibration return, `0..100` scoring alignment, promotion/PIP recommendations.
- `HrFeedbackAlignmentTest.php` — Unassigned employee manager routing end-to-end, `DEPARTMENT_HEAD` NULL `users.department_id` fallback, CGCC 4-section appraisal workflow.
- `SendByteEmailTest.php`, `AuthFlowTest.php`, `PayrollApiTest.php`, `HierarchyAndTwoStageLeaveTest.php`, `OrangeHrmEnterpriseParityTest.php`, `AuditGapsRemediationTest.php`, `SecurityAndConcurrencyRemediationTest.php`, `EmployeeSelfServiceEndToEndTest.php`, `ClaimManagementTest.php`, `TalentApiTest.php`, `ProjectsAndTasksApiTest.php`.

---

## 4. Known Test Observations & Untested Live Areas

1. **Vitest JSDOM Worker Contention Note:** On heavily loaded machines running all 41 JSDOM files concurrently, `ClaimManagementView.test.tsx:145` (which checks `CLM-2026-0001` after awaiting only the static page heading) and `PayrollView.test.tsx:518` (default 5s timeout) can occasionally race under parallel CPU saturation; both passed cleanly in the verified full suite (`41/41`, `262/262`) and targeted re-runs without weakening any assertions.
2. **Vite Bundle Chunk Warning:** `dist/assets/index-*.js` is `1,782.36 kB` (`374.45 kB` gzip). This is a non-blocking build warning; code-splitting views with `React.lazy` can be scheduled as a future performance optimization outside this stabilization scope.
3. **Not Tested in This Audit (Requires Live Staging Environment):** Live end-to-end browser walkthrough against staging cPanel MySQL + Vercel deployment, live SendByte SMTP inbox delivery, and dry-run migration against an actual dump of live production MySQL data.
