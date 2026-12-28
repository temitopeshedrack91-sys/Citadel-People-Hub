# Citadel People Hub — Remaining Risks & Open Decisions

**Date:** 28 December 2026  
**Status:** All engineering remediation code (Phases A–E) is implemented and passing local automated suites; the operational, legal, and staging items below remain explicitly open and must be resolved by engineering, HR, Finance, and Legal prior to production cutover.

---

## 1. Environment & Infrastructure Risks

### RISK-01: MySQL Staging Migration & Concurrency Validation Pending (High Priority)
- **Context:** Local automated verification ran against SQLite (including clean `migrate:fresh` -> `migrate:rollback --step=4` -> `migrate` cycle), as no local MySQL daemon was active in the workspace.
- **Residual Risk:** MySQL 8 / MariaDB enforces stricter index naming (`payroll_run_period_unique`), `DECIMAL(14,2)`/`DECIMAL(16,6)` truncation, `JSON` column constraints, and InnoDB `SELECT ... FOR UPDATE` lock contention than SQLite.
- **Mitigation:** Execute the full Staging MySQL Validation Gate in `DEPLOYMENT_RUNBOOK.md` against a production schema clone before any production deployment.

### RISK-02: Legacy Production Data Consistency (`users`/`employees` Duplicates & Entity Aliases) (Medium)
- **Context:** Runtime queries now resolve aliases safely via `Entity::matchingEntityIds()`, and `EmployeeUserSyncService` prevents new duplicate accounts. However, pre-existing duplicate emails or orphaned `users` records in live production MySQL were not inspected (production remained strictly read-only).
- **Mitigation:** Run the read-only duplicate detection SQL queries in `DATABASE_MIGRATION_PLAN.md` during staging validation and reconcile any pre-existing duplicate rows prior to go-live.

### RISK-03: Private Leave Attachment Backup Coverage on cPanel (Low/Medium)
- **Context:** Real leave attachments (`LVE-03`) are stored privately under `backend/storage/app/private/leave-attachments/`.
- **Mitigation:** Ensure cPanel backup routines include `storage/app/` and that future cPanel ZIP re-uploads do NOT overwrite `storage/app/private/`.

---

## 2. Business, HR, Finance & Legal Decisions Required Before Cutover

| ID | Decision Area | Owner | Current Safe Default in Code | Action Required |
|---|---|---|---|---|
| **DEC-01** | **Active Nigerian Tax Law (`NG-PITA-2020` vs Nigeria Tax Act 2025)** | Finance & Legal | Both `NG-PITA-2020` and `NG-NTA-2026-DRAFT` seeded with `verified_by_legal=false`, `verified_by_finance=false` (finalization blocked `422` until signed off). | Legal & Finance must review tax brackets/reliefs and record sign-off via `POST /api/v1/payroll/tax-rules/{code}/verify`. |
| **DEC-02** | **Non-Nigerian Statutory Tax Tables (UK, Ghana, US, etc.)** | Finance & Legal | **Not fabricated.** International entities must supply verified rules before finalizing payroll. | Supply legally vetted brackets & social-security rules via `PUT /api/v1/payroll/tax-rules/{code}` prior to onboarding international entities. |
| **DEC-03** | **Allowed Corporate Email Domains for Public Signup (`EMP-02`)** | IT & HR | `AUTH_REGISTRATION_MODE=hybrid`, `AUTH_ALLOW_PUBLIC_PENDING_QUEUE=true`, empty allowlist until `.env` set. | Confirm authoritative domains (e.g. `citadel.ng,citadelglobal.org`) and configure `AUTH_ALLOWED_REGISTRATION_DOMAINS` in cPanel `.env`. |
| **DEC-04** | **Annual Leave Entitlement & Probation Eligibility per Entity (`LVE-03`)** | HR (PCCM) | Global default remains intact; entity/country overrides supported in `leave_policies`. | Resolve CGCC workbook discrepancy (21 days vs 24 days Annual Leave; which leave types block unconfirmed probation staff) and seed via `POST /api/v1/leave/policies`. |
| **DEC-05** | **Probation Duration per Entity (`ONB-01`)** | HR (PCCM) | `entities.probation_months` defaults to `3` months (90 days), matching CGCC Onboarding SOP. | Confirm whether Holdings, CSOG, or international entities use 3 months or 6 months and update entity settings accordingly. |
| **DEC-06** | **Final-Pay Unused Annual Leave Encashment Policy (`PAY-03`)** | HR & Finance | Exit proration pays exact worked-day basic/allowances up to `termination_date`; unused leave encashment is not auto-added. | Confirm whether separated employees receive unused leave payout and whether it is taxed or added as a final-pay bonus/adjustment. |
| **DEC-07** | **Payroll Maker-Checker Reviewer Accounts (`PAY-05`)** | Finance & HR | Creator/submitter cannot approve or finalize (`403`). | Designate at least one Finance Approver / second HR Lead account in production so monthly pay runs can clear Stage 2 approval smoothly. |
| **DEC-08** | **Recruitment Executive Waiver Policy (`REC-03`)** | HR / GEC | Approved manpower requisition is mandatory; HR/Admin may supply an audited `executiveWaiverReason`. | Confirm whether executive waiver override should remain enabled or be restricted strictly to `ADMIN`. |

---

## 3. UI & Follow-Up Enhancements (Non-Blocking)
- **Pending Registrations Admin Queue UI:** Backend endpoints (`GET /api/v1/auth/registrations/pending`, `POST .../approve`, `POST .../reject`, `POST /api/v1/auth/invitations`) are live and tested; adding a dedicated Governance Hub UI tab to approve pending signups without API calls is recommended for next sprint.
- **Probation Confirmation Modal & Calibration Return UI Controls:** Backend endpoints and `LaravelTalentRepository::decideProbation()` / `LaravelPerformanceRepository::returnForCalibration()` / `LaravelPayrollRepository` maker-checker methods are wired and contract-tested; surfacing dedicated buttons in Onboarding and Performance views will complete the visual UX loop.
- **In-Flight Production Recruitment Candidates (`REC-03`):** Any existing candidate currently in `Interview Scheduled` before deployment will need Stage 1 and Stage 2 interview outcomes recorded (or backfilled using `isHistorical: true`) before advancing to `Job Offered`.
- **Half-Day Leave Increments (`LVE-01`):** `WorkingDayCalculator` operates on whole working dates; half-day (`0.5`) leave support can be added cleanly later if HR introduces partial-day leave policies.
