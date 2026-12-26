# Citadel People Hub — Payroll & Compensation Management Module

Production-ready multi-entity Nigerian Payroll & Compensation module for **Citadel Global Community Church (CGCC)**, **Citadel School of Government (CSOG)**, and **Citadel Holdings**.

All monetary amounts are formatted in Nigerian Naira (`₦`) with thousands separators and two decimal places, preserving entity and staff code formats (`CGCC-000`–`CGCC-007`, `CSOG-001`–`CSOG-002`).

---

## 1. Setup & Running Locally

### Frontend (React 19 + TypeScript + Tailwind CSS v4 + Vite 8)
```bash
npm install
npm run dev
```
By default, if `VITE_API_BASE_URL` is not configured, the application runs against the isolated `localStorage`-backed offline repository seeded with realistic Citadel multi-entity fixtures.

To connect to the Laravel 12 API backend, set:
```bash
VITE_API_BASE_URL=http://127.0.0.1:8000
```

### Backend (Laravel 12 + PHP 8.2+)
```bash
cd backend
composer install
php artisan migrate
php artisan serve --port=8000
```
Local development uses `backend/database/database.sqlite` (seeded with 3 salary structures, 10 staff assignments for `CGCC-000`..`CSOG-002`, 2 pay runs — November 2026 Paid & December 2026 Draft — 20 payslip rows, 2 loans, and 10 provident fund records).

---

## 2. Running Automated Tests

### Frontend Unit & Integration Tests (Vitest + React Testing Library)
```bash
# Statutory calculator, Estimated Gross, loan repayment, CSV & storage unit tests
npx vitest run src/__tests__/payrollStatutory.test.ts

# PayrollView end-to-end UI & Laravel adapter tests
npx vitest run src/__tests__/PayrollView.test.tsx

# Full frontend suite & TypeScript check
npx tsc --noEmit && npx vitest run
```

### Backend PHPUnit Tests (Payroll Engine & REST API)
```bash
cd backend
./vendor/bin/phpunit tests/Unit/Payroll tests/Feature/PayrollApiTest.php tests/Feature/PayrollEngineApiTest.php
```

### Production Build Check
```bash
npm run build
```

---

## 3. Module Architecture & Swappable Persistence Boundary

| Layer | Path | Responsibility |
| --- | --- | --- |
| **Pure Statutory Engine** | `src/domain/payroll/statutoryCalculator.ts` | PITA progressive PAYE + CRA, PRA 2014 Pension (8% EE / 10% ER), 2.5% NHF, `Estimated Gross`, loan repayment clamping, rate validation, formula-safe Bank Disbursement CSV builder. |
| **Isolated Storage Adapter** | `src/services/payrollStorage.ts` | Single `localStorage` boundary for statutory rate settings (`citadel_payroll_statutory_rates_v1`), canonical 10-staff Citadel seed roster (`CGCC-000`..`CSOG-002`), and bank detail lookup. Swap to a remote API by replacing calls here or wiring `LaravelPayrollRepository`. |
| **Repository Contract & Adapters** | `src/services/interfaces.ts`, `src/services/laravelAdapter.ts`, `src/services/mockRepository.ts` | Unified `IPayrollRepository` covering pay runs (`GET`/`POST`/`PATCH`/`DELETE`/`finalize`), monthly accrual previews, payslips, structures, assignments, loans, deductions, provident funds, bonuses, and CGCC Excel/CSV import. |
| **Payroll Dashboard UI** | `src/components/views/PayrollView.tsx` | 4 live KPI cards (YTD Payroll Volume, Latest Net Payout, Structure Coverage with progress indicator, Revolving Loans), 7 counted underline tabs, Pay Runs CRUD (with delete confirmation & finalized-run immutability), Monthly Accrual Preview with totals footer, Statutory Rate Settings modal, Official Per-Staff Payslip modal, and Bank Disbursement CSV export. |
| **Laravel Payroll API & Domain** | `backend/app/Http/Controllers/Api/PayrollController.php`, `backend/app/Domain/Payroll/*`, `backend/config/payroll_rules.php` | Multi-entity payroll persistence, immutable finalized runs (`422` guard on edit/delete), double-entry loan installment settlement, statutory rule config, and audit logging. |

---

## 4. Nigerian Statutory Rates & Configuration

Default rates are documented at the top of `src/domain/payroll/statutoryCalculator.ts` and can be modified live via the **Statutory Rates** button in the Payroll header (persisted to `localStorage` with validation and one-click **Reset Defaults**):

| Statutory Item | Default Rate | Basis & Notes |
| --- | --- | --- |
| **PAYE Income Tax** | PITA Progressive (`7%`, `11%`, `15%`, `19%`, `21%`, `24%`) | Annualized Gross minus Employee Pension & NHF, minus Consolidated Relief Allowance (`max(₦200,000, 1% of Annual Gross) + 20% of Annual Gross`). Enforces a `1%` minimum annual tax floor. Switchable to a Flat % override in Settings. |
| **Pension (Employee)** | `8.0%` | Pension Reform Act 2014. Calculated on `Basic + Housing + Transport` (or `Basic` only if configured). Tax-exempt under PITA. |
| **Pension (Employer)** | `10.0%` | Employer statutory match accrued into the **Provident Fund & Pension Pool** (not deducted from employee Net Pay). |
| **National Housing Fund (NHF)** | `2.5%` | Calculated on Basic Salary. Toggleable on/off and rate-editable in Statutory Rate Settings. Tax-exempt under PITA. |
| **Estimated Gross Formula** | `Basic + Allowances + Approved Overtime − Unpaid Leave Deduction` | Unpaid leave prorates against `Standard Working Days / Month` (default `22`, configurable in Settings). |

---

## 5. Security, Validation & Immutability Guarantees

- **Finalized Pay Run Immutability:** Both the frontend (`PayrollView.tsx`), offline repository (`MockPayrollRepository`), and Laravel backend (`PayrollController::updateRun`, `PayrollController::destroyRun`) block editing or deleting any non-`draft` pay run (`HTTP 422`).
- **Inline Validation:** Pay run edit, salary structure creation, staff assignment, loan issuance, and statutory rate forms validate inputs before submission and display accessible `role="alert"` inline errors.
- **CSV Formula Injection Protection:** Bank disbursement exports neutralize cells starting with `=`, `+`, `-`, or `@` per OWASP CSV export guidance.
- **Role Scoping:** `EMPLOYEE` users only see their own Payslips and Loans tabs; administrative payroll controls remain restricted to HR/PCCM/Super Admin roles.
