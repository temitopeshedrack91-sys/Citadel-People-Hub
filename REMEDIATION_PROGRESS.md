# Citadel People Hub — Remediation Progress & Finding Ledger

**Audit Baseline:** Commit `d145915` (28 December 2026)  
**Remediation Status:** Phases Zero through E Implemented and Verified (Staging MySQL validation & HR/Finance/Legal sign-offs remain mandatory pre-production gates)

---

## Executive Phase Tracker

| Phase | Scope | Findings Covered | Migrations | Status |
|---|---|---|---|---|
| **Phase Zero** | Repository discovery, baseline audit, test inventory | All 22 findings mapped | None | **Complete** |
| **Phase A** | Security & Financial Data Integrity | `EMP-01`, `EMP-02`, `EMP-03`, `PAY-04`, `PAY-05`, `LVE-02` | `2026_12_28_000001_phase_a_security_and_payroll_integrity.php` | **Complete & Verified** |
| **Phase B** | Financial & Payroll Engine Consolidation | `PAY-01`, `PAY-02`, `PAY-03`, `PAY-05` | `2026_12_28_000002_phase_b_payroll_multi_country_and_exit_proration.php` | **Complete & Verified** |
| **Phase C** | Leave & Working-Day Consolidation | `LVE-01`, `LVE-03`, `LVE-04` | `2026_12_28_000003_phase_c_leave_policies_and_attachments.php` | **Complete & Verified** |
| **Phase D** | Recruitment & Onboarding Governance | `REC-01`, `REC-02`, `REC-03`, `REC-04`, `ONB-01`, `ONB-02`, `ONB-03` | `2026_12_28_000004_phase_d_recruitment_and_onboarding.php` | **Complete & Verified** |
| **Phase E** | Performance, Training & API Contract Hardening | `PERF-01`, `PERF-02`, `PERF-03`, Frontend/API contracts | None | **Complete & Verified** |

---

## Complete Per-Finding Remediation Ledger

