# Citadel People Hub — Regression & Automated Verification Results

**Verification Date:** 28 December 2026  
**Baseline vs Post-Remediation Comparison:**

| Check | Baseline (`d145915`) | Post-Remediation | Delta / Status |
|---|---:|---:|---|
| **Backend PHPUnit (`php artisan test`)** | 170 / 171 (1 fail, 1,399 assertions) | **185 / 185 (0 fail, 1,610 assertions)** | **+14 new tests, pre-existing failure fixed (`REC-04`), 100% PASS** |
| **Frontend Vitest (`npx vitest run`)** | 253 / 253 (38 files) | **258 / 258 (39 files)** | **+5 API contract & RBAC tests, 100% PASS** |
| **TypeScript (`npx tsc --noEmit`)** | 0 errors | **0 errors** | **PASS** |
| **Frontend Production Build (`npm run build`)** | Clean | **Clean (`2167 modules`, `5.37s`, PWA SW generated)** | **PASS** |
| **Database Migrations (Up -> Rollback 4 -> Up)** | 31 migrations | **35 migrations (`MIGRATION_UP_DOWN_UP_OK`)** | **4 new migrations verified reversible on SQLite; staging MySQL gate required before prod** |
| **Secret & Env Hygiene Audit** | Clean | **`NO_LIVE_ENV_MODIFIED` / `ZERO_SECRETS_IN_DIFF`** | **PASS** |

---

## 1. New Automated Test Suites Added

### Backend Feature & Integration Suites (`backend/tests/Feature/`)
1. **`PhaseASecurityAndIntegrityTest.php`** (5 tests)
   - `EMP-01`: Employee-to-user sync on email/entity/department transfer + immediate Sanctum token revocation on suspension via Governance.
   - `EMP-02`: 4-tier public registration policy (`202 pending_approval` with zero token, `403` blocked workspace access, HR approval activation, and single-use HR invitation activation).
   - `EMP-03` & `PAY-05`: Alias-safe `Entity::matchingEntityIds()` filtering across Employees, Directory, Dashboard, Attendance, and entity-scoped Payroll runs.
   - `PAY-04`: Missing salary assignment rejects payroll run with HTTP `422`, lists `missing_assignments`, and creates zero partial runs (no `SalaryTemplate::first()` fallback).
   - `LVE-02`: Controlled cancellation of `Approved` leave refunds `used_days`, deletes generated `Leave_Approval` attendance rows, enforces finalized payroll lock + HR override, and blocks duplicate refunds (`409`).
2. **`PhaseBPayrollConsolidationTest.php`** (3 tests)
   - `PAY-01` & `PAY-04`: Monthly Preview (`GET /payroll/monthly-summary`) reconciles exactly with generated Payroll Run (`POST /payroll/runs`) via authoritative `PayrollCalculator` including unpaid leave deduction, progressive PAYE, BHT pension, NHF, and NSITF.
   - `PAY-02`: DB-backed `payroll_tax_rule_sets` CRUD + SHA-256 hash + version bump + verification reset + `422` unverified finalization block + Legal/Finance sign-off + native non-NGN (`GHS`) overtime & auditable FX conversion (`USD -> GHS`) while flagging unconverted foreign overtime.
   - `PAY-03`: Finalizing offboarding persists `employees.termination_date`, creates `'termination'` `EmployeeProrationRecord`, includes leaver with partial-period proration in exit month, and excludes them in subsequent months.
3. **`PhaseCLeaveConsolidationTest.php`** (2 tests)
   - `LVE-01`: Shared `WorkingDayCalculator` handles non-standard country weekends (Fri/Sat), entity/country/regional holidays, calendar-day statutory leave, and produces identical chargeable days across Leave, Attendance, and Payroll unpaid leave.
   - `LVE-03`: Entity/country DB-driven `leave_policies` precedence (`Entity+Country -> Entity -> Country -> Global`), `GET /leave/categories` `effectivePolicy` payload, real private multipart attachment upload & authorized download, and unauthorized download denial (`403`).
