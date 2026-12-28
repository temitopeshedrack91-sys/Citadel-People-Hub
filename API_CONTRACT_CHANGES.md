# Citadel People Hub — API Contract Changes

All changes are **additive and backward-compatible** for existing response shapes while tightening security, authorization, and financial integrity.

---

## 1. Authentication & Registration (`EMP-02`)

| Endpoint | Method | Change Type | Contract Summary |
|---|---|---|---|
| `/api/v1/auth/register` | `POST` | Hardened | Accepts optional `inviteToken`. Returns `201` with bearer token ONLY for valid single-use HR invitation or pre-created HR employee email. Returns **`202 Accepted`** with `{ status: "pending_approval", requiresApproval: true }` (no token) when HR approval is required, or `403` when domain is rejected. |
| `/api/v1/auth/registrations/pending` | `GET` | New (HR/Admin) | Lists users with `registration_status='pending_approval'`. |
| `/api/v1/auth/registrations/{user}/approve` | `POST` | New (HR/Admin) | Activates pending user (`registration_status='active'`, `is_active=true`), provisions employee record via `EmployeeProvisioningService`, writes audit log. |
| `/api/v1/auth/registrations/{user}/reject` | `POST` | New (HR/Admin) | Rejects pending user (`registration_status='rejected'`, `is_active=false`, optional `reason`), revokes any tokens. |
| `/api/v1/auth/invitations` | `POST` | New (HR/Admin) | Creates single-use `RegistrationInvitation` (`email`, `entityId`, `departmentId`, `role`, `jobTitle`, `expiresInHours`) and returns `inviteToken` (hashed in DB via SHA-256). |
| All `/api/v1/*` Sanctum routes | `*` | Hardened | `EnsureActiveWorkspaceUser` middleware enforces `403` whenever `is_active=false` or `registration_status !== 'active'`, revoking any token present. |

## 2. Payroll & Statutory Rule Sets (`PAY-01`–`PAY-05`)

| Endpoint | Method | Change Type | Contract Summary |
|---|---|---|---|
| `/api/v1/payroll/runs` | `POST` | Hardened | Pre-validates salary assignments for every eligible employee (including mid-period `termination_date` exits); returns `422` with `missing_assignments[]` and creates zero partial runs if any employee lacks a structure. Computes all items via authoritative `PayrollCalculator` and persists `snapshot_payload`, `tax_rule_code`, `tax_rule_hash`, `nhf_deduction`, `nsitf_contribution`, `proration_factor`. Supports optional `fx_rates` map for foreign overtime. |
| `/api/v1/payroll/monthly-summary` | `GET` | Extended | Now computed via the same `PayrollCalculator` snapshot pipeline; returns `unpaidLeaveDays`, `unpaidLeaveDeduction`, `prorationFactor`, `estimatedGross`, `estimatedNet`, `currency`, `foreignOvertimePendingFx`. |
| `/api/v1/payroll/runs/{run}/submit` | `POST` | New (HR/Admin) | Moves `draft` -> `submitted`, recording `submitted_by` and `submitted_at`. |
| `/api/v1/payroll/runs/{run}/approve` | `POST` | New (Approver) | Moves `submitted` -> `approved`. Strictly returns **`403`** if actor is `created_by` or `submitted_by` (maker-checker). |
| `/api/v1/payroll/runs/{run}/reject` | `POST` | New (Approver) | Moves `submitted`/`approved` -> `rejected` with mandatory `reason` (allows creator to revise). |
| `/api/v1/payroll/runs/{run}/finalize` | `POST` | Hardened | Requires `status='approved'`; strictly returns **`403`** on creator/submitter self-finalization; returns **`422`** if tax rule set is not verified by both Legal & Finance unless `allow_unverified_tax_rules=true` and `exception_reason` are provided (audited). |
| `/api/v1/payroll/runs/{run}/adjustments` | `POST` | New (HR/Admin) | Creates an auditable child adjustment run (`run_type='adjustment'`, `parent_run_id`) against a finalized/paid run without mutating finalized rows. |
| `/api/v1/payroll/tax-rules` | `GET` | New (HR/Admin) | Lists DB-backed `payroll_tax_rule_sets` with `rules_payload`, `rule_hash`, `verified_by_legal`, `verified_by_finance`, `is_fully_verified`, `version`. |
| `/api/v1/payroll/tax-rules/{code}` | `PUT` | New (HR/Admin) | Upserts statutory tax rule set in DB (`minimum_tax_rate`, `brackets`, `statutory_rules`, `relief_strategy`, `relief_params`), bumps `version`, recalculates SHA-256 `rule_hash`, resets Legal/Finance verification flags. |
| `/api/v1/payroll/tax-rules/{code}/verify` | `POST` | New (HR/Admin) | Records `role: "legal" | "finance"` verification sign-off and audit entry. |

## 3. Leave Management & Holidays (`LVE-01`–`LVE-04`)

