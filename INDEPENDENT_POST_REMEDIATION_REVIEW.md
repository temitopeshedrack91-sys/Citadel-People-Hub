# Citadel People Hub — Independent Post-Remediation Review

**Review Date:** 28 December 2026  
**Baseline Commit:** `d145915` (uncommitted Phases Zero–E remediation + HR meeting alignment + independent audit fixes on local branch `main`; pre-existing `D pxxl.toml` preserved untouched)  
**Scope:** Independent engineering, security, payroll math, Excel reconciliation, MySQL migration, and React/Laravel integration audit of all changes since `d145915`.  
**Environment Boundary:** Production (`https://api.africabroadcastingacademy.com` & `https://citadelhr.vercel.app`) was **never modified**, no production migrations were run, no production deployment was triggered, and `backend/.env` was untouched.

---

## 1. Executive Audit Summary

The Phases Zero–E remediation and HR meeting alignment addressed the major structural weaknesses found at baseline `d145915` (unified `EmployeeUserSyncService`, gated registration, canonical `Entity::matchingEntityIds()`, consolidated `App\Domain\Payroll\Engine\PayrollCalculator`, DB-backed `payroll_tax_rule_sets`, mid-period exit proration, shared `WorkingDayCalculator`, real private leave attachments, controlled approved-leave cancellation, two-stage recruitment interviews, reusable Excel onboarding checklists, Day-90 probation confirmation, and CGCC 4-section appraisals).

However, independent inspection of the complete `git diff` against `d145915`, live contract checking between React and Laravel, Excel workbook binary parsing, and isolated MySQL 8.0.44 migration runs uncovered **9 confirmed defects (`AUD-01` through `AUD-09`: 6 HIGH, 2 MEDIUM, 1 LOW)** that were missed or introduced during the earlier remediation pass.

All **9 confirmed defects** have been fixed cleanly inside the existing architecture (zero duplicate services, zero redesigns, zero weakened tests) and locked down with dedicated regression tests (`backend/tests/Feature/IndependentAuditRegressionTest.php`, `backend/tests/Feature/PayrollEngineApiTest.php`, `src/__tests__/PayrollMakerChecker.test.tsx`, `src/__tests__/remediationContracts.test.ts`, and `src/__tests__/citadelWorkbookAndHrFixes.test.ts`).

---

## 2. Confirmed Defects Identified & Fixed

### AUD-01 — Leave Stage 1 Unassigned Manager-Shopping Bypass & Legacy Resubmit Working-Day Calculation
- **Severity:** `HIGH`
- **Affected Files & Lines:**
  - `backend/app/Services/LeaveWorkflowService.php:181, 608, 975-1059`
- **Technical Explanation:** When an employee had `employees.manager_id = NULL`, the HR feedback fix allowed passing an arbitrary `managerId` in `POST /api/v1/leave-requests`. The service checked only that `managerId` was not self/subordinate and existed, permitting a staff member to select a plain `EMPLOYEE` peer, an inactive/suspended employee, or a manager from a completely different entity as their Stage 1 leave approver. Additionally, `LeaveWorkflowService::resubmit()` still computed leave days via the legacy `computeYearDayBuckets()` helper instead of `WorkingDayCalculator`.
- **Business Impact:** Any unassigned employee could route their own leave request to a friend or cross-entity colleague to bypass genuine Stage 1 supervisory review; resubmitted leaves could charge weekends/holidays inconsistently with entity rules.
- **Correction Implemented:** Extracted `LeaveWorkflowService::resolveEligibleStageOneSupervisor()` (lines 975–1029) enforcing: (a) if `employees.manager_id` is set, it is always authoritative; (b) if unassigned and `managerId` is supplied, the candidate must be active, belong to the same entity (`Entity::sameEntity`) or global HR/Admin, not be self or subordinate, and pass `isEligibleSupervisor()` (linked `ADMIN`/`HR_STAFF`/`MANAGER`/`DEPARTMENT_HEAD`/`BUSINESS_HEAD` role, `departments.head_of_department_id`, or existing direct reports). Updated `resubmit()` to use `WorkingDayCalculator` and `resolveEligibleStageOneSupervisor()`.
- **Regression Test Added:** `IndependentAuditRegressionTest::test_aud01_unassigned_employee_cannot_pick_non_manager_inactive_or_cross_entity_leave_reviewer` (verifies `422` for peer `EMPLOYEE`, cross-entity `MANAGER`, and `Suspended` manager; `201` with `Submitted` / `MANAGER` stage for valid same-entity `DEPARTMENT_HEAD`).
- **Remaining Concerns:** HR should still backfill `employees.manager_id` for all staff on staging/production so explicit manager selection is only an onboarding fallback.