4. **`PhaseDRecruitmentOnboardingTest.php`** (4 tests)
   - `REC-01`: Unified `EmployeeProvisioningService::provisionFromCandidateHire()` provisions entity-specific `{ENTITY}-HIRE-XXXX` staff ID, leave balances, `RegistrationInvitation`, entity/category onboarding template, 7 compliance docs, 4 orientation items, and self-service tasks.
   - `REC-02`: Scoped recruitment RBAC (Business Head entity scope, Department Head department scope, Hiring Manager vacancy scope, Interviewer candidate scope, cross-entity/department `403`, Offer/Hire HR-only).
   - `REC-03` & `REC-04`: Approved manpower requisition gate on vacancy publication, Stage 1 Physical Technical + Stage 2 Virtual Competency pass gate before `Job Offered`, entity-timezone date validation, and historical backfill support.
   - `ONB-01`, `ONB-02`, `ONB-03`: Day-90 `pending_confirmation` queue + `CONFIRM`/`EXTEND` probation decisions, stable `teamRosterIds` reminder routing + SendByte email dispatch, and `EMPLOYEE` self-service vs read-only departmental task boundaries.
5. **`PhaseEPerformanceAndContractTest.php`** (3 tests)
   - `PERF-01`: Manager `evaluateReview()` cannot overwrite `employee_comments`, employee reflection locks after `EVALUATED`, and HR `return-for-calibration` returns review to `IN_PROGRESS` with preserved reflection and audit trail.
   - `PERF-02`: Weighted score normalization parity for `0..100` KPI scales (e.g. `80/100` at 60% + `95/100` at 40% -> `4.30 / 5.00`).
   - `PERF-03`: Employee self-enrollment & Manager nomination into `'Pending Approval'` + HR approval, and HR-gated `PENDING_HR_APPROVAL` recommendation from `APPROVED` appraisal without auto-mutating pay.

### Frontend API Contract & RBAC Parity Suite (`src/__tests__/`)
- **`remediationContracts.test.ts`** (5 tests)
  - `LaravelPayrollRepository`: `submitPayrollRun`, `approvePayrollRun`, `rejectPayrollRun`, `createAdjustmentRun`, `finalizePayrollRun` (with unverified-rule exception payload).
  - `payrollStorage`: `syncStatutoryRatesFromServer()` (`GET /payroll/tax-rules`) and `persistStatutoryRatesToServer()` (`PUT /payroll/tax-rules/{code}`).
  - `LaravelLeaveRepository`: Real `FormData` multipart attachment upload + `overridePayrollLock` status payload.
  - `LaravelHolidayRepository`, `LaravelRecruitmentPipelineRepository`, `LaravelTalentRepository`, `LaravelPerformanceRepository`: Entity/country holiday fields, 2-stage interview + historical fields, `decideProbation`, `returnForCalibration`, and `recommendAction`.
  - `rbac.ts`: `MANAGER` / `DEPARTMENT_HEAD` / `BUSINESS_HEAD` recruitment navigation access vs `EMPLOYEE` / `VIEWER` denial.

---

## 2. Existing Tests Updated (Without Weakening Assertions)
- `OrangeHrmEnterpriseParityTest.php`: Replaced hardcoded past date `'2026-12-10'` with dynamic future date and completed Stage 1 + Stage 2 interview sequence (`REC-03`/`REC-04`).
- `PayrollApiTest.php`: Added second reviewer (Finance Approver) for maker-checker approval and added explicit assertions verifying HR creator self-approve and self-finalize return **`403`** (`PAY-05`).
- `HierarchyAndTwoStageLeaveTest.php`: Replaced weekend leave test dates (`2026-12-26..27`) with weekdays (`2026-12-28..29`) so valid working-day leave is tested (`LVE-01`).
- `AuditGapsRemediationTest.php` & `SaleProHrModulesTest.php`: Scoped payroll run generation to the assigned test employee (`PAY-04` no longer silently assigns a fallback template to unassigned fixture employees).

---

## 3. Untested / Staging-Only Checks
- **MySQL 8 / MariaDB DDL & Locking Verification:** Local test execution used SQLite; MySQL-specific `DECIMAL`, `JSON`, index drop, and `lockForUpdate()` behavior must be verified on a staging MySQL clone per `DEPLOYMENT_RUNBOOK.md`.
- **Live Production SendByte SMTP Delivery:** Verified via Laravel `Mail::fake()` and `SendByteEmailService` mocking in tests; live outbound email was intentionally NOT sent to prevent disturbing production users.