### EMP-01 — Employee and User Synchronization & Immediate Suspension Revocation
- **Original behavior:** `GovernanceController::approveLifecycleEvent()` and `reviewProfileChange()` updated `employees` without syncing `users` or revoking Sanctum tokens. Suspended or terminated staff kept active 30-day Remember Device tokens, and transfers left stale `users.entity_id` / `users.department_id` scope.
- **Corrected behavior:** Created centralized `EmployeeUserSyncService` (`syncFromEmployee()`, `handleStatusTransition()`, `revokeActiveTokens()`). Integrated inside DB transactions in `EmployeeController::update()`/`destroy()`, `GovernanceController::approveLifecycleEvent()`/`reviewProfileChange()`, and `OffboardingController::finalize()`. Suspension, termination, resignation, or deactivation immediately sets `users.is_active = false` and revokes all Sanctum tokens; email/name/entity/department/staff ID changes propagate atomically while preserving account identity and preventing duplicates.
- **Files modified:** `backend/app/Services/EmployeeUserSyncService.php` (new), `backend/app/Http/Controllers/Api/EmployeeController.php`, `backend/app/Http/Controllers/Api/GovernanceController.php`, `backend/app/Http/Controllers/Api/OffboardingController.php`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseASecurityAndIntegrityTest::test_emp01_employee_user_sync_and_immediate_suspension_token_revocation` — **PASS**.
- **Deployment requirements:** Deploy PHP code and rebuild route/config caches.
- **Remaining limitations:** Legacy orphaned user accounts without matching email/identity link prior to deployment must be reconciled once via a staging inspection query before production rollout.

### EMP-02 — Secure Registration & Workspace Access Gate
- **Original behavior:** Public `POST /api/v1/auth/register` immediately issued a Sanctum token, auto-provisioned a `CGCC` employee record, and granted immediate access to `/api/v1/directory`, documents, leave, and claims for any external email address.
- **Corrected behavior:** Implemented environment-driven 4-tier registration policy in `config/auth.php` (`AUTH_REGISTRATION_MODE`, `AUTH_ALLOWED_REGISTRATION_DOMAINS`, `AUTH_ALLOW_PUBLIC_PENDING_QUEUE`, `AUTH_INVITE_TTL_HOURS`): (1) single-use HR `registration_invitations` token activates immediately with HR-prescribed entity/role; (2) pre-created HR employee email links and activates cleanly; (3) allowlisted corporate domain enters `pending_approval` (HTTP `202`, zero token issued); (4) unallowlisted emails either reject `403` or enter `pending_approval` depending on config. Added `EnsureActiveWorkspaceUser` middleware across the entire authenticated Sanctum route group blocking inactive/pending/rejected users (`403`), plus HR approval/rejection/invitation endpoints and frontend `202` handling.
- **Files modified:** `backend/config/auth.php`, `backend/.env.example`, `backend/app/Models/RegistrationInvitation.php` (new), `backend/app/Http/Middleware/EnsureActiveWorkspaceUser.php` (new), `backend/app/Models/User.php`, `backend/app/Http/Controllers/Api/AuthController.php`, `backend/routes/api.php`, `src/context/AuthContext.tsx`, `src/components/auth/AuthPage.tsx`.
- **Database changes:** `2026_12_28_000001_phase_a_security_and_payroll_integrity.php` (`users.registration_status`, `approved_by`, `approved_at`, `rejection_reason`; new `registration_invitations` table).
- **Test coverage & results:** `PhaseASecurityAndIntegrityTest::test_emp02_registration_gate_and_pending_users_cannot_access_workspace` + `AuthFlow.test.tsx` — **PASS**.
- **Deployment requirements:** Set `AUTH_ALLOWED_REGISTRATION_DOMAINS` (e.g. `citadel.ng,citadelglobal.org`) and `AUTH_REGISTRATION_MODE=hybrid` in production `.env`; run migration.
- **Remaining limitations:** Existing active production users default safely to `registration_status='active'`. Admin UI screen for managing pending registration queue can consume `GET /api/v1/auth/registrations/pending` (API is live and tested).

### EMP-03 — Canonical Entity Identity Resolution
- **Original behavior:** Codebase mixed canonical entity codes (`CGCC`, `CSOG`, `HOLDINGS`) and legacy prefixed IDs (`entity-cgcc`, `entity-csog`, `entity-holdings`). Over 12 query/write sites filtered with single-string `where('entity_id', ...)` causing silent zero-row results and cross-entity mismatches.
- **Corrected behavior:** Added `Entity::resolveStoredEntityId()` and strengthened `Entity::matchingEntityIds()`. Updated all 12+ repository, service, and controller query/write paths to match via `whereIn('entity_id', Entity::matchingEntityIds(...))` and persist the authoritative stored entity ID.
- **Files modified:** `backend/app/Models/Entity.php`, `backend/app/Repositories/EmployeeRepository.php`, `backend/app/Repositories/OrganizationRepository.php`, `backend/app/Http/Controllers/Api/DashboardController.php`, `backend/app/Http/Controllers/Api/OrganizationController.php`, `backend/app/Http/Controllers/Api/AttendanceController.php`, `backend/app/Http/Controllers/Api/TeamNoteController.php`, `backend/app/Http/Controllers/Api/EmployeeController.php`, `backend/app/Http/Controllers/Api/PayrollController.php`, `backend/app/Services/PayrollService.php`, `backend/app/Services/TaskProjectAccess.php`.
- **Database changes:** None required for runtime alias compatibility; optional staging normalization check documented in `DATABASE_MIGRATION_PLAN.md`.
- **Test coverage & results:** `PhaseASecurityAndIntegrityTest::test_emp03_and_pay05_alias_safe_entity_filtering_across_modules` — **PASS**.
- **Deployment requirements:** Standard backend deploy; no destructive data rewrite needed for compatibility.
- **Remaining limitations:** If new international entities are added with legacy alias mappings, register them in `Entity::ALIASES` or use canonical uppercase codes (e.g. `CITADEL-UK`, `CITADEL-GH`) from inception.

### PAY-01 — Eliminate Split-Brain Payroll Calculation
- **Original behavior:** Three independent payroll calculators existed (`PayrollService` flat `%` on basic, `App\Domain\Payroll\Engine\PayrollCalculator` progressive engine unused by UI, and client-side `statutoryCalculator.ts` reading `localStorage`). Monthly Preview, Pay Run Generation, Payslips, and Bank CSV did not reconcile.
- **Corrected behavior:** Consolidated `PayrollService::createPayrollItem()`, `PayrollService::getMonthlySummary()`, `PayrollController`, and `PayrollEngineController` onto a single authoritative server-side engine (`App\Domain\Payroll\Engine\PayrollCalculator`) using integer minor-unit `Money` arithmetic. Persists reconciled `snapshot_payload`, `tax_rule_code`, `tax_rule_hash`, `nhf_deduction`, `nsitf_contribution`, and `proration_factor` per `payroll_items` row. Updated `src/services/payrollStorage.ts` and `src/components/views/PayrollView.tsx` to hydrate from and persist statutory rule sets to `/api/v1/payroll/tax-rules`.
- **Files modified:** `backend/app/Services/PayrollService.php`, `backend/app/Services/PayrollTaxRuleService.php` (new), `backend/app/Models/PayrollTaxRuleSet.php` (new), `backend/app/Models/PayrollItem.php`, `backend/app/Http/Controllers/Api/PayrollController.php`, `backend/app/Http/Controllers/Api/PayrollEngineController.php`, `src/services/payrollStorage.ts`, `src/components/views/PayrollView.tsx`.
- **Database changes:** `2026_12_28_000002_phase_b_payroll_multi_country_and_exit_proration.php`.
- **Test coverage & results:** `PhaseBPayrollConsolidationTest`, `PayrollApiTest`, `PayrollEngineTest`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Run Phase B migration; verify active rule set (`NG-PITA-2020`) via Legal & Finance sign-off endpoint before production finalization.
- **Remaining limitations:** Offline/demo mode (`!isLaravelApiConfigured()`) retains `statutoryCalculator.ts` purely for disconnected preview demos; when connected to Laravel, server calculations are authoritative.

### PAY-02 — Multi-Country Payroll Foundation, Legal/Finance Verification & Currency-Aware Overtime
- **Original behavior:** Overtime query hardcoded `where('currency', 'NGN')`, silently dropping foreign-currency approved overtime. Entities lacked `country_code`, `currency`, `timezone`, and `tax_rule_set_code`. Statutory rule sets lacked Finance verification and could be finalized unverified.
- **Corrected behavior:** Added multi-country configuration columns to `entities` and employee-level overrides (`work_country`, `payroll_currency`, `tax_rule_set_code`) to `employees`. Created DB-backed `PayrollTaxRuleService` with deterministic SHA-256 `rule_hash`, automatic version bump + verification reset on edits, and Legal + Finance sign-off (`POST /api/v1/payroll/tax-rules/{code}/verify`). Blocked finalizing runs under unverified rule sets (`422`) unless explicitly authorized with an audited `allow_unverified_tax_rules` + `exception_reason`. Replaced NGN-only overtime filter with `resolvePeriodOvertime()` supporting native entity currency and auditable FX conversions (`fx_rate_to_payroll`, `converted_amount`) while flagging unconverted foreign overtime explicitly without summing 1:1.
- **Files modified:** `backend/app/Models/Entity.php`, `backend/app/Models/Employee.php`, `backend/app/Models/Overtime.php`, `backend/app/Models/PayrollTaxRuleSet.php`, `backend/app/Services/PayrollTaxRuleService.php`, `backend/app/Services/PayrollService.php`, `backend/app/Http/Controllers/Api/OrganizationController.php`, `backend/app/Http/Controllers/Api/PayrollController.php`, `backend/routes/api.php`.
- **Database changes:** `2026_12_28_000002_phase_b_payroll_multi_country_and_exit_proration.php`.
- **Test coverage & results:** `PhaseBPayrollConsolidationTest::test_pay02_db_tax_rules_verification_gate_and_multi_currency_overtime_fx` — **PASS**.
- **Deployment requirements:** Legal & Finance must review and verify `NG-PITA-2020` (and supply legally vetted statutory rules for any non-NG entity before payroll launch).
- **Remaining limitations:** Non-Nigerian tax brackets (e.g. UK, GH, US) are intentionally NOT fabricated in seed data; they must be uploaded and signed off via `/api/v1/payroll/tax-rules/{code}` once provided by Legal & Finance.

### PAY-03 — Mid-Period Exit Proration & Final Pay Inclusion
- **Original behavior:** `employees` lacked a `termination_date` column. `OffboardingController::finalize()` set `status='Resigned'`, causing `PayrollService` (filtering `status='Active'`) to pay departing employees `₦0` for their final partial month.
- **Corrected behavior:** Added `employees.termination_date`. `OffboardingController::finalize()` persists `termination_date = proposed_last_day` and creates an auditable `'termination'` `EmployeeProrationRecord`. `PayrollService::eligibleEmployeesQuery()` includes separated employees whose `termination_date` falls within `[period_start, period_end]` with exact working-day proration via `PayrollCalculator`, and excludes them automatically in all subsequent periods.
- **Files modified:** `backend/app/Http/Controllers/Api/OffboardingController.php`, `backend/app/Services/PayrollService.php`, `backend/app/Models/Employee.php`.
- **Database changes:** `2026_12_28_000002_phase_b_payroll_multi_country_and_exit_proration.php` (`employees.termination_date`).
- **Test coverage & results:** `PhaseBPayrollConsolidationTest::test_pay03_mid_period_offboarding_persists_termination_date_and_prorates_final_pay` — **PASS**.
- **Deployment requirements:** Run Phase B migration; backfill historical `termination_date` for already-resigned staff only if retroactive audit history is needed.
- **Remaining limitations:** Final-pay accrued annual leave encashment policy (whether unused annual leave is paid out upon exit) is pending HR/Finance policy decision.

### PAY-04 — Salary Assignment Integrity & Monthly Preview Parity
- **Original behavior:** `PayrollService::resolveSalaryAssignment()` silently fell back to `SalaryTemplate::where('is_active', true)->first()`, risking wrong pay grades for unassigned staff. `getMonthlySummary()` omitted unpaid leave days and deductions.
- **Corrected behavior:** Removed arbitrary template fallback. `generatePayrollRun()` pre-validates every eligible employee before creating any `PayrollRun` row, returning HTTP `422` listing every employee in `missing_assignments` with zero partial runs created. `getMonthlySummary()` now delegates to the same `calculateEmployeeSnapshot()` pipeline, returning exact `unpaidLeaveDays`, `unpaidLeaveDeduction`, `prorationFactor`, `estimatedGross`, and `estimatedNet`.
- **Files modified:** `backend/app/Services/PayrollService.php`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseASecurityAndIntegrityTest::test_pay04_missing_salary_assignment_rejects_run_with_422_and_zero_partial_run`, `PhaseBPayrollConsolidationTest::test_pay01_and_pay04_monthly_preview_reconciles_with_generated_payroll_run` — **PASS**.
- **Deployment requirements:** Ensure all active employees in an entity have an active `EmployeeSalaryAssignment` before generating that entity's pay run.
- **Remaining limitations:** None.

