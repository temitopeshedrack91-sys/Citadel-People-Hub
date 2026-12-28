# Citadel People Hub — Database Migration Plan

**Migration Count:** 4 additive, idempotent, rollback-tested Laravel migrations  
**Target Production Engine:** MySQL (cPanel shared hosting via pure-PHP `public/deploy.php`, zero `shell_exec`)  
**Production Rule:** DO NOT execute against production until validated against a staging MySQL clone of production schema.

---

## 1. Migration Inventory

### Migration 1: `backend/database/migrations/2026_12_28_000001_phase_a_security_and_payroll_integrity.php`
| Table | Operation | Columns / Indexes | Safety & Default Behavior |
|---|---|---|---|
| `users` | `ALTER` | `registration_status VARCHAR(30) DEFAULT 'active' INDEX`, `approved_by BIGINT UNSIGNED NULL`, `approved_at TIMESTAMP NULL`, `rejection_reason VARCHAR(500) NULL` | Existing users default to `'active'` — zero lockout risk for current staff. |
| `registration_invitations` | `CREATE` | `id`, `email (indexed)`, `token_hash (unique 64)`, `entity_id`, `department_id`, `role`, `job_title`, `invited_by`, `expires_at (indexed)`, `accepted_at`, timestamps | Additive new table. |
| `payroll_runs` | `ALTER` | `entity_id VARCHAR(60) NULL INDEX`, `currency CHAR(3) DEFAULT 'NGN'`, `tax_rule_code VARCHAR(64) NULL`, `tax_rule_hash CHAR(64) NULL`, `run_type VARCHAR(32) DEFAULT 'regular'`, `parent_run_id BIGINT UNSIGNED NULL INDEX`, `created_by`, `submitted_by`, `submitted_at`, `approved_by`, `approved_at`, `rejected_by`, `rejected_at`, `rejection_reason` | Additive nullable/defaulted columns; existing finalized runs remain intact as `run_type='regular'`, `currency='NGN'`. |
| `payroll_runs` | `INDEX` | Drop unique `payroll_run_period_unique`; create composite index `payroll_run_period_entity_type_idx (pay_frequency, period_start, period_end, entity_id, run_type)` | Wrapped in `try/catch` so re-execution is idempotent. Allows multi-entity and adjustment runs in the same period. |

### Migration 2: `backend/database/migrations/2026_12_28_000002_phase_b_payroll_multi_country_and_exit_proration.php`
| Table | Operation | Columns / Indexes | Safety & Default Behavior |
|---|---|---|---|
| `entities` | `ALTER` | `country_code CHAR(2) DEFAULT 'NG'`, `currency CHAR(3) DEFAULT 'NGN'`, `timezone VARCHAR(64) DEFAULT 'Africa/Lagos'`, `tax_rule_set_code VARCHAR(64) NULL`, `weekend_days JSON NULL`, `probation_months TINYINT UNSIGNED DEFAULT 3` | Safe defaults match existing CGCC/CSOG/Holdings Nigerian operations. |
| `employees` | `ALTER` | `termination_date DATE NULL INDEX`, `work_country CHAR(2) NULL`, `payroll_currency CHAR(3) NULL`, `tax_rule_set_code VARCHAR(64) NULL` | All nullable; inherits entity defaults when null. |
| `payroll_tax_rule_sets` | `ALTER` | `verified_by_finance BOOLEAN DEFAULT FALSE`, `verified_by_user_id BIGINT UNSIGNED NULL`, `verified_at TIMESTAMP NULL`, `version INT UNSIGNED DEFAULT 1`, `notes TEXT NULL` | Safe additive columns on existing engine table. |
| `payroll_items` | `ALTER` | `currency CHAR(3) DEFAULT 'NGN'`, `tax_rule_code VARCHAR(64) NULL`, `tax_rule_hash CHAR(64) NULL`, `nhf_deduction DECIMAL(14,2) DEFAULT 0`, `nsitf_contribution DECIMAL(14,2) DEFAULT 0`, `proration_factor DECIMAL(10,6) DEFAULT 1`, `snapshot_payload JSON NULL` | Existing payslips keep exact historical amounts and default `proration_factor=1`. |
| `overtimes` | `ALTER` | `fx_rate_to_payroll DECIMAL(16,6) NULL`, `converted_amount DECIMAL(14,2) NULL`, `payroll_currency CHAR(3) NULL` | Nullable; existing NGN overtime rows unaffected. |

