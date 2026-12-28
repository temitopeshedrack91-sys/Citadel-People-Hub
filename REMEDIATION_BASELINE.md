# Citadel People Hub — Remediation Baseline (Phase Zero)

**Baseline Commit:** `d145915`  
**Audit Date:** 28 December 2026  
**Environment Posture:** Production (`https://api.africabroadcastingacademy.com` & `https://citadelhr.vercel.app`) is strictly read-only. All implementation and test verification executes against isolated local/staging environments.

---

## 1. Existing Architecture Inventory

### Frontend (`src/`)
- **Stack:** React 19, TypeScript 5.7, Tailwind CSS v4, Vite 8, Vitest 5 (JSDOM), Vercel SPA deployment.
- **API & Repository Layer:**
  - Production adapter: `src/services/laravelAdapter.ts` + `src/services/laravelClient.ts`
  - Development/test fallback: `src/services/mockRepository.ts`
  - Isolated browser storage: `src/services/payrollStorage.ts` (currently persists statutory payroll rates locally in `localStorage`) and `src/services/teamNotesStore.ts`
- **RBAC:** `src/utils/rbac.ts` (frontend UI/route gating) backed by server-side `backend/app/Support/RoleAuthorization.php`.
- **Workbook Policy Rules:** `src/domain/workbook/` (`leaveAndAttendance.ts`, `employeeMasterData.ts`, `orgAndGovernance.ts`, `talentAndOperations.ts`) — currently duplicates leave eligibility rules independently from Laravel backend validation.

### Backend (`backend/`)
- **Stack:** Laravel 12, PHP 8.2/8.3 (cPanel shared hosting, zero `shell_exec`), Sanctum 4 personal access tokens, MySQL production / SQLite in-memory tests, PHPUnit 12.
- **Domain Services Discovered:**
  - **Payroll (3 parallel paths — split-brain):**
    1. `backend/app/Services/PayrollService.php` + `PayrollController.php` (`/api/v1/payroll/*`) — live API used by `PayrollView.tsx`; calculates flat `basic_salary * tax_percent / 100` and PF on Basic only; filters overtime to `NGN` only; silently falls back to `SalaryTemplate::where('is_active', true)->first()`.
    2. `backend/app/Domain/Payroll/` (`PayrollCalculator`, `TaxCalculator`, `ProrationCalculator`, `PayRunManager`) + `PayrollEngineController.php` (`/api/v1/payroll/engine/*`) — config-driven progressive PAYE/BHT Pension/NHF/NSITF/immutable snapshots/multi-step approvals; **zero frontend references**.
    3. `src/domain/payroll/statutoryCalculator.ts` + `src/services/payrollStorage.ts` — client-side Nigerian statutory preview calculator reading `localStorage`.
  - **Leave (2 contradictory paths):**
    1. `backend/app/Services/LeaveWorkflowService.php` + `LeaveController.php` — counts inclusive calendar days; blocks Probation on Annual Leave only; ignores `managerId` override; uses global non-region-scoped `Holiday::approvedHolidayDateSet()`; blocks cancelling `Approved` leave (`409`) leaving `applyCancellation()` cleanup unreachable.
    2. `src/domain/workbook/leaveAndAttendance.ts` + `LeaveManagementView.tsx` — hardcodes CGCC Sheet 7 rules (blocks Probation on 5 leave types, enforces 1-year tenure, caps Annual Leave at 21 days vs backend 24 days, fakes attachment upload as text appended to `reason`).
  - **Employee Provisioning (3 separate pathways):**
    1. `EmployeeController::store()` — creates `Employee` and seeds default `EmployeeLeaveBalance` rows.
    2. `EmployeeProvisioningService::ensureForRegisteredUser()` — auto-provisions self-registered users into `CGCC` (`CGCC-USR-XXX`), creates verified `IdentityLink`, seeds leave balances.
    3. `RecruitmentPipelineController::provisionEmployeeAndOnboarding()` — creates `Employee` with hardcoded `'CGCC-HIRE-XXXX'`, **skips** leave balance seeding, **skips** `User` creation, and spawns `OnboardingJourney` with empty `requiredDocuments: []` and `orientationItems: []`.
  - **Employee-to-User Synchronization (inconsistent):**
    - `EmployeeController::update()` / `destroy()` syncs `users` and revokes tokens on deactivation.
    - `OffboardingController::finalize()` revokes tokens and deactivates `users`.
    - `GovernanceController::approveLifecycleEvent()` and `reviewProfileChange()` have **zero `User` sync or token revocation** — suspended users keep active tokens for up to 30 days and transferred users retain stale entity/department scope.
  - **Entity Identity Resolution (inconsistent across 12+ sites):**
    - `Entity::normalizeEntityId()` maps `'entity-cgcc'` -> `'CGCC'`, while `Entity::matchingEntityIds()` returns all aliases (`['CGCC', 'entity-cgcc', 'ENTITY-CGCC']`).
    - `DatabaseSeeder.php` seeds `'CGCC'`, `'CSOG'`, `'HOLDINGS'`; `EmployeeProvisioningService.php` and many tests create `'entity-cgcc'`.
    - **More dangerous than initially reported:** `EmployeeRepository::applyDirectoryFilters()`, `OrganizationRepository::listEntities()/findEntity()/listDepartments()`, `DashboardController`, `PayrollService`, `PayrollController`, `EmployeeController::validated()`, `OrganizationController`, `AttendanceController::biometricPunches()`, `TeamNoteController`, and `TaskProjectAccess` all use single-value `where('entity_id', ...)` rather than `whereIn('entity_id', Entity::matchingEntityIds(...))`.
  - **Database Schema Inventory (31 existing migrations):**
    - `payroll_tax_rule_sets`, `payroll_engine_runs`, `payroll_engine_approvals`, `payroll_payslip_snapshots`, `payroll_retro_adjustments`, and `payroll_audit_logs` already exist (`2026_12_24_000001_create_citadel_payroll_engine_tables.php`).
    - Missing columns verified across all 31 migrations: `entities.country_code`, `entities.currency`, `entities.timezone`, `entities.tax_rule_set_code`, `entities.weekend_days`, `entities.probation_months`; `employees.termination_date`, `employees.work_country`, `employees.payroll_currency`, `employees.tax_rule_set_code`; `leave_policies.entity_id`, `leave_policies.country_code`, `leave_policies.requires_confirmed`, `leave_policies.min_service_months`, `leave_policies.requires_attachment`, `leave_policies.approval_route`, `leave_policies.count_calendar_days`; `leave_requests.attachment_path`, `leave_requests.attachment_name`; `candidate_interviews.interview_stage`; `users.registration_status`, `users.approved_by`, `users.approved_at`; `payroll_runs.created_by`, `payroll_runs.submitted_by`, `payroll_runs.approved_by`, `payroll_runs.entity_id`, `payroll_runs.currency`, `payroll_runs.tax_rule_code`, `payroll_runs.tax_rule_hash`, `payroll_runs.parent_run_id`, `payroll_runs.run_type`.