### AUD-02 — Payroll Engine API Two-Step Maker-Checker Bypass & Missing Tax-Rule Verification Gate
- **Severity:** `HIGH`
- **Affected Files & Lines:**
  - `backend/app/Http/Controllers/Api/PayrollEngineController.php:242-310, 390-430`
- **Technical Explanation:** While `PayrollService` enforced maker-checker separation and Legal+Finance tax-rule verification on `/api/v1/payroll/runs/*`, the sibling engine endpoints under `/api/v1/payroll/engine/runs/{id}/approve` and `/finalize` lacked `lockForUpdate()`, allowed the same user to approve both Step 1 (`hr_manager`) and Step 2 (`finance_controller`), and finalized runs without checking whether the database tax rule set had Legal + Finance verification.
- **Business Impact:** A single compromised or negligent HR account calling the engine route could unilaterally approve both steps and lock payroll using unverified statutory tax rates.
- **Correction Implemented:** Added `lockForUpdate()` to both approval and finalization transactions, blocked any actor who already recorded Step 1 approval (or created the run) from approving Step 2 (`403`), and enforced the Legal+Finance verification check on `/finalize` (`422` unless `allow_unverified_rule_exception=true` with a >=10-character audited `exception_reason`).
- **Regression Test Added:** Strengthened `PayrollEngineApiTest::test_end_to_end_persisted_pay_run_lifecycle_immutability_adjustment_and_audit` with same-user Step 2 `403` check, distinct `financeController` Step 2 approval, unverified rule `422` block, and audited exception finalization.
- **Remaining Concerns:** None technically; Finance & Legal must verify `NG-PITA-2020` in staging/production before normal finalization.

### AUD-03 — Deployment Script Secret Exposure via URL Query Parameter & Destructive HTTP GET
- **Severity:** `HIGH`
- **Affected Files & Lines:**
  - `backend/public/deploy.php:24-38, 87`
  - `DEPLOYMENT_RUNBOOK.md`
- **Technical Explanation:** `backend/public/deploy.php` accepted `DEPLOY_SECRET` via `$_GET['secret']` on HTTP `GET` requests, and `DEPLOYMENT_RUNBOOK.md` instructed operators to visit `/deploy.php?secret=YOUR_SECRET` in a browser. Query-string secrets leak verbatim into Apache/cPanel access logs, browser history, proxies, and referrer headers, and GET-triggered migrations violate HTTP idempotency.
- **Business Impact:** Anyone with read access to cPanel raw access logs or shared browser history could replay the deployment secret and execute migrations or inspect configuration health.
- **Correction Implemented:** Hardened `backend/public/deploy.php` to reject any `?secret=` query parameter with `400 Bad Request`, reject non-`POST` requests with `405 Method Not Allowed`, and read `DEPLOY_SECRET` solely from `HTTP_X_DEPLOY_SECRET` (or `POST` body). Updated `DEPLOYMENT_RUNBOOK.md` to make **authenticated cPanel Terminal (`php artisan migrate --force`)** the primary deployment method and demote `deploy.php` to an HTTP `POST` `X-Deploy-Secret` fallback only when Terminal is disabled, with immediate file deletion and `.env` key removal.
- **Regression Test Added:** `IndependentAuditRegressionTest::test_aud03_deploy_script_rejects_get_and_query_string_secret`.
- **Remaining Concerns:** Operators must verify `public/deploy.php` is absent from live production hosting right now and never left on disk after a change window.