### PAY-05 — Entity-Scoped Payroll Runs, Maker-Checker Approval & Auditable Adjustment Runs
- **Original behavior:** `payroll_runs` had a global unique index on `(pay_frequency, period_start, period_end)` preventing separate entity runs and adjustment runs; the creator could finalize their own payroll run directly from `draft` with no Finance approval step.
- **Corrected behavior:** Dropped `payroll_run_period_unique` and added composite index `payroll_run_period_entity_type_idx`. Added full maker-checker lifecycle: `POST /payroll/runs/{run}/submit` (HR), `POST /payroll/runs/{run}/approve` (distinct reviewer — `403` on creator/submitter self-approval), `POST /payroll/runs/{run}/reject`, `POST /payroll/runs/{run}/finalize` (requires `approved`, blocks creator/submitter self-finalization, locks run immutably), and `POST /payroll/runs/{run}/adjustments` (creates linked auditable `run_type='adjustment'` child run instead of mutating finalized numbers).
- **Files modified:** `backend/app/Models/PayrollRun.php`, `backend/app/Services/PayrollService.php`, `backend/app/Http/Controllers/Api/PayrollController.php`, `backend/routes/api.php`, `src/services/interfaces.ts`, `src/services/laravelAdapter.ts`, `src/types/payroll.ts`.
- **Database changes:** `2026_12_28_000001_phase_a_security_and_payroll_integrity.php`.
- **Test coverage & results:** `PhaseASecurityAndIntegrityTest`, `PayrollApiTest`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Ensure at least two distinct authorized users (HR preparer and Finance/second HR approver) exist in production so maker-checker approval is unblocked.
- **Remaining limitations:** Dedicated `FINANCE_APPROVER` role alias is supported in `RoleAuthorization`; confirm exact production Finance user account assignments prior to next pay cycle.

