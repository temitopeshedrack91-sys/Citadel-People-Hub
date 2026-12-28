# Citadel People Hub — Architecture Decisions Record (ADR)

**Date:** 28 December 2026  
**Baseline:** Commit `d145915`

---

## ADR-001: Single Authoritative Server-Side Payroll Calculation Engine
- **Context:** Before remediation, Citadel People Hub ran three independent payroll calculators (`PayrollService` flat `%`, `App\Domain\Payroll\Engine\PayrollCalculator` progressive engine, and frontend `statutoryCalculator.ts` reading `localStorage`).
- **Decision:** Consolidate all live payroll operations (`PayrollService::generatePayrollRun()`, `PayrollService::getMonthlySummary()`, `PayrollController`, and `PayrollEngineController`) onto `App\Domain\Payroll\Engine\PayrollCalculator` backed by `PayrollTaxRuleService` (database table `payroll_tax_rule_sets`).
- **Consequences:**
  - Monthly Preview, generated Pay Runs, Payslips, and Bank Disbursement CSV reconcile from the exact same integer minor-unit (`Money`) snapshot persisted on `payroll_items.snapshot_payload`.
  - Frontend statutory settings hydrate from and save to `/api/v1/payroll/tax-rules`; browser `localStorage` is demoted to offline/demo cache only.
  - Zero parallel calculators were introduced.

## ADR-002: Database-Backed Multi-Country Statutory Rule Sets with Dual Verification
- **Context:** Citadel is expanding beyond CGCC Nigeria into multi-entity and future international operations. Hardcoded NGN tax brackets and unverified tax tables create severe compliance exposure.
- **Decision:** Store statutory rule sets in `payroll_tax_rule_sets` with `jurisdiction`, `currency`, `effective_from`, `effective_to`, deterministic SHA-256 `rule_hash`, `version`, `verified_by_legal`, and `verified_by_finance`. Editing any rule automatically increments `version` and resets both verification flags to `false`. Finalizing a payroll run under an unverified rule set returns HTTP `422` unless an authorized actor submits an explicit audited exception (`allow_unverified_tax_rules=true` + `exception_reason`).
- **Consequences:**
  - Rule changes never require PHP code edits or redeployment.
  - Non-Nigerian tax rates are never fabricated in source code; Legal & Finance supply and verify them through API governance.

## ADR-003: Maker-Checker Payroll Finalization & Immutable Snapshots with Adjustment Runs
- **Context:** Previously, one HR user could generate and finalize a payroll run directly from `draft`, and a global unique index prevented multiple entity runs or adjustment runs in the same period.
- **Decision:** Enforce state machine `draft -> submitted -> approved -> processed` (`rejected` returns to `draft`). Creator and submitter are strictly barred (`403`) from approving or finalizing their own run. Finalized (`processed`/`paid`) runs are immutable; corrections create a linked child run (`run_type='adjustment'`, `parent_run_id`).
- **Consequences:**
  - Full segregation of duties between HR preparation and Finance/second-reviewer approval.
  - Complete audit trail of original payment plus adjustment deltas without overwriting historical payroll ledgers.

## ADR-004: Centralized Employee-to-User Identity Synchronization (`EmployeeUserSyncService`)
- **Context:** Employee mutations in `GovernanceController`, `EmployeeController`, and `OffboardingController` diverged on syncing `users` records and revoking Sanctum tokens.
- **Decision:** Route every employee status, email, entity, department, and staff ID change through `App\Services\EmployeeUserSyncService` inside the same database transaction as the employee update. Status transitions to `Suspended`, `Terminated`, `Resigned`, `Exited`, `Offboarded`, or `Inactive` immediately set `users.is_active = false` and delete all `PersonalAccessToken` rows.
- **Consequences:**
  - Eliminates the 30-day Remember Device token window after suspension or termination.
  - Preserves user account identity across entity/department transfers without creating duplicate accounts.

## ADR-005: Configurable 4-Tier Public Registration Policy & Active-User Middleware
- **Context:** Open registration granted instant workspace access and auto-provisioned arbitrary external signups into `CGCC`.
- **Decision:** Enforce environment-driven registration rules (`AUTH_REGISTRATION_MODE`, `AUTH_ALLOWED_REGISTRATION_DOMAINS`, `AUTH_ALLOW_PUBLIC_PENDING_QUEUE`) paired with single-use `registration_invitations` and `EnsureActiveWorkspaceUser` middleware on the `auth:sanctum` route group.
- **Consequences:**
  - Unverified or pending registrants receive HTTP `202` with zero bearer token and cannot reach Directory, Documents, Leave, Claims, or Payroll endpoints.
  - HR-invited hires and pre-created employees activate seamlessly without friction.

## ADR-006: Alias-Safe Canonical Entity Resolution (`Entity::matchingEntityIds` & `resolveStoredEntityId`)
- **Context:** Historical seeders and tests stored both `'CGCC'` and `'entity-cgcc'` across foreign tables, breaking single-value `where('entity_id', ...)` filters.
- **Decision:** Standardize every entity-scoped query on `whereIn('entity_id', Entity::matchingEntityIds($entityId))` and every write on `Entity::resolveStoredEntityId($entityId)`.
- **Consequences:**
  - Backward-compatible with existing production rows regardless of whether `'CGCC'` or `'entity-cgcc'` is stored—no risky big-bang primary key rewrite required during rollout.

## ADR-007: Single Authoritative `WorkingDayCalculator` & DB-Driven Leave Policy Precedence
- **Context:** Leave deductions, Attendance sync, and Payroll unpaid leave disagreed on weekends and holidays; frontend workbook rules contradicted backend validation.
- **Decision:** Centralize all chargeable day calculations in `App\Services\WorkingDayCalculator` (entity `weekend_days`, entity/country/regional `holidays`, and `count_calendar_days` for statutory leave). Move all leave rules (`requires_confirmed`, `min_service_months`, `requires_attachment`, `approval_route`, `entitlement_days`) into `leave_policies` with precedence `Entity+Country -> Entity -> Country -> Global`, exposed dynamically via `GET /api/v1/leave/categories`.
- **Consequences:**
  - Leave, Attendance, and Payroll produce identical day counts for any leave request across every country/entity.
  - Frontend dynamically reflects server policy instead of hardcoding CGCC rules.

## ADR-008: Unified Provisioning, Scoped Recruitment RBAC, and Explicit Probation Decisions
- **Context:** Candidate hiring bypassed leave initialization, user invitations, and onboarding compliance packs; onboarding completion left employees stuck in `Probation`.
- **Decision:** Route ATS hiring through `EmployeeProvisioningService::provisionFromCandidateHire()`, enforce scoped Recruitment RBAC + approved requisition + two-stage interview gates (`interview_stage` 1 & 2), and split onboarding completion (`probation_status='pending_confirmation'`) from explicit HR probation decisions (`CONFIRM` / `EXTEND` / `REJECT`).
- **Consequences:**
  - Every new hire enters Day 1 with consistent entity-scoped staff ID, leave balances, invite token, 7 compliance docs, 4 orientation checks, and explicit self-service boundaries.
  - Confirmation never happens silently and never strands an employee in permanent probation.