### AUD-04 — Excel Payroll Import Dropped `created_by`, `entity_id`, `leave_allowance`, `NHF`, `Employer Pension`, and `NSITF`
- **Severity:** `HIGH`
- **Affected Files & Lines:**
  - `backend/app/Http/Controllers/Api/PayrollController.php:17, 48-53, 1538-1655, 1900-1915`
  - `src/components/views/PayrollView.tsx:1315-1410`
- **Technical Explanation:** `PayrollController::processImportBatch()` created draft `PayrollRun` rows with `created_by = NULL` (which bypassed maker-checker self-approval detection), failed to scope existing-run lookup by `run_type = 'regular'` and canonical `entity_id`, omitted `App\Models\Entity` import when resolving entity IDs, did not allow `nhf_deduction`, `employer_pf_contribution`, or `nsitf_contribution` in `PAYROLL_IMPORT_FIELDS`, and did not persist those fields onto `PayrollItem`. On the frontend, `PayrollView.tsx::handleCommitWorksheet()` omitted `Leave Allowance`, `NHF`, `Employer Pension`, and `NSITF` from its import column mappings and did not send `entity_id`.
- **Business Impact:** Payroll runs committed from HR's Excel worksheet lost employer statutory figures (10% Employer Pension, 1% NSITF), dropped Leave Allowance and NHF during server import, could collide across entities, and allowed the importer to self-approve the imported run.
- **Correction Implemented:** Imported `App\Models\Entity` in `PayrollController`, added `nhf_deduction`, `employer_pf_contribution`, and `nsitf_contribution` to `PAYROLL_IMPORT_FIELDS` and `suggestPayrollMappings()`, populated `created_by`, canonical `entity_id`, `run_type = 'regular'`, `currency`, `leave_allowance` (included in `allowance_total`), `nhf_deduction`, `employer_pf_contribution`, and `nsitf_contribution` in `processImportBatch()`. Updated `PayrollView.tsx::handleCommitWorksheet()` to emit and map all columns and pass `entity_id: worksheetProfile`.
- **Regression Test Added:** `IndependentAuditRegressionTest::test_aud04_excel_import_sets_created_by_entity_id_and_statutory_employer_columns` (including verification that the importer gets `403` when attempting to approve their own imported run).
- **Remaining Concerns:** Excel imports remain a draft reconciliation interface; HR/Finance still review and approve imported draft runs through the standard maker-checker workflow.

### AUD-05 — Frontend-to-Backend Payroll Contract Mismatch (`finalize`, `adjustments`, `status`)
- **Severity:** `HIGH`
- **Affected Files & Lines:**
  - `src/services/laravelAdapter.ts:1080-1140`
  - `src/services/interfaces.ts:255-285`
  - `src/types/payroll.ts`
  - `src/__tests__/remediationContracts.test.ts:40-96`
- **Technical Explanation:** The TypeScript adapter sent `allow_unverified_tax_rules` on `finalizePayrollRun()` while Laravel validated `allow_unverified_rule_exception`; sent `{ notes, adjustments: [{ bonus_delta, reason }] }` on `createAdjustmentRun()` while Laravel validated `{ reason, adjustments: [{ basic_salary, allowance_total, bonus_total, ... }] }`; and typed run status as `'submitted'` instead of Laravel's `'pending_approval'`.
- **Business Impact:** Live API calls from the frontend to finalize with an audited exception or create post-finalization adjustment runs would fail with HTTP `422` validation errors, and status badges/filters would never match `pending_approval`.
- **Correction Implemented:** Aligned `LaravelPayrollRepository`, `IPayrollRepository`, `PayrollRunStatus`, and `remediationContracts.test.ts` to the exact Laravel API contract (`pending_approval`, `allow_unverified_rule_exception`, `reason`, `basic_salary`/`allowance_total`/`bonus_total`/`overtime_amount`/`tax_deduction`/`provident_fund_deduction`/`other_deduction`).
- **Regression Test Added:** Updated `src/__tests__/remediationContracts.test.ts` to assert exact wire payload keys.
- **Remaining Concerns:** None.