### LVE-01 — Single Authoritative Working-Day Calculator
- **Original behavior:** Leave deducted calendar days including weekends/holidays, Attendance sync skipped weekends/holidays, and Payroll unpaid leave counted calendar days ignoring holidays—yielding three conflicting day counts for the same leave request.
- **Corrected behavior:** Created `WorkingDayCalculator` as the single source of truth supporting entity-configured `weekend_days` (e.g. Fri/Sat vs Sat/Sun), entity/country/regional approved holidays, and `count_calendar_days` for statutory calendar-day leave (e.g. Maternity). Wired across `LeaveWorkflowService`, `PayrollService`, and `Holiday::approvedHolidayDateSet()`.
- **Files modified:** `backend/app/Services/WorkingDayCalculator.php` (new), `backend/app/Services/LeaveWorkflowService.php`, `backend/app/Services/PayrollService.php`, `backend/app/Models/Holiday.php`, `backend/app/Http/Controllers/Api/HolidayController.php`, `src/services/laravelAdapter.ts`.
- **Database changes:** `2026_12_28_000002` (`entities.weekend_days`), `2026_12_28_000003` (`holidays.entity_id`, `holidays.country_code`, `leave_policies.count_calendar_days`).
- **Test coverage & results:** `PhaseCLeaveConsolidationTest::test_lve01_shared_working_day_calculator_handles_country_weekends_holidays_and_payroll_consistency` — **PASS**.
- **Deployment requirements:** Seed/approve entity and country public holidays in `holidays` table and verify `entities.weekend_days` for any non-Mon–Fri entity.
- **Remaining limitations:** Half-day leave fractional increments (0.5 days) are not yet enabled in the UI; working-day calculator operates on whole chargeable dates.

