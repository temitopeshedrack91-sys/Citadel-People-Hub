# Citadel People Hub — Staging MySQL Migration Validation Report

**Validation Date:** 28 December 2026  
**Database Engine Verified:** Local Ephemeral **MySQL 8.0.44** (`/Applications/MAMP/Library/bin/mysql80/bin/mysqld`, InnoDB, `utf8mb4_unicode_ci`, isolated `127.0.0.1:33079`, temporary datadir destroyed automatically on exit)  
**Production Safety Confirmation:** **ZERO** connections, queries, or migrations were executed against live production MySQL (`api.africabroadcastingacademy.com`).

---

## 1. Migrations Audited

All **35 Laravel migrations** (31 baseline migrations from commit `d145915` + 4 new remediation migrations):

1. `backend/database/migrations/2026_12_28_000001_phase_a_security_and_payroll_integrity.php`
   - Adds `users.registration_status` (default `'active'`), `users.approved_by`, `users.approved_at`, `users.rejection_reason`.
   - Creates `registration_invitations` table (unique `token_hash`, foreign key `invited_by -> users.id`).
   - Adds `payroll_runs.entity_id`, `payroll_runs.currency`, `payroll_runs.run_type` (default `'regular'`), `payroll_runs.parent_run_id`, `payroll_runs.submitted_by`, `payroll_runs.submitted_at`, `payroll_runs.approved_by`, `payroll_runs.approved_at`, `payroll_runs.rejected_by`, `payroll_runs.rejected_at`, `payroll_runs.rejection_reason`, `payroll_runs.adjustment_reason`.
   - Safely drops legacy unique index `payroll_run_period_unique` (which previously blocked multi-entity runs and adjustment runs in the same period) and adds composite index `payroll_run_period_entity_type_idx`.
2. `backend/database/migrations/2026_12_28_000002_phase_b_payroll_multi_country_and_exit_proration.php`
   - Adds `entities.country_code` (`'NG'`), `currency` (`'NGN'`), `timezone` (`'Africa/Lagos'`), `tax_rule_set_code`, `probation_months` (`3`).
   - Adds `employees.termination_date`, `tax_country_code`, `payroll_currency`, `tax_rule_set_code`.
   - Adds `payroll_items.currency`, `tax_rule_code`, `tax_rule_hash`, `proration_factor` (`decimal(10,6)`), `nhf_deduction` (`decimal(14,2)`), `nsitf_contribution` (`decimal(14,2)`), `snapshot_payload` (`json`).
   - Adds `overtimes.fx_rate` (`decimal(16,6)`), `converted_amount` (`decimal(14,2)`), `converted_currency`.
   - Creates `payroll_tax_rule_sets` table with `verified_by_legal`, `verified_by_finance`, `verified_at`, `effective_from`, `effective_to`, `version`, `rules_payload` (`json`).
3. `backend/database/migrations/2026_12_28_000003_phase_c_leave_policies_and_attachments.php`
   - Extends `leave_policies` with `entity_id`, `country_code`, `requires_confirmed`, `min_service_months`, `requires_attachment`, `approval_route`, `count_calendar_days`, `effective_from`, `effective_to`.
   - Extends `leave_requests` with `attachment_path`, `attachment_name`, `attachment_mime`, `attachment_size`.
   - Extends `holidays` with `entity_id`, `country_code`.
4. `backend/database/migrations/2026_12_28_000004_phase_d_recruitment_and_onboarding.php`
   - Extends `job_vacancies` with `requisition_id`, `waiver_reason`, `waived_by`.
   - Extends `candidate_interviews` with `interview_stage`, `interview_mode`, `is_historical`.
   - Extends `onboarding_journeys` with `probation_status`, `probation_decided_by`, `probation_decided_at`, `probation_decision_notes`.

---

## 2. Executed MySQL 8.0.44 Verification Checks (6 / 6 PASSED)

| Check # | Verification Step | Observed Result |
|---|---|---|
| **1** | **Fresh Migration (`php artisan migrate --force`)** across all 35 migrations on clean MySQL 8.0.44 database | **PASS** — All 35 migrations completed (`DONE`), zero SQL warnings or type incompatibilities. |
| **2** | **Rollback Safety (`php artisan migrate:rollback --step=4 --force`)** of all 4 new migrations | **PASS** — All 4 migrations rolled back cleanly (`DONE`), restoring baseline `d145915` schema. |
| **3** | **Pre-Migration Production-Like Data Seed** at baseline `d145915` (mixed entity IDs `CGCC` + `entity-csog`, departments, users, employees, processed `payroll_runs` + `payroll_items`, `leave_categories`, `leave_policies`, `holidays`) | **PASS** — Baseline records inserted cleanly before applying new migrations. |
| **4** | **Forward Migration Over Existing Data (`php artisan migrate --force`)** | **PASS** — All 4 migrations applied over populated tables with **zero data loss**; existing rows received safe defaults (`users.registration_status = 'active'`, `entities.country_code = 'NG'`, `currency = 'NGN'`, `timezone = 'Africa/Lagos'`, `probation_months = 3`, `payroll_runs.run_type = 'regular'`). |
| **5** | **`information_schema` Schema, Index, Precision & InnoDB Lock Verification** | **PASS** — Confirmed legacy `payroll_run_period_unique` dropped; `payroll_run_period_entity_type_idx` created; `decimal(14,2)`, `decimal(16,6)`, `decimal(10,6)`, and `json` columns exact; InnoDB `SELECT ... FOR UPDATE` transaction succeeded cleanly. |
| **6** | **Final Rollback + Re-Migrate Cycle With Live Data Present** | **PASS** — `migrate:rollback --step=4 --force && migrate --force` completed cleanly (`MYSQL80_STAGING_VALIDATION_SUCCESS`) with all existing user/employee/payroll rows preserved. |

---

## 3. Honest Remaining Staging Prerequisite (Not Yet Tested)

While the schema and migration safety have been verified on **real local MySQL 8.0.44** with production-like mixed-entity rows, we have **NOT** run these migrations against a literal sanitized dump of the live cPanel production MySQL database (`odauaxxl_*`), because production is strictly read-only during this audit.

**Mandatory Pre-Production Gate:** Before any production change window, clone the live cPanel production database into an isolated cPanel staging database, execute the pre-flight inspection SQL in `DEPLOYMENT_RUNBOOK.md` (Stage 1, Step 2), and verify `php artisan migrate --force` on that exact data clone to rule out unexpected legacy duplicate emails, orphaned foreign keys, or custom MySQL 5.7/8.0 collation quirks on the host.