---

## 2. Baseline Automated Test Results (Commit `d145915`)

| Test Suite | Total | Passed | Failed | Notes |
|---|---:|---:|---:|---|
| Frontend Vitest (`npx vitest run`) | 253 (38 files) | 253 | 0 | Heavy reliance on `mockRepository`; does not catch backend contract drift. |
| Backend PHPUnit (`./vendor/bin/phpunit`) | 171 (1,399 assertions) | 170 | **1** | `Tests\Feature\OrangeHrmEnterpriseParityTest::test_candidate_recruitment_state_transitions_and_interviews` (line 439): hardcoded `'2026-12-10'` rejected by `scheduledDate => after_or_equal:today`. |

---

## 3. Finding Verification Status & Severity Re-Assessment

### Already Fixed Prior to Baseline (`d145915`) — Preserved, Not Duplicated
- Self-registered user auto-provisioning on registration/login (`EmployeeProvisioningService`), avatar upload route (`POST /api/v1/employees/{employee}/avatar`), Claims string-to-number summation, Team Notes `NULL` scope query, public `/api/v1/directory` vs private `/api/v1/employees` separation, SendByte SMTP secret redaction & pure-PHP `deploy.php`.

### Confirmed Active Defects Remaining Broken

| Finding ID | Verified in Code? | Severity | Migration Needed? | Needs HR/Finance/Legal Decision? | Implementation Phase |
|---|---|---|---|---|---|
| **EMP-01** (`GovernanceController` missing `users` sync & suspension token revocation) | Confirmed | **Critical** | No | No | Phase A |
| **EMP-02** (Open public registration grants immediate Directory/Documents access) | Confirmed | **Critical** | Yes (`users.registration_status`, `registration_invitations`) | Yes (confirm allowed corporate domains & approval policy; default safe allowlist + pending approval) | Phase A |
| **EMP-03** (Entity ID alias drift across 12+ query/write sites — **wider blast radius than audit noted**) | Confirmed | **Critical** | Optional data check in staging; code fix immediate | No | Phase A |
| **PAY-04** (Silent `SalaryTemplate::first()` fallback + Monthly Preview omits unpaid leave) | Confirmed | **High** | No | No | Phase A |
| **PAY-05** (Single-value entity filter + missing maker-checker on live `/payroll/runs`) | Confirmed | **High** | Yes (`payroll_runs` workflow/creator/approver/entity/currency columns) | Yes (confirm Finance approver role mapping; default distinct HR/Finance approver + `finance_controller`) | Phase A / B |
| **LVE-02** (Approved leave cancellation blocked by `409` guard; dead cleanup code) | Confirmed | **High** | No | No | Phase A |
| **PAY-01** (Split-brain payroll across 3 engines; live runs use flat `%` on basic) | Confirmed | **Critical** | Yes (extend `payroll_runs`/`payroll_items`/`payroll_tax_rule_sets`) | Yes (confirm PITA 2020 vs Nigeria Tax Act 2025) | Phase B |
| **PAY-02** (Hardcoded `NGN`-only overtime filter + no multi-country entity/rule columns) | Confirmed | **Critical** | Yes (`entities` jurisdiction columns, `payroll_tax_rule_sets` finance verification) | Yes (supply legally verified tax brackets for non-NG jurisdictions) | Phase B |
| **PAY-03** (Missing `employees.termination_date`; offboarded leavers get `₦0` or 100% pay) | Confirmed | **Critical** | Yes (`employees.termination_date`) | No | Phase B |
| **LVE-01** (Calendar-day deduction vs working-day attendance vs holiday-blind unpaid leave) | Confirmed | **Critical** | Yes (`entities.weekend_days`, `holidays.entity_id`/`country_code`) | Yes (confirm weekend/holiday policy per country) | Phase C |
| **LVE-03** (Frontend vs backend leave policy contradictions + fake attachment strings) | Confirmed | **High** | Yes (`leave_policies` rule columns, `leave_requests` attachment columns) | Yes (confirm Annual Leave 21 vs 24 days & probation scope per entity) | Phase C |
| **LVE-04** (Leave modal Reviewing Manager dropdown ignored by backend routing) | Confirmed | **Medium** | No | No | Phase C |
| **REC-01** (`CGCC-HIRE-XXXX` hardcoded + missing leave balances & empty onboarding docs/orientation) | Confirmed | **Critical** | No | No | Phase D |
| **REC-02** (Hiring managers, Dept Heads & Business Heads blocked `403` from candidates/interviews) | Confirmed | **High** | No | No | Phase D |
| **REC-03** (Vacancies created without approved requisition; two-stage interview gate unenforced) | Confirmed | **High** | Yes (`candidate_interviews.interview_stage`) | Yes (confirm whether executive waiver override is enabled) | Phase D |
| **REC-04** (Timezone-sensitive `after_or_equal:today` + active PHPUnit failure) | Confirmed | **Medium** | No | No | Phase D |
| **ONB-01** (Day 90 onboarding completion leaves employee stuck in `Probation`) | Confirmed | **High** | Yes (`entities.probation_months`, onboarding confirmation metadata) | Yes (confirm 3-month vs 6-month probation per entity) | Phase D |
| **ONB-02** (IT/Finance/Buddy reminders drop assignees and never email via SendByte) | Confirmed | **Medium** | No (JSON `teamRoster` extended with stable IDs) | No | Phase D |
| **ONB-03** (New hires see non-employee tasks as toggleable and hit `403`) | Confirmed (code) | **Medium** | No | No | Phase D |
| **PERF-01** (Evaluators can overwrite `employee_comments`; no `Return for Calibration`) | Confirmed | **High** | No | No | Phase E |
| **PERF-02** (Frontend weighted score disagrees with server normalization on non-1..5 KPI scales) | Confirmed | **Medium** | No | No | Phase E |
| **PERF-03** (Employees/managers blocked from training enrollment requests; no appraisal-to-lifecycle link) | Confirmed | **Medium** | Optional (`training_courses.entity_id`) | No | Phase E |