### LVE-02 — Controlled Cancellation of Approved Leave
- **Original behavior:** `LeaveWorkflowService::transition()` rejected cancelling `Approved` leave with `409`, leaving balance-refund and `On Leave` attendance cleanup dead code.
- **Corrected behavior:** Enabled controlled `Approved -> Cancelled` transitions: employees may cancel future approved leave before `start_date` when outside a finalized payroll period; HR/Admin may cancel before payroll lock or with audited `overridePayrollLock=true` + justification comments. Refunds `used_days` atomically under `lockForUpdate()`, cleans up generated `Leave_Approval` attendance rows, and blocks duplicate refunds with `409`.
- **Files modified:** `backend/app/Services/LeaveWorkflowService.php`, `backend/app/Http/Controllers/Api/LeaveController.php`, `src/services/interfaces.ts`, `src/services/laravelAdapter.ts`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseASecurityAndIntegrityTest::test_lve02_approved_leave_cancellation_refunds_balance_cleans_attendance_and_respects_payroll_lock` — **PASS**.
- **Deployment requirements:** Standard backend/frontend deploy.
- **Remaining limitations:** When HR overrides cancellation of leave inside an already finalized payroll run, HR/Finance must manually issue a payroll adjustment run (`POST /payroll/runs/{run}/adjustments`) if pay needs adjustment.

### LVE-03 — Database-Driven Leave Policies & Real Private Document Attachments
- **Original behavior:** Frontend hardcoded CGCC Sheet 7 rules (blocking probation on 5 types, 21-day cap) while backend allowed 24 days and blocked only Annual Leave; leave attachments were faked by appending `[Attachment: filename]` to `reason`.
- **Corrected behavior:** Extended `leave_policies` with `entity_id`, `country_code`, `requires_confirmed`, `min_service_months`, `requires_attachment`, `approval_route`, `count_calendar_days`, `effective_from`, `effective_to`. Implemented precedence resolution (`Entity+Country -> Entity -> Country -> Global`) in `LeaveRepository::resolveEffectivePolicy()` and exposed `effectivePolicy` on `GET /api/v1/leave/categories` plus `POST /api/v1/leave/policies`. Implemented real multipart file upload to private `local` storage (`leave-attachments/`) with authorized download (`GET /api/v1/leave-requests/{id}/attachment`) and updated `LeaveManagementView.tsx` + `LaravelLeaveRepository` to consume server policies and upload real `File` objects.
- **Files modified:** `backend/app/Models/LeavePolicy.php`, `backend/app/Models/LeaveRequest.php`, `backend/app/Repositories/LeaveRepository.php`, `backend/app/Services/LeaveWorkflowService.php`, `backend/app/Http/Controllers/Api/LeaveController.php`, `backend/routes/api.php`, `src/types/leave.ts`, `src/services/laravelAdapter.ts`, `src/components/views/LeaveManagementView.tsx`.
- **Database changes:** `2026_12_28_000003_phase_c_leave_policies_and_attachments.php`.
- **Test coverage & results:** `PhaseCLeaveConsolidationTest::test_lve03_db_driven_entity_leave_policies_and_private_multipart_attachment_upload`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Run Phase C migration; confirm HR entity-specific leave policies (e.g. CGCC 21 vs 24 Annual Leave days) via `POST /api/v1/leave/policies`.
- **Remaining limitations:** Private attachment storage uses Laravel `local` disk (`storage/app/private/leave-attachments`); ensure cPanel backups include `storage/app`.

### LVE-04 — Authoritative Reviewing Manager Display
- **Original behavior:** Leave application modal allowed picking any Reviewing Manager from a dropdown and showed that name in the success toast, even though the backend silently ignored it and routed to `employee->manager_id`.
- **Corrected behavior:** Made the Reviewing Manager display read-only reflecting the employee's authoritative line manager (or direct HR routing when no line manager is assigned) and updated confirmation toast to display the actual server-returned `created.managerName` / `approvalStage`.
- **Files modified:** `src/components/views/LeaveManagementView.tsx`.
- **Database changes:** None.
- **Test coverage & results:** Verified in `LeaveManagementView` and `Phase1And2Workflows.test.tsx` + `PhaseCLeaveConsolidationTest` — **PASS**.
- **Deployment requirements:** Frontend deploy.
- **Remaining limitations:** Formal temporary approval delegation (e.g. out-of-office acting manager) is not yet modeled and should be scoped as a future feature if HR requires it.

### REC-01 — Unified Hiring Provisioning Pathway
- **Original behavior:** Converting an ATS candidate to `Hired` hardcoded `'CGCC-HIRE-XXXX'` for every entity, skipped `User` account/invitation creation, skipped `EmployeeLeaveBalance` initialization, picked an arbitrary global onboarding template, and left `requiredDocuments: []` and `orientationItems: []` empty.
- **Corrected behavior:** Implemented transactional `EmployeeProvisioningService::provisionFromCandidateHire()` generating entity-specific `{ENTITY_SHORT_CODE}-HIRE-XXXX` staff IDs, matching entity/category onboarding templates, seeding entity/country leave balances, issuing a single-use `RegistrationInvitation`, populating all 7 mandatory compliance documents, 4 orientation items, explicit Employee self-service tasks, stable `teamRosterIds`, and entity-specific `probation_months`.
- **Files modified:** `backend/app/Services/EmployeeProvisioningService.php`, `backend/app/Http/Controllers/Api/RecruitmentPipelineController.php`.
- **Database changes:** `2026_12_28_000004` (`onboarding_journeys` probation columns).
- **Test coverage & results:** `PhaseDRecruitmentOnboardingTest::test_rec01_unified_candidate_hire_provisions_entity_staff_id_balances_invite_and_full_onboarding` — **PASS**.
- **Deployment requirements:** Run Phase D migration; ensure each entity has a `short_code` and `probation_months` configured.
- **Remaining limitations:** Hiring provisions a `RegistrationInvitation` rather than a cleartext password; if SendByte SMTP is not configured in a non-production environment, HR copies the invitation link/token from the response.

### REC-02 — Scoped Recruitment RBAC
- **Original behavior:** All recruitment endpoints restricted access exclusively to `HR_STAFF`/`ADMIN`, blocking assigned Hiring Managers, Interviewers, Department Heads, and Business Heads (`403`).
- **Corrected behavior:** Implemented scoped `authorizeRecruitmentAccess()` and scoped query filters across vacancies, candidates, and interviews for HR/Admin (all), Business Heads (own entity), Department Heads (own department), assigned Hiring Managers (assigned vacancies), and assigned Interviewers (assigned candidates), while denying unrelated cross-department/cross-entity access and unassigned plain Managers (`403`), and keeping `Job Offered` / `Hired` strictly HR/Admin-only. Updated `src/utils/rbac.ts` to expose `recruitment` module navigation to leadership roles (`MANAGER`, `DEPARTMENT_HEAD`, `BUSINESS_HEAD`).
- **Files modified:** `backend/app/Http/Controllers/Api/RecruitmentPipelineController.php`, `src/utils/rbac.ts`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseDRecruitmentOnboardingTest::test_rec02_scoped_recruitment_rbac_for_hiring_manager_dept_head_and_cross_entity_denial`, `HierarchyAndTwoStageLeaveTest`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Deploy backend and frontend together.
- **Remaining limitations:** None.