| Endpoint | Method | Change Type | Contract Summary |
|---|---|---|---|
| `/api/v1/leave/categories` | `GET` | Extended | Includes resolved `effectivePolicy` (`entitlementDays`, `requiresConfirmed`, `minServiceMonths`, `requiresAttachment`, `approvalRoute`, `countCalendarDays`, `policyScope`) for the authenticated employee's entity & country. |
| `/api/v1/leave/policies` | `POST` | New (HR/Admin) | Upserts entity/country/global DB-driven leave policy overrides. |
| `/api/v1/leave-requests` | `POST` | Extended | Accepts `multipart/form-data` with real `attachment` file (PDF/JPG/PNG/DOC/DOCX up to 5MB stored on private `local` disk); enforces DB-driven `requires_confirmed`, `min_service_months`, `requires_attachment`, `WorkingDayCalculator` day counts, and returns authoritative `managerName` & `approvalStage`. |
| `/api/v1/leave-requests/{leaveRequest}/attachment` | `GET` | New (Auth) | Streams private leave attachment after checking owner/manager/HR authorization. |
| `/api/v1/leave-requests/{leaveRequest}/status` | `PATCH` | Extended | Allows `Approved -> Cancelled` with atomic balance refund and `Leave_Approval` attendance cleanup; accepts `overridePayrollLock: true` (HR/Admin + audit comments) when overlapping finalized payroll; returns `409` on duplicate cancellation. |
| `/api/v1/holidays` | `POST` | Extended | Accepts optional `entityId` and `countryCode` for scoped public holiday calendars. |

## 4. Recruitment & Onboarding (`REC-01`–`REC-04`, `ONB-01`–`ONB-03`)

| Endpoint | Method | Change Type | Contract Summary |
|---|---|---|---|
| `/api/v1/recruitment/vacancies` | `POST` | Hardened | Requires an approved manpower requisition (`requisitionId`) unless HR/Admin supplies `executiveWaiverReason`. |
| `/api/v1/recruitment/vacancies`, `/candidates`, `/interviews` | `GET/POST/PATCH` | Scoped RBAC | Accessible to HR/Admin, Business Heads (entity-scoped), Department Heads (department-scoped), assigned Hiring Managers, and assigned Interviewers. Offer & Hire remain strictly HR/Admin-only. |
| `/api/v1/recruitment/candidates/{candidate}/interviews` | `POST` | Extended | Accepts `interviewStage` (`1` or `2`), `interviewMode`, and `isHistorical` (boolean backfill flag); validates dates against the vacancy entity's `timezone`. |
| `/api/v1/recruitment/candidates/{candidate}/status` | `PATCH` | Hardened | Blocks `Interview Passed` / `Job Offered` until both Stage 1 and Stage 2 interviews are `Passed`; `Hired` provisions unified employee, entity staff ID, leave balances, invite token, and full onboarding pack. |
| `/api/v1/onboarding-journeys/{journey}/complete` | `POST` | Extended | Marks journey `Completed`, sets `probation_status='pending_confirmation'`, and queues a `PENDING_HR_APPROVAL` `CONFIRMATION` governance event. |
| `/api/v1/onboarding-journeys/{journey}/probation-decision` | `POST` | New (HR/Admin) | Executes `decision: "CONFIRM" | "EXTEND" | "REJECT"` with `notes`, optional `extendDays`, and optimistic `version` check. |
| `/api/v1/onboarding-journeys/{journey}/orientation/{itemId}` | `PATCH` | Hardened | Returns `403` for `EMPLOYEE` role (HR/Manager/Mentor operational checklist). |

## 5. Performance & Training (`PERF-01`–`PERF-03`)

| Endpoint | Method | Change Type | Contract Summary |
|---|---|---|---|
| `/api/v1/performance/reviews/{review}/evaluate` | `POST` | Hardened | Ignores/strips `employeeComments` so evaluators can never overwrite employee self-reflection. Normalizes KPI scales up to `100` onto canonical `0..5`. |
| `/api/v1/performance/reviews/{review}/self-reflection` | `POST` | Hardened | Locked (`422`/`409`) once review reaches `EVALUATED` or `APPROVED`. |
| `/api/v1/performance/reviews/{review}/return-for-calibration` | `POST` | New (HR/Admin) | Returns `EVALUATED` review to `IN_PROGRESS` with mandatory `reason`, `version` check, preserved `employee_comments`, and audit log. |
| `/api/v1/performance/reviews/{review}/recommend-action` | `POST` | New (HR/Manager) | Creates an HR-gated `PENDING_HR_APPROVAL` governance recommendation (`PROMOTION`, `CONFIRMATION`, `SALARY_REVIEW`, `BONUS_RECOMMENDATION`) from an `APPROVED` review without auto-changing pay. |
| `/api/v1/training/sessions/{session}/enroll` | `POST` | Extended | Employees may self-request and Managers may nominate direct reports (`status='Pending Approval'`); HR/Admin direct enrollments remain `'Enrolled'` and can approve/reject via `PATCH /training/enrollments/{enrollment}`. |
