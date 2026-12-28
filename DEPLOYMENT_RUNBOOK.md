# Citadel People Hub — Staging & Production Deployment Runbook

**Backend Target:** cPanel Shared Hosting (`https://api.africabroadcastingacademy.com`, PHP 8.3, MySQL, zero `shell_exec`)  
**Frontend Target:** Vercel SPA (`https://citadelhr.vercel.app`, Vite 8 + React 19)  
**Safety Policy:** NEVER deploy directly to production without passing the Staging MySQL Verification Gate first.

---

## Stage 1 — Pre-Deployment Staging Validation (Mandatory)

1. Clone the production MySQL database into an isolated staging MySQL database.
2. Run pre-flight read-only data integrity queries on the staging clone:
   ```sql
   SELECT id, name, short_code FROM entities;
   SELECT DISTINCT entity_id, COUNT(*) FROM employees GROUP BY entity_id;
   SELECT DISTINCT entity_id, COUNT(*) FROM departments GROUP BY entity_id;
   SELECT LOWER(email) AS em, COUNT(*) FROM employees GROUP BY LOWER(email) HAVING COUNT(*) > 1;
   SELECT LOWER(email) AS em, COUNT(*) FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1;
   SHOW INDEX FROM payroll_runs;
   ```
3. Configure staging `.env` with the registration security keys (from `backend/.env.example`, confirming official corporate domains with HR/IT):
   ```dotenv
   # Recommended for production until email ownership verification or SSO is added:
   AUTH_REGISTRATION_MODE=invite_only
   # Alternative once HR confirms official domains & pre-created staff workflows:
   # AUTH_REGISTRATION_MODE=invite_or_precreated
   AUTH_ALLOWED_REGISTRATION_DOMAINS=citadel.ng,thecitadelglobal.org,citadelschoolofgovernment.org
   AUTH_ALLOW_PUBLIC_PENDING_QUEUE=true
   AUTH_INVITE_TTL_HOURS=72
   ```
   Confirm existing keys (`APP_KEY`, `DB_*`, `SENDBYTE_API_KEY`, `MAIL_HOST=smtp.sendbyte.africa`, `MAIL_PORT=587`, `MAIL_USERNAME=apikey`, `MAIL_FROM_ADDRESS`) remain intact. Never commit `.env`.
4. Deploy backend archive to staging and execute migrations using **authenticated cPanel Terminal / SSH** (preferred):
   ```bash
   php artisan config:clear && php artisan route:clear && php artisan view:clear && php artisan cache:clear
   php artisan migrate --force
   php artisan config:cache && php artisan view:cache && php artisan route:cache
   ```
   *(Only if cPanel Terminal is unavailable on the staging host, trigger `public/deploy.php` via HTTP `POST` with the `X-Deploy-Secret` header — NEVER pass `DEPLOY_SECRET` in URL query strings, which `public/deploy.php` now explicitly rejects with HTTP `400`.)*
5. Verify rollback and re-apply cleanliness on staging MySQL:
   ```bash
   php artisan migrate:rollback --step=4 --force
   php artisan migrate --force
   ```
6. Smoke-test critical workflows on staging:
   - Existing HR/Admin login and employee directory load.
   - Public registration with external domain -> confirm HTTP `202` or `403` and zero access to `/api/v1/directory`.
   - HR approval of pending registration -> confirm activation and login.
   - Payroll run generation -> Submit -> Attempt self-approve (`403`) -> Second reviewer Approve -> Verify `NG-PITA-2020` (Legal + Finance) -> Finalize -> Verify edit rejected (`422`) -> Create adjustment run.
   - Leave submission with real PDF attachment -> Two-stage approval -> Controlled cancellation & balance refund.
   - Recruitment vacancy (approved requisition gate) -> Stage 1 + Stage 2 interview pass -> Offer -> Hire provisioning.

---

## Stage 2 — Production Deployment Procedure (Change Window)

### 2.1 Backup First (Non-Negotiable)
- In cPanel -> phpMyAdmin / Backup Wizard, export a full timestamped MySQL dump of the production database and download it off-server before uploading any files.
- Keep the previous backend ZIP / release directory on standby for immediate rollback.