### REC-03 — Recruitment SOP Enforcement (Approved Requisition & Two-Stage Interviews)
- **Original behavior:** Active vacancies could be published from Draft/Pending/Rejected requisitions, and candidates could be moved directly to `Interview Passed` or `Job Offered` without passing Stage 1 & Stage 2 interviews.
- **Corrected behavior:** Enforced approved manpower requisition gate (`Approved`/`Open`/`Interviewing`) on vacancy publication (with optional audited executive waiver for HR/Admin). Added `interview_stage` (1 = Physical Technical, 2 = Virtual Competency) and `interview_mode` to `candidate_interviews`, blocking `Interview Passed` / `Job Offered` until both Stage 1 and Stage 2 are recorded `Passed`.
- **Files modified:** `backend/app/Http/Controllers/Api/RecruitmentPipelineController.php`, `backend/app/Models/CandidateInterview.php`, `backend/app/Models/JobVacancy.php`, `src/services/laravelAdapter.ts`, `src/types/enterpriseParity.ts`.
- **Database changes:** `2026_12_28_000004_phase_d_recruitment_and_onboarding.php`.
- **Test coverage & results:** `PhaseDRecruitmentOnboardingTest::test_rec03_and_rec04_requisition_gate_two_stage_interviews_and_timezone_backfill`, `OrangeHrmEnterpriseParityTest` — **PASS**.
- **Deployment requirements:** Run Phase D migration.
- **Remaining limitations:** Existing in-flight production candidates already in `Interview Scheduled` prior to migration will need Stage 1 and Stage 2 recorded (or backfilled with `isHistorical: true`) before advancing to `Job Offered`.

