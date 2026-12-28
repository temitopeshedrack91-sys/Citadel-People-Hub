# Citadel People Hub — Security Remediation Report

**Audit Baseline:** Commit `d145915`  
**Scope:** Authentication, Registration, Token Revocation, RBAC, Segregation of Duties, Data Isolation, and Secret Hygiene.

---

## 1. Security Vulnerabilities Remediated

### SEC-01 / EMP-01: Stale 30-Day Session Tokens After Employee Suspension or Termination
- **Risk:** Critical. Combined with 30-day Remember Device tokens (`AuthController::REMEMBER_DAYS = 30`), suspending or terminating an employee through Governance left their Sanctum tokens valid for up to a month.
- **Remediation:** `EmployeeUserSyncService::handleStatusTransition()` runs atomically inside the database transaction of `GovernanceController::approveLifecycleEvent()`, `EmployeeController::update()`/`destroy()`, and `OffboardingController::finalize()`. It sets `users.is_active = false` and revokes all Sanctum `PersonalAccessToken` rows immediately. Additionally, `EnsureActiveWorkspaceUser` middleware enforces `is_active === true` on every authenticated API request so even cached sessions fail closed with HTTP `403`.
- **Verification:** `PhaseASecurityAndIntegrityTest::test_emp01_employee_user_sync_and_immediate_suspension_token_revocation` confirms an immediately revoked token receives `401`/`403` on the very next request.

### SEC-02 / EMP-02: Unauthenticated Public Signup Bypassing HR Access Controls
- **Risk:** Critical. Any external person on the internet could self-register at `/api/v1/auth/register`, receive a valid Sanctum token, be provisioned into `CGCC`, and enumerate `/api/v1/directory`, company documents, and internal workflows.
- **Remediation:** Implemented configurable registration guard (`config/auth.php` -> `registration`):
  - Single-use SHA-256 hashed `registration_invitations` tokens for HR-invited staff.
  - Pre-created HR employee matching for existing roster onboarding.
  - Corporate domain allowlist (`AUTH_ALLOWED_REGISTRATION_DOMAINS`) routed to `pending_approval` (HTTP `202`, zero token minted).
  - Unallowlisted public signups rejected (`403`) or held in HR approval queue depending on `AUTH_REGISTRATION_MODE` / `AUTH_ALLOW_PUBLIC_PENDING_QUEUE`.
  - `EnsureActiveWorkspaceUser` blocks `pending_approval` and `rejected` users from all protected `/api/v1/*` routes.
- **Verification:** `PhaseASecurityAndIntegrityTest::test_emp02_registration_gate_and_pending_users_cannot_access_workspace`.

### SEC-03 / PAY-05: Missing Segregation of Duties (Self-Approval of Payroll Finalization)
- **Risk:** High (Financial fraud / internal control failure). A single HR account could create, edit, and finalize a payroll run without a second reviewer.
- **Remediation:** Enforced server-side maker-checker separation in `PayrollService` & `PayrollController`: `created_by` and `submitted_by` receive HTTP `403` if attempting to call `/approve` or `/finalize` on their own run. Finalized runs are locked immutably; post-finalization edits must flow through audited child adjustment runs.
- **Verification:** `PhaseASecurityAndIntegrityTest`, `PayrollApiTest` (explicit `403` self-approve and self-finalize assertions).

### SEC-04 / REC-02 & ONB-03: Privilege Boundaries in Recruitment & Onboarding
- **Risk:** High/Medium. Recruitment lacked department/entity/interviewer scoping, while employees could attempt mutations on IT/Finance/Manager onboarding tasks and orientation checklists.
- **Remediation:** Enforced strict scoped recruitment access (Business Head -> own entity, Department Head -> own department, Hiring Manager -> assigned vacancies, Interviewer -> assigned candidates, Offer/Hire -> HR/Admin only; cross-entity/cross-department access denied `403`). Blocked `EMPLOYEE` role on non-employee onboarding tasks and orientation items (`403`) and hardened `EmployeeDashboard.tsx`.
- **Verification:** `PhaseDRecruitmentOnboardingTest`, `HierarchyAndTwoStageLeaveTest`, `remediationContracts.test.ts`.

### SEC-05 / LVE-03: Private Medical & Leave Attachment Access Control
- **Risk:** Medium. Storing leave documents in public webroot or faking filenames in text fields exposes sensitive medical/bereavement documentation.
- **Remediation:** Leave attachments store exclusively on Laravel's private `local` disk (`storage/app/private/leave-attachments/`), validated by MIME/size (`pdf,jpg,jpeg,png,doc,docx`, max 5MB), and served only through authenticated, owner/manager/HR-authorized `GET /api/v1/leave-requests/{id}/attachment`.
- **Verification:** `PhaseCLeaveConsolidationTest::test_lve03_db_driven_entity_leave_policies_and_private_multipart_attachment_upload`.

### SEC-06 / PERF-01: Integrity of Employee Appraisal Self-Reflections
- **Risk:** Medium (HR compliance & dispute evidence tampering). Evaluators could overwrite `employee_comments` during manager evaluation.
- **Remediation:** Stripped `employeeComments` from `PerformanceController::evaluateReview()`; enforced employee-only write ownership before `EVALUATED`/`APPROVED` lock and audit-logged HR calibration returns.
- **Verification:** `PhaseEPerformanceAndContractTest::test_perf01_self_reflection_immutability_and_return_for_calibration`.

---

## 2. Preserved Security Foundations Verified Intact
- Row-level database locking (`lockForUpdate()`) on leave balances, payroll runs, and offboarding clearance.
- Optimistic concurrency `version` conflict checks (`409 Conflict`) on onboarding, performance reviews, and offboarding.
- Anti-self-approval protections on leave, claims, and governance approvals.
- Hierarchy cycle detection and ancestor authorization checks.
- Separation of public `/api/v1/directory` (non-sensitive work profile) from `/api/v1/employees` (private HR/bank/pension data).
- SendByte SMTP secret redaction and zero hardcoded secrets (`backend/.env` untouched and excluded from git; only `backend/.env.example` documents new env keys).