### AUD-06 — Pay Runs UI Missing Live Maker-Checker Controls (`Submit`, `Approve`, `Return to Draft`, `Finalize & Lock`)
- **Severity:** `HIGH`
- **Affected Files & Lines:**
  - `src/components/views/PayrollView.tsx:520-595, 1855-2040`
- **Technical Explanation:** In the Pay Runs table, `PayrollView.tsx` only rendered `Finalize & Approve` directly on `draft` runs and omitted `pending_approval` from the status filter dropdown. Against the hardened Laravel API (which requires `draft` -> `pending_approval` -> `approved` -> `processed`), clicking `Finalize & Approve` on a draft run failed immediately with `422`/`403` and left no UI controls to submit, approve, or return a run.
- **Business Impact:** HR and Finance users on the live web UI could not complete the maker-checker payroll lifecycle without calling raw API endpoints.
- **Correction Implemented:** Added `pending_approval` to the status filter dropdown and badge styling, implemented `handleSubmitRun`, `handleApproveRun`, and `handleRejectRun` with audit logging, and conditionally rendered live maker-checker buttons when `isLaravelApiConfigured()` (`Submit for Approval` on `draft`, `Approve Run` & `Return to Draft` on `pending_approval`, `Finalize & Lock` on `approved`), preserving offline/mock demo behavior when no API base URL is configured.
- **Regression Test Added:** `src/__tests__/PayrollMakerChecker.test.tsx`.
- **Remaining Concerns:** Add a small modal prompt if Finance wants to enter custom rejection notes rather than the default return note during staging UAT.

### AUD-07 — Workbook Engine NHF Accounting Mismatch & Unprorated Pension Export Formula
- **Severity:** `MEDIUM`
- **Affected Files & Lines:**
  - `src/domain/payroll/citadelWorkbook.ts:10-25, 204-245, 290-305, 610-615, 750-775, 815-825`
  - `src/__tests__/citadelWorkbookAndHrFixes.test.ts:96-135`
- **Technical Explanation:** `recalculateCitadelPayrollRow()` deducted NHF as a pre-tax relief inside `calculateNigerianStatutoryDeductions()` even when explicit `nhf` was `0`, and omitted `nhf` (Col `R`) from `totalDeductions` (`AA`) and `Summary!F7` (`totalOtherDeductions`), breaking the double-entry employer-cost identity (`Total Cost === GrossWithLeave + Employer Pension + NSITF`) whenever NHF was non-zero. Also, exported Excel formulas for Monthly Pension (`V`) and Employer Pension (`AC`) did not multiply by `M/L` when mid-month proration applied.
- **Business Impact:** Newly generated Citadel workbooks with NHF enabled overstated Net Pay by the NHF amount and failed to reconcile Total Cost to Employer on the Summary sheet; mid-month prorated exports showed unprorated Excel pension formulas if re-evaluated in Microsoft Excel.
- **Correction Implemented:** Disabled NHF pre-tax relief when `nhf <= 0`, included `nhf` (`Col R`) in `totalDeductions` (`R+V+X+Y+Z`) and `Summary!F7` (`R+Y+Z`) so the double-entry accounting identity holds to `₦0.00` variance for both `nhf > 0` and `nhf = 0`, preserved parsed `0` on repaired `#NAME?` cells in HR's legacy CSOG sheet, and updated exported Excel pension formulas to `IF(L{r}>0,(F{r}+G{r}+H{r})*(M{r}/L{r})*0.08,0)` and `*0.1`.
- **Regression Test Added:** Extended `src/__tests__/citadelWorkbookAndHrFixes.test.ts` to assert exact zero-variance double-entry reconciliation for both NHF-enabled and `nhf=0` rows plus live formula strings (`R7+V7+X7+Y7+Z7`, `(M7/L7)*0.08`, `(M7/L7)*0.1`).
- **Remaining Concerns:** Finance must confirm whether CSOG and CGCC actively deduct 2.5% NHF or exempt specific staff (configurable per row and in DB tax rules).