### REC-04 — Timezone-Aware Interview Date Validation & Failing Test Resolution
- **Original behavior:** Hardcoded `after_or_equal:today` used server UTC date regardless of entity timezone and broke historical backfills; `OrangeHrmEnterpriseParityTest:439` failed due to hardcoded `'2026-12-10'`.
- **Corrected behavior:** Evaluated interview dates against the vacancy entity's configured `timezone` (`Carbon::now($entityTimezone)->toDateString()`), added explicit `isHistorical` boolean flag for recording completed/backfilled interviews, and updated `OrangeHrmEnterpriseParityTest` to use dynamic dates and two-stage interview progression.
- **Files modified:** `backend/app/Http/Controllers/Api/RecruitmentPipelineController.php`, `backend/tests/Feature/OrangeHrmEnterpriseParityTest.php`.
- **Database changes:** `2026_12_28_000004` (`candidate_interviews.is_historical`).
- **Test coverage & results:** `OrangeHrmEnterpriseParityTest` (100% PASS) + `PhaseDRecruitmentOnboardingTest` — **PASS**.
- **Deployment requirements:** Run Phase D migration.
- **Remaining limitations:** None.

### ONB-01 — Explicit Day-90 Probation Confirmation Workflow
- **Original behavior:** Completing an onboarding journey marked the journey `Completed` but left `employees.contract_status` stuck permanently in `'Probation'` with no `confirmation_date` or HR confirmation decision.
- **Corrected behavior:** `TalentController::completeJourney()` transitions `probation_status = 'pending_confirmation'` and queues an auditable `PENDING_HR_APPROVAL` `CONFIRMATION` governance lifecycle event (never silently auto-confirming). Added `POST /api/v1/onboarding-journeys/{journey}/probation-decision` supporting `CONFIRM` (sets `contract_status='Permanent'`, records `confirmation_date`, unlocks confirmed leave eligibility, audits event), `EXTEND` (extends `probation_end_date`), and `REJECT` (records rejection & triggers sync/deactivation review). Probation duration reads `entities.probation_months`.
- **Files modified:** `backend/app/Http/Controllers/Api/TalentController.php`, `backend/app/Models/OnboardingJourney.php`, `backend/routes/api.php`, `src/services/interfaces.ts`, `src/services/laravelAdapter.ts`, `src/types/talent.ts`.
- **Database changes:** `2026_12_28_000002` (`entities.probation_months`), `2026_12_28_000004` (`onboarding_journeys` probation fields).
- **Test coverage & results:** `PhaseDRecruitmentOnboardingTest::test_onb01_day90_probation_confirmation_and_extension_workflow`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Run Phase B and Phase D migrations; confirm per-entity `probation_months` (3 vs 6 months).
- **Remaining limitations:** Dedicated confirmation decision modal in the Onboarding UI can be wired directly to `talentRepository.decideProbation()` (adapter method and backend API are complete and tested).

### ONB-02 — Accurate Onboarding Reminder Routing & SendByte Email Delivery
- **Original behavior:** Reminders dropped specific IT/Finance/Buddy owners, fell back to generic `HR_STAFF` in-app alerts, and never dispatched transactional email notifications.
- **Corrected behavior:** Persisted stable `teamRosterIds` (`managerUserId`, `pccmUserId`, `itLeadUserId`, `financeLeadUserId`, `mentorBuddyUserId`) alongside display names in `team_roster_json`. Rewrote `resolveOnboardingTaskOwner()` to resolve stable IDs first (with audited fallback to name/role lookup) and `dispatchTaskReminderNotification()` to deliver both targeted in-app `SystemNotification` rows and transactional email via `SendByteEmailService`.
- **Files modified:** `backend/app/Http/Controllers/Api/TalentController.php`, `backend/app/Services/EmployeeProvisioningService.php`.
- **Database changes:** None (stored inside existing `team_roster_json` payload).
- **Test coverage & results:** `PhaseDRecruitmentOnboardingTest::test_onb02_and_onb03_reminder_routing_and_employee_self_service_boundaries` — **PASS**.
- **Deployment requirements:** Requires valid `SENDBYTE_API_KEY` and verified `MAIL_FROM_ADDRESS` in production `.env` for live email delivery.
- **Remaining limitations:** Existing pre-remediation onboarding journeys without `teamRosterIds` fall back gracefully to name matching until updated.

