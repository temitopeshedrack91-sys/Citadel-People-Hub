# Citadel People Hub — Production Go / No-Go & Staging Readiness Report

**Report Date:** 28 December 2026  
**Audited Revision:** Uncommitted remediation & audit fixes atop commit `d145915` (local branch `main`)  
**Target Environments:** Backend cPanel PHP 8.3 + MySQL (`api.africabroadcastingacademy.com`) · Frontend Vercel React 19 + Vite 8 (`citadelhr.vercel.app`)

---

## FINAL ACCEPTANCE DECISION: **STAGING READY**

> **Decision Rationale:** All confirmed security, payroll math, Excel reconciliation, API contract, workflow, and MySQL 8.0 schema defects identified during the independent post-remediation audit (`AUD-01` through `AUD-09`) have been fixed cleanly inside the existing architecture, and **100% of automated verification gates pass** (`191/191` PHPUnit tests, `262/262` Vitest tests, `0` TypeScript errors, clean Vite production build, and `6/6` local MySQL 8.0.44 migration up/down/live-data checks).
>
> The application is **NOT yet `PRODUCTION CANDIDATE`** because passing automated tests alone does not authorize production release: live staging UAT across all 5 HR pillars, a migration dry-run against a clone of actual production MySQL data, and formal Legal, Finance, HR, and IT sign-offs listed below have not yet been executed.

---

## 1. Technical Readiness Scorecard

| Verification Pillar | Status | Evidence Document |
|---|---|---|
| Security & Authorization Remediation (`EMP-01..03`, `AUD-01..03`, `AUD-08`) | **PASS** | `INDEPENDENT_POST_REMEDIATION_REVIEW.md`, `DEPLOYMENT_SECURITY_REVIEW.md` |
| Authoritative Payroll Engine & Maker-Checker (`PAY-01..05`, `AUD-02`, `AUD-05`, `AUD-06`, `AUD-09`) | **PASS** | `INDEPENDENT_POST_REMEDIATION_REVIEW.md`, `FINAL_REGRESSION_TEST_RESULTS.md` |
| CSOG 40/30/30 (31-Col) & CGCC 40/25/15/10/10 Excel Reconciliation (`AUD-04`, `AUD-07`) | **PASS** | `PAYROLL_EXCEL_RECONCILIATION.md` |
| Database Migrations on Real MySQL 8.0.44 (Fresh, Rollback, Live-Data Upgrade, InnoDB Lock) | **PASS** | `STAGING_MYSQL_VALIDATION.md` |
| HR Meeting Workflows (Dropdowns, Two-Stage Leave, CGCC 4-Section Appraisal, Excel Onboarding, 5-Stage Offboarding, 2-Stage Recruitment) | **PASS** | `HR_MEETING_GAP_ASSESSMENT.md` |
| Automated Verification Gate (PHPUnit 191/191, Vitest 262/262, `tsc` 0 errors, Vite Build) | **PASS** | `FINAL_REGRESSION_TEST_RESULTS.md` |
| Live Staging Clone Migration & 5-Pillar Stakeholder UAT | **PENDING (Required before Production)** | Sections 2 & 3 below |

---

## 2. Mandatory Gates Before Upgrading From `STAGING READY` to `PRODUCTION CANDIDATE`

No production deployment or production migration may proceed until every gate below is completed and signed off:

### Gate A — Technical Staging Verification (Engineering / DevOps)
1. **Production DB Clone Migration Dry-Run:** Clone live cPanel MySQL into an isolated staging database, run pre-flight data checks (`DEPLOYMENT_RUNBOOK.md` Stage 1, Step 2), and verify `php artisan migrate --force` cleanly against real production data (checking for legacy duplicate emails, missing `manager_id`/`department_id`, or collation issues).
2. **Staging Full-Stack Smoke Test:** Deploy backend to staging cPanel and frontend to a Vercel staging preview pointing strictly to staging API; verify zero console/500 errors, private leave attachment upload/download, and real SendByte SMTP delivery.
3. **Production Security Hygiene Check:** Verify `public/deploy.php` is deleted from live production right now and confirm `APP_DEBUG=false`.

### Gate B — Finance & Legal Approvals
4. **Statutory Tax Rule Sign-Off:** Legal and Finance formally review and verify `NG-PITA-2020` (and/or `NG-NTA-2026-DRAFT`) via `POST /api/v1/payroll/tax-rules/{code}/verify` (`role: legal` and `role: finance`).
5. **NHF, NSITF & Development Levy Confirmation:** Finance confirms per entity whether 2.5% NHF applies to CSOG/CGCC staff, confirms NSITF 1% base (`Period Gross` vs `Gross + Leave Allowance`), and approves a staging exported `.xlsx` workbook side-by-side with current sheets.
6. **Maker-Checker Personnel Confirmation:** Confirm at least two distinct user accounts hold Payroll Preparer (HR) and Payroll Approver/Finalizer (Finance / second HR Lead) roles in production.
7. **International Entity Rules (If Applicable):** Supply legally verified tax and social security rules before running live payroll for any non-Nigerian entity.

### Gate C — HR & IT Governance Approvals (Dr. Bukola Adeleke / IT)
8. **Registration Security Policy:** Confirm `AUTH_REGISTRATION_MODE=invite_only` (recommended) and exact `AUTH_ALLOWED_REGISTRATION_DOMAINS`.
9. **Entity Leave & Probation Policies:** Confirm CGCC Annual Leave entitlement (21 vs 24 days), probation duration per entity (3 vs 6 months), and whether HR Executive Waiver remains enabled on recruitment requisitions.
10. **5-Pillar Staged HR Walkthrough Sign-Off:** Complete the staged staging walkthrough defined in `HR_MEETING_GAP_ASSESSMENT.md` (Section 3) — Pillar 1 (Org/Records/Dashboards) -> Pillar 2 (Leave/Attendance) -> Pillar 3 (Payroll/Excel) -> Pillar 4 (CGCC Appraisals/KPIs) -> Pillar 5 (Recruitment/Onboarding/Offboarding).

---

## 3. Recommended Immediate Next Step

1. Create a dedicated staging branch (e.g., `staging/remediation-audit-2026-12-28`) — **do not push directly to `main`** until staging sign-off is complete.
2. Deploy to an isolated staging cPanel database + Vercel preview environment using `DEPLOYMENT_RUNBOOK.md` Stage 1.
3. Begin **Pillar 1** staging review with Dr. Bukola Adeleke and Finance/Legal verification in parallel.