### AUD-08 — Corporate Domain Self-Activation Without Email Verification (Added Strict `invite_only` Mode)
- **Severity:** `MEDIUM`
- **Affected Files & Lines:**
  - `backend/app/Http/Controllers/Api/AuthController.php:171-196`
  - `backend/config/auth.php`
  - `backend/.env.example:10-16`
- **Technical Explanation:** Under `AUTH_REGISTRATION_MODE=domain_or_precreated`, an unverified person submitting any unallocated `@citadel.ng` address could self-activate without first proving ownership of that email inbox (since email verification links are not enforced prior to token issuance). Additionally, `DEPLOYMENT_RUNBOOK.md` previously referenced an unrecognized mode `AUTH_REGISTRATION_MODE=hybrid`.
- **Business Impact:** In a public-facing HR deployment, anyone guessing an unused corporate email address could create an active employee account and view the staff directory unless restricted to HR invitations or email verification.
- **Correction Implemented:** Added explicit `AUTH_REGISTRATION_MODE=invite_only` support in `AuthController::register()`, documented it as the recommended production setting in `backend/.env.example` and `DEPLOYMENT_RUNBOOK.md`, and corrected the invalid `hybrid` value in the runbook. Preserved `domain_or_precreated` as the default for backward compatibility with existing tests (`AuthFlowTest`).
- **Regression Test Added:** `IndependentAuditRegressionTest::test_aud08_invite_only_mode_blocks_uninvited_corporate_signups_and_enforces_single_use_invite`.
- **Remaining Concerns:** Management/IT must confirm whether production should run `invite_only` (recommended) or `invite_or_precreated` until email verification/SSO is added.

### AUD-09 — Negative Adjustment Run Clamped Overpayment Recoveries to Zero
- **Severity:** `LOW`
- **Affected Files & Lines:**
  - `backend/app/Services/PayrollService.php:813`
- **Technical Explanation:** `PayrollService::createAdjustmentRun()` wrapped `net_payable` in `max(0, round($gross - $totalDeduction, 2))`, zeroing out negative deltas such as overpayment recoveries or retroactive deduction corrections.
- **Business Impact:** Finance could not record negative off-cycle payroll adjustment items accurately; the ledger understated net recovery amounts as `₦0.00`.
- **Correction Implemented:** Removed the `max(0, ...)` clamp on adjustment items so signed negative `net_payable` deltas persist accurately in `payroll_items` and roll up into `payroll_runs.net_total`.
- **Regression Test Added:** `IndependentAuditRegressionTest::test_aud09_adjustment_run_preserves_signed_negative_net_payable_for_overpayment_recovery`.
- **Remaining Concerns:** Bank disbursement CSV export should continue skipping non-positive transfer rows so negative recovery lines are never sent as bank credits.

---

## 3. Verified Working Foundations Preserved Intact

Independent review confirmed all previously established enterprise safeguards remain intact and tested:
- Database transactions and InnoDB `lockForUpdate()` serialization across leave submissions, leave approvals/cancellations, payroll runs, loans, offboarding finalization, and registration invitation consumption.
- Optimistic concurrency (`version` conflict checks -> HTTP `409`) on performance reviews and onboarding journeys.
- Anti-self-approval checks on leave, loans, claims, governance lifecycle events, and payroll maker-checker approvals.
- Hierarchy cycle detection (`EmployeeHierarchyService`), ancestor/descendant visibility scoping, and public `/directory` vs private `/employees` PII separation.
- Atomic offboarding clearance + active loan gate + `termination_date` payroll exit proration.
- SendByte SMTP integration with secret redaction and pure-PHP cPanel hosting compatibility.