### ONB-03 — Employee Onboarding Self-Service Boundaries
- **Original behavior:** Employee onboarding dashboard allowed employees to click checkboxes for IT, Finance, Manager, and PCCM tasks (triggering `403` errors) and permitted orientation toggles.
- **Corrected behavior:** Separated explicit Employee self-service tasks (handbook acknowledgement, bio-data completion, personal document submission) from departmental tasks. Backend enforces `403` on non-employee tasks and `updateOrientation()` for `EMPLOYEE` role; `EmployeeDashboard.tsx` renders IT/Finance/Manager/PCCM tasks as read-only progress indicators while keeping Employee-assigned tasks interactive.
- **Files modified:** `backend/app/Http/Controllers/Api/TalentController.php`, `backend/app/Services/EmployeeProvisioningService.php`, `src/components/views/dashboard/EmployeeDashboard.tsx`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseDRecruitmentOnboardingTest::test_onb02_and_onb03_reminder_routing_and_employee_self_service_boundaries` — **PASS**.
- **Deployment requirements:** Deploy backend and frontend together.
- **Remaining limitations:** None.

### PERF-01 — Self-Reflection Immutability & Return for Calibration
- **Original behavior:** `PerformanceController::evaluateReview()` accepted and overwrote `employeeComments`, allowing managers to erase employee self-reflections; there was no workflow to return an `EVALUATED` appraisal to `IN_PROGRESS` for calibration.
- **Corrected behavior:** Stripped `employeeComments` from `evaluateReview()` (only `submitSelfReflection()` by the employee themselves can write `employee_comments`, and only before `EVALUATED`/`APPROVED` lock). Added `POST /api/v1/performance/reviews/{review}/return-for-calibration` for HR/Admin with mandatory calibration `reason`, optimistic concurrency `version` check, preserved `employee_comments`, and audit logging.
- **Files modified:** `backend/app/Http/Controllers/Api/PerformanceController.php`, `backend/routes/api.php`, `src/services/interfaces.ts`, `src/services/laravelAdapter.ts`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseEPerformanceAndContractTest::test_perf01_self_reflection_immutability_and_return_for_calibration`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Standard deploy.
- **Remaining limitations:** None.

### PERF-02 — Weighted Score Normalization Consistency
- **Original behavior:** Backend normalized ratings to a `0..5` canonical scale while `PerformanceView.tsx` averaged raw values, causing frontend preview mismatch on `0..100` KPI scales, and displayed the client-computed estimate in the success toast.
- **Corrected behavior:** Implemented matching `normalizeRatingToCanonicalFive()` formula in `PerformanceView.tsx` supporting KPI scales up to `100`, and updated confirmation toast to render the exact server-returned `savedReview.finalRating`.
- **Files modified:** `src/components/views/PerformanceView.tsx`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseEPerformanceAndContractTest::test_perf02_weighted_score_normalization_supports_100_point_kpi_scales`, `LifecycleViews.test.tsx` — **PASS**.
- **Deployment requirements:** Frontend deploy.
- **Remaining limitations:** None.

### PERF-03 — Training Self-Enrollment Requests & HR-Gated Appraisal Lifecycle Link
- **Original behavior:** Employees and managers received `403` when requesting training enrollment, and approved appraisals had no structured link to promotion/bonus/confirmation recommendations.
- **Corrected behavior:** Enabled Employee self-enrollment and Manager direct-report nomination (`POST /api/v1/training/sessions/{session}/enroll`) landing in `'Pending Approval'` until HR/Admin approves/rejects via `PATCH /api/v1/training/enrollments/{enrollment}`; scoped `GET /api/v1/training/sessions` visibility. Added `POST /api/v1/performance/reviews/{review}/recommend-action` allowing HR/Managers on `APPROVED` reviews to submit an auditable `PENDING_HR_APPROVAL` lifecycle recommendation (`PROMOTION`, `CONFIRMATION`, `SALARY_REVIEW`, `BONUS_RECOMMENDATION`) without ever auto-mutating compensation.
- **Files modified:** `backend/app/Http/Controllers/Api/TrainingController.php`, `backend/app/Http/Controllers/Api/PerformanceController.php`, `backend/routes/api.php`, `src/services/interfaces.ts`, `src/services/laravelAdapter.ts`, `src/types/enterpriseParity.ts`.
- **Database changes:** None.
- **Test coverage & results:** `PhaseEPerformanceAndContractTest::test_perf03_training_enrollment_requests_and_hr_gated_appraisal_recommendations`, `remediationContracts.test.ts` — **PASS**.
- **Deployment requirements:** Standard deploy.
- **Remaining limitations:** Compensation changes from an approved appraisal recommendation still require explicit HR/Finance execution via Salary Assignments or Payroll Bonuses by design (preventing unapproved pay drift).
