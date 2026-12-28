# Citadel People Hub — Deployment & Security Review

**Review Date:** 28 December 2026  
**Backend Target:** Laravel 12 · PHP 8.3 · MySQL · cPanel Shared Hosting (`https://api.africabroadcastingacademy.com`)  
**Frontend Target:** React 19 · TypeScript · Vite 8 · Vercel (`https://citadelhr.vercel.app`)  
**Reviewed Artifacts:** `DEPLOYMENT_RUNBOOK.md`, `backend/.env.example`, `backend/public/deploy.php`, `backend/config/auth.php`, `backend/config/filesystems.php`, `backend/routes/api.php`, `backend/app/Http/Middleware/*`, `backend/app/Http/Controllers/Api/AuthController.php`, `backend/app/Http/Controllers/Api/LeaveController.php`

---

## 1. Deployment Security Checklist & Audit Outcomes

| Area | Finding / Verification Result | Action Taken / Remaining Requirement |
|---|---|---|
| **Deployment Authentication (`public/deploy.php`)** | **HIGH defect caught (`AUD-03`):** Previously accepted `DEPLOY_SECRET` via `?secret=` URL query parameter on HTTP `GET`, exposing secrets in cPanel Apache access logs and browser history. | **Fixed:** `public/deploy.php` now rejects `?secret=` (`400`) and non-`POST` (`405`), reading `DEPLOY_SECRET` strictly from `X-Deploy-Secret` header (or `POST` body). `DEPLOYMENT_RUNBOOK.md` now prioritizes **authenticated cPanel Terminal (`php artisan migrate --force`)** and explicitly requires deleting `public/deploy.php` + removing `DEPLOY_SECRET` after any fallback run. **Action Required:** Confirm `public/deploy.php` is currently deleted from production cPanel right now. |
| **Registration Policy & Corporate Domains** | **MEDIUM defect caught (`AUD-08`):** `DEPLOYMENT_RUNBOOK.md` listed an invalid `AUTH_REGISTRATION_MODE=hybrid`, and `domain_or_precreated` permitted unverified corporate-email self-activation without email-ownership proof. | **Fixed:** Implemented strict `AUTH_REGISTRATION_MODE=invite_only` in `AuthController.php`, documented it as recommended in `.env.example` and `DEPLOYMENT_RUNBOOK.md`, and corrected the runbook modes. **Decision Required:** HR/IT must confirm the exact `AUTH_REGISTRATION_MODE` (`invite_only` recommended) and `AUTH_ALLOWED_REGISTRATION_DOMAINS` list before staging/production cutover. |
| **Secrets & `.env` Hygiene** | Checked `git status` and `git diff HEAD -- backend/.env`. | **Verified Clean:** `backend/.env` is gitignored and untouched; `SENDBYTE_API_KEY` is read exclusively from `.env` and redacted in logs; no secrets exist in frontend code or `git diff`. |
| **API URL & CORS Configuration** | Frontend uses `VITE_API_BASE_URL` (pointing to `https://api.africabroadcastingacademy.com` in production, staging API URL in Vercel Preview/Staging); backend reads `FRONTEND_URL` and `CORS_ALLOWED_ORIGINS` from `.env`. | **Verified:** Confirm staging Vercel preview points to the staging API URL (never production) and `CORS_ALLOWED_ORIGINS` on cPanel lists only exact trusted origins (`https://citadelhr.vercel.app` for prod). |
| **Private Attachment Storage (`leave-attachments/`)** | `LeaveWorkflowService::storeAttachmentFile()` stores uploads on Laravel's `local` private disk (`storage/app/private/leave-attachments/`), outside `public/` and `public/storage/`. Downloads go through authenticated, role/hierarchy-authorized `GET /api/v1/leave-requests/{id}/attachment`. | **Verified:** Ensure cPanel server permissions keep `storage/` non-web-accessible (Apache DocumentRoot points strictly to `public/`), and include `storage/app/private/` in cPanel scheduled backups. |
| **Session / Token Revocation & Active User Guard** | `EnsureUserIsActive` middleware blocks suspended/inactive/pending accounts on every authenticated request; `EmployeeUserSyncService` immediately deletes all Sanctum `personal_access_tokens` on suspension or termination. | **Verified:** Do not rely on token TTL (`SANCTUM_EXPIRATION`) for revocation; confirmed immediate `403` / `401` enforcement in `PhaseASecurityAndIntegrityTest`. |
| **Queue & Scheduler on cPanel Shared Hosting** | `QUEUE_CONNECTION=sync` in `.env.example` (appropriate for shared hosting without Supervisor, though large email bursts run synchronously). | **Advisory:** If HR later enables bulk reminder emails or scheduled probation/leave-accrual jobs, configure a single cPanel Cron Job (`* * * * * php /home/<user>/<app>/artisan schedule:run >> /dev/null 2>&1`) and evaluate `database` queue with cron worker (`queue:work --stop-when-empty`). |
| **Backup & Recovery** | Pre-migration full MySQL dump and off-server download are mandatory in `DEPLOYMENT_RUNBOOK.md` Stage 2.1, with clear rollback steps (restore DB dump or `migrate:rollback --step=4 --force` in maintenance mode). | **Verified:** Tested rollback + re-migrate safety on MySQL 8.0.44 (`STAGING_MYSQL_VALIDATION.md`). Still requires a dry-run on an actual staging clone of live production data. |
| **Temporary Scripts & Debug Settings** | `APP_ENV=production`, `APP_DEBUG=false`, `LOG_LEVEL=warning` specified in `backend/.env.example`. | **Action Required:** Verify `APP_DEBUG=false` and `public/deploy.php` absence on both staging and production cPanel accounts after every deploy. |

---

## 2. Environment Variables Requiring Explicit Stakeholder Confirmation Before Production Cutover

1. `AUTH_REGISTRATION_MODE` — Confirm `invite_only` (recommended) vs `invite_or_precreated`.
2. `AUTH_ALLOWED_REGISTRATION_DOMAINS` — Confirm authoritative domain list across CGCC, Citadel Holdings, and CSOG.
3. `AUTH_ALLOW_PUBLIC_PENDING_QUEUE` — Confirm `true` (queue uninvited signups for HR review) vs `false` (hard `403` rejection).
4. `MAIL_FROM_ADDRESS` — Confirm verified SendByte Africa sender domain for live transactional notifications.
5. `SANCTUM_EXPIRATION` — Confirm whether to keep per-token expiry (`null` -> 12h standard / 30d remember-me) or enforce a strict global cap (e.g., `60`–`480` minutes).