### More Dangerous Than Originally Reported
1. **EMP-03 Entity Alias Drift** extends beyond `PayrollService` and `AttendanceController` into **`EmployeeRepository::applyDirectoryFilters()`**, **`OrganizationRepository::listEntities()/findEntity()/listDepartments()`**, **`DashboardController`**, **`PayrollController`**, **`EmployeeController::validated()`**, and **`TeamNoteController`** — meaning a mixed `CGCC` / `entity-cgcc` database breaks nearly every filtered screen simultaneously.
2. **EMP-01 Token Persistence on Suspension** combines with the 30-day Remember Device Sanctum token lifetime (`AuthController::REMEMBER_DAYS = 30`), giving suspended staff up to **30 days of unrevoked API access** unless `EmployeeUserSyncService` revokes tokens atomically.
3. **PAY-04 Unassigned Salary Fallback** silently pulls `SalaryTemplate::first()` into live pay runs even across different entities — risking paying executive salaries to newly registered staff.

---

## 4. Dependency Graph & Proposed Execution Order

1. **Phase A (Immediate Security & Data Integrity — First Implementation Batch):**
   - `EMP-01`: `EmployeeUserSyncService` + integration into `EmployeeController`, `GovernanceController`, `OffboardingController`.
   - `EMP-02`: Configurable registration gate (`AUTH_ALLOWED_REGISTRATION_DOMAINS`, pre-created employee matching, single-use `registration_invitations`, `pending_approval` status & HR approval endpoints).
   - `EMP-03` & `PAY-05` entity filter: `Entity::resolveStoredEntityId()` + `Entity::matchingEntityIds()` applied consistently across all repositories, controllers, and services.
   - `PAY-04`: Strict missing-salary-assignment `422` validation (removing arbitrary `SalaryTemplate::first()` fallback) + `unpaidLeaveDays`/`unpaidLeaveDeduction` in Monthly Preview.
   - `LVE-02`: Controlled cancellation of `Approved` leave requests with idempotent balance refund, `On Leave` attendance cleanup, and finalized-payroll-lock protection.