### 2.2 Backend Environment Update (cPanel File Manager -> `.env`)
Add the following environment variables to `/home/odauaxxl/api.africabroadcastingacademy.com/.env` (after Dr. Bukola Adeleke / IT confirm the official domain list and registration policy):
```dotenv
# Strongly recommended for production (only single-use HR invitation tokens self-activate;
# uninvited signups enter HR pending_approval queue with zero workspace access):
AUTH_REGISTRATION_MODE=invite_only
AUTH_ALLOWED_REGISTRATION_DOMAINS=citadel.ng,thecitadelglobal.org,citadelschoolofgovernment.org
AUTH_ALLOW_PUBLIC_PENDING_QUEUE=true
AUTH_INVITE_TTL_HOURS=72
```
Confirm `SENDBYTE_API_KEY` and `MAIL_FROM_ADDRESS` are valid. If using cPanel Terminal (recommended), do **not** upload `public/deploy.php` or set `DEPLOY_SECRET` at all.

### 2.3 Upload Backend Release & Execute Migrations
1. Package backend release excluding `.env`, `storage/logs/*`, `node_modules`, `public/deploy.php` (unless Terminal is disabled), and test artifacts; include updated `app/`, `config/`, `database/migrations/`, `routes/`, and `vendor/`.
2. Upload & extract into `/home/odauaxxl/api.africabroadcastingacademy.com/`.
3. **Primary Method (Recommended — Authenticated cPanel Terminal / SSH):**
   ```bash
   cd /home/odauaxxl/api.africabroadcastingacademy.com
   php artisan down --retry=60
   php artisan config:clear && php artisan route:clear && php artisan view:clear && php artisan cache:clear
   php artisan migrate --force
   php artisan config:cache && php artisan view:cache && php artisan route:cache
   php artisan up
   ```
4. **Fallback Method (ONLY when cPanel Terminal / SSH is disabled on shared hosting):**
   - Temporarily set a 32+ character random `DEPLOY_SECRET` in `.env` and upload `public/deploy.php`.
   - Execute via authenticated HTTP `POST` using the `X-Deploy-Secret` header (NEVER a browser URL `?secret=` query parameter — URL secrets are rejected with HTTP `400` and would leak into Apache access logs):
     ```bash
     curl -sS -X POST "https://api.africabroadcastingacademy.com/deploy.php" \
       -H "X-Deploy-Secret: ${DEPLOY_SECRET}" \
       -d "action=all"
     ```
   - Verify output confirms all 4 new migrations (`2026_12_28_000001`..`2026_12_28_000004`), clean cache rebuilds, `DB connection: OK`, and `SENDBYTE_KEY_SET: yes`.
   - **IMMEDIATELY DELETE `public/deploy.php`** from cPanel File Manager and remove `DEPLOY_SECRET` from `.env` after verifying output.

### 2.4 Post-Deploy Data Governance Configuration (Production HR/Finance Actions)
1. **Verify Tax Rule Set:** Legal and Finance sign off on `NG-PITA-2020` via `POST /api/v1/payroll/tax-rules/NG-PITA-2020/verify` (`{ "role": "legal" }` and `{ "role": "finance" }`).
2. **Confirm Maker-Checker Accounts:** Verify at least two distinct authorized users exist for Payroll preparation (HR) and Payroll approval/finalization (Finance / second HR Lead).
3. **Confirm Entity Leave Policies:** Upsert entity-specific leave policies (e.g. CGCC 21 vs 24 Annual Leave days, probation rules, medical attachment requirements) via `POST /api/v1/leave/policies`.
4. **Verify Storage Backups:** Confirm cPanel scheduled backups include `storage/app/private/leave-attachments/`.

### 2.5 Frontend Release (Vercel)
1. Confirm `VITE_API_BASE_URL=https://api.africabroadcastingacademy.com` is set in Vercel project environment variables.
2. Push verified commit to `main` (triggering Vercel automatic build `npm run build`) and verify live load at `https://citadelhr.vercel.app`.

---

## Stage 3 — Emergency Rollback Procedure
If an unexpected issue occurs during the change window:
1. Restore previous backend files and revert Vercel deployment to previous production build.
2. If schema rollback is required, restore the pre-deployment MySQL backup (preferred over partial DDL rollback on live traffic) or run `migrate:rollback --step=4 --force` in maintenance mode.
3. Clear Laravel caches (`config:clear`, `route:clear`, `view:clear`) and verify health endpoint.