### Migration 3: `backend/database/migrations/2026_12_28_000003_phase_c_leave_policies_and_attachments.php`
| Table | Operation | Columns / Indexes | Safety & Default Behavior |
|---|---|---|---|
| `leave_policies` | `ALTER` | `entity_id VARCHAR(60) NULL INDEX`, `country_code CHAR(2) NULL INDEX`, `requires_confirmed BOOLEAN DEFAULT FALSE`, `min_service_months SMALLINT UNSIGNED DEFAULT 0`, `requires_attachment BOOLEAN DEFAULT FALSE`, `approval_route VARCHAR(30) DEFAULT 'TWO_STAGE'`, `count_calendar_days BOOLEAN DEFAULT FALSE`, `effective_from DATE NULL`, `effective_to DATE NULL` | Existing rows act as global default policies (`entity_id=NULL, country_code=NULL`). |
| `holidays` | `ALTER` | `entity_id VARCHAR(60) NULL INDEX`, `country_code CHAR(2) NULL INDEX` | Existing holidays remain global (`NULL/NULL`) and continue matching all entities. |
| `leave_requests` | `ALTER` | `attachment_path VARCHAR(500) NULL`, `attachment_name VARCHAR(255) NULL`, `attachment_mime VARCHAR(120) NULL`, `attachment_size BIGINT UNSIGNED NULL` | Nullable private storage metadata. |

### Migration 4: `backend/database/migrations/2026_12_28_000004_phase_d_recruitment_and_onboarding.php`
| Table | Operation | Columns / Indexes | Safety & Default Behavior |
|---|---|---|---|
| `candidate_interviews` | `ALTER` | `interview_stage TINYINT UNSIGNED DEFAULT 1`, `interview_mode VARCHAR(40) NULL`, `is_historical BOOLEAN DEFAULT FALSE` | Existing interviews default safely to Stage 1, non-historical. |
| `job_vacancies` | `ALTER` | `executive_waiver_reason TEXT NULL`, `executive_waiver_by BIGINT UNSIGNED NULL` | Nullable audit metadata. |
| `onboarding_journeys` | `ALTER` | `probation_status VARCHAR(32) DEFAULT 'in_probation' INDEX`, `probation_end_date DATE NULL`, `probation_decision_by BIGINT UNSIGNED NULL`, `probation_decided_at TIMESTAMP NULL`, `probation_decision_notes TEXT NULL` | Safe defaults for existing journeys. |

---

## 2. Verification & Rollback Results

### Verified Locally (Isolated SQLite DB)
- `php artisan migrate:fresh --force`: All 35 migrations (31 baseline + 4 remediation) applied cleanly (`DONE`).
- `php artisan migrate:rollback --step=4 --force`: All 4 remediation migrations rolled back cleanly (`DONE`), explicitly dropping every added index prior to column removal (`MIGRATION_UP_DOWN_UP_OK`).
- `php artisan migrate --force`: Re-applied all 4 migrations cleanly (`DONE`).

### Mandatory Staging MySQL Validation Gate (Before Production)
Because no local MySQL daemon was running in the local workspace, the following checks **must** be executed on a staging MySQL 8.0 / MariaDB clone of production prior to production release:
1. Take a full `mysqldump` snapshot of staging/production DB.
2. Inspect live entity ID values across `entities`, `departments`, `employees`, `payroll_runs`, `holidays`:
   ```sql
   SELECT id, name, short_code FROM entities;
   SELECT DISTINCT entity_id, COUNT(*) FROM employees GROUP BY entity_id;
   SELECT DISTINCT entity_id, COUNT(*) FROM departments GROUP BY entity_id;
   ```
3. Verify `payroll_runs` existing index name matches `payroll_run_period_unique` (`SHOW INDEX FROM payroll_runs;`).
4. Run `php artisan migrate --force` on staging MySQL and verify `DECIMAL(14,2)` / `DECIMAL(16,6)` / `JSON` columns and `lockForUpdate()` behavior under concurrent payroll and leave transactions.
5. Run `php artisan migrate:rollback --step=4 --force` and re-run `php artisan migrate --force` on staging MySQL to verify reversible DDL behavior on the exact production MySQL version.
6. Verify zero duplicate emails exist across `users` and `employees` before enabling `EmployeeUserSyncService` in production:
   ```sql
   SELECT LOWER(email) AS em, COUNT(*) FROM employees GROUP BY LOWER(email) HAVING COUNT(*) > 1;
   SELECT LOWER(email) AS em, COUNT(*) FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1;
   ```