2. **Phase B (Financial & Payroll Consolidation):**
   - Consolidated migration adding multi-country jurisdiction columns (`entities`, `employees`, `payroll_runs`, `payroll_items`, `payroll_tax_rule_sets` finance verification).
   - Wire `PayrollService` + `PayrollController` directly onto `App\Domain\Payroll\Engine\PayrollCalculator` (single authoritative server engine), database-backed statutory rule sets API, currency-aware overtime, maker-checker approval workflow + adjustment runs, and `termination_date` final-pay exit proration (`PAY-01`, `PAY-02`, `PAY-03`, `PAY-05`).
   - Update `PayrollView.tsx` to persist/read statutory rules via Laravel API (replacing `localStorage` as authority).
3. **Phase C (Leave & Working-Day Consolidation):**
   - `WorkingDayCalculator` service (entity/country weekend + regional holiday aware) wired across Leave submission, Attendance sync, and Payroll unpaid-leave deduction (`LVE-01`).
   - Entity/country-aware `leave_policies` + real multipart leave document upload + dynamic frontend consumption (`LVE-03`) + read-only authoritative Reviewing Manager display (`LVE-04`).
4. **Phase D (Recruitment & Onboarding):**
   - Unified `EmployeeProvisioningService` used by ATS Hire, HR manual creation, and Registration (`REC-01`), scoped Recruitment RBAC (`REC-02`), Approved Requisition & Two-Stage Interview (`interview_stage`) enforcement (`REC-03`), timezone-aware interview date validation + PHPUnit fix (`REC-04`), Day 90 probation confirmation workflow (`ONB-01`), stable roster IDs + SendByte reminder emails (`ONB-02`), and Employee onboarding self-service tasks/read-only indicators (`ONB-03`).
5. **Phase E (Performance, API Contracts, Regression & Documentation):**
   - `employee_comments` immutability + `return-for-calibration` (`PERF-01`), matching frontend/backend KPI scale normalization (`PERF-02`), employee/manager training enrollment requests (`PERF-03`), API contract tests, full PHPUnit + Vitest + TypeScript + production build verification, and complete remediation documentation suite (`docs/remediation/`).

---

## 5. Deployment Risks to Guard Against

- **cPanel Zero-`shell_exec` Constraint:** Every migration must run cleanly via pure-PHP `public/deploy.php` (`artisan migrate --force`) without requiring SSH.
- **MySQL vs SQLite Compatibility:** Avoid SQLite-only syntax; use `Schema::hasTable()` / `Schema::hasColumn()` guards in every migration so re-running migrations on an already partially migrated MySQL database is safe and idempotent.
- **Backward Compatibility for Existing API Clients:** Keep all existing JSON keys present (additive API extensions rather than breaking renames) so Vercel frontend and cPanel backend can deploy cleanly without downtime.
