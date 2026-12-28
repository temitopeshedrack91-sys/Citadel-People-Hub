# Citadel People Hub — Payroll & Excel Workbook Reconciliation Report

**Audit Date:** 28 December 2026  
**Source Workbook Inspected:** `HRMS_Copy.xlsx` (`THE CITADEL SCHOOL OF GOVERNMENT _Payroll`, Sheets: `Summary` & `December Payroll`, 31 columns `A`–`AE`)  
**Authoritative Application Engine:** `backend/app/Domain/Payroll/Engine/PayrollCalculator.php` (PHP decimal-safe `Money` arithmetic)  
**Excel Reconciliation Interface:** `src/domain/payroll/citadelWorkbook.ts` + `backend/app/Http/Controllers/Api/PayrollController.php::importExcel()` / `processImportBatch()`

---

## 1. Architectural Source-of-Truth Rule

- **Source of Truth:** `App\Domain\Payroll\Engine\PayrollCalculator` on the Laravel backend is the sole authoritative engine for pay runs, monthly previews, payslips, tax/pension snapshots, mid-period exit proration, and maker-checker finalization.
- **Excel Role:** `src/domain/payroll/citadelWorkbook.ts` and `/api/v1/payroll/excel-import` + `/import-batches/{id}/process` operate strictly as an **import, export, and reconciliation interface** matching HR's physical workbook layout, feeding into draft `PayrollRun` records that still undergo full maker-checker approval before locking.

---

## 2. Entity Payroll Structure Verification

| Entity Profile | Emolument Split | Columns / Layout | Status |
|---|---|---|---|
| **CSOG** (`THE CITADEL SCHOOL OF GOVERNMENT`) | **40% Basic / 30% Housing / 30% Transport** | Exact 31-column layout (`A`–`AE`) + `Summary` executive remittance sheet | **Verified** (`CITADEL_PROFILE_SPLITS.CSOG` & `exportCitadelPayrollXlsx`) |
| **CGCC** (`THE CITADEL GLOBAL COMMUNITY CHURCH`) | **40% Basic / 25% Housing / 15% Transport / 10% Medical / 10% Other** | Preserved 5-component split mapped cleanly into the 31-column Citadel sheet (`Medical + Other` rolled into Col `J` for Excel parity while separated on CSV/API commit) | **Verified** (`CITADEL_PROFILE_SPLITS.CGCC` & `PayrollView.tsx::handleCommitWorksheet`) |

---

## 3. Binary Verification Against HR's Uploaded Workbook (`HRMS_Copy.xlsx`)

Direct Node/SheetJS inspection of the actual uploaded `.xlsx` file confirmed the following exact figures and repairs:

| Metric / Cell | Raw Uploaded Workbook Value | Root Cause in HR's File | Repaired Citadel Value | Reconciliation Result |
|---|---|---|---|---|
| `P7:S7` & `P8:S8` (BIK, Rent, NHF, NHIS) | 8 × `#NAME?` (`=#ref!*12`) | External sheet link deleted in source workbook | `0.00` (clean numeric; 8 errors reported in warning banner) | **PASS** — `repairedFormulaCount = 8` |
| Col `K` (`Total Monthly Gross`) | `18.00` (`Basic 5 + Housing 6 + Transport 7`) | Valid formula `SUM(F7:J7)` | `18.00` | **EXACT MATCH** |
| Col `N` (`Earning Per Day`) | `0.60` (`18 / 30`) | Valid formula `K7/L7` | `0.60` | **EXACT MATCH** |
| Col `O` (`December Gross`) | `18.00` (`0.60 * 30`) | Valid formula `N7*M7` | `18.00` | **EXACT MATCH** |
| Col `V` (`Monthly Pension` EE 8% BHT) | `1.44` (`8% * 18`) | PRA 2014 8% on BHT | `1.44` | **EXACT MATCH** (both `PayrollCalculator` & `citadelWorkbook.ts`) |
| Col `X` (`Monthly Tax` at 14.9071% ETR) | `2.68` | Explicit ETR override test row | `2.68` | **EXACT MATCH** (both `PayrollCalculator` & `citadelWorkbook.ts`) |
| Col `AA` (`Total Deductions`) | Row 7: `4.12`; Row 8 Total omitted `Y8` & `Z8` | Row 8 summed `V8+X8` only | Row 7: `4.12`; Footer formula repaired to `R{t}+V{t}+X{t}+Y{t}+Z{t}` | **PASS — REPAIRED** |
| Col `AB` (`Monthly Net Salary`) | `13.88` (`18.00 - 4.12`) | Valid `U7-AA7` | `13.88` | **EXACT MATCH** |
| Col `AC` (`Employer Pension` ER 10% BHT) | `1.80` (`10% * 18`) | PRA 2014 10% on BHT | `1.80` | **EXACT MATCH** |
| Col `AD` (`NSITF` 1% Period Gross) | Row 7: `0.18`; **Row 8 Total: `0.19` (BUG)** | `AD8 = SUM(AD6:AD7)` accidentally summed Row 6 header `1%` (`0.01`) | Row 7: `0.18`; **Footer & Summary: `0.18`** | **PASS — REPAIRED** (`0.01` header error eliminated) |
| `Summary!F5` (`Total Netpay`) | `13.88` | Links `AB8` | `13.88` (`='December Payroll'!AB{total}`) | **EXACT MATCH** |
| `Summary!F6` (`Total Pension & Tax`) | `5.92` (`1.44 + 2.68 + 1.80`) | Links `V8+X8+AC8` | `5.92` | **EXACT MATCH** |
| `Summary!F7` (`Total Other Deductions`) | `0.00` (omitted `R` & `Z` in source) | Missing NHF & Dev Levy in source formula | Formula repaired to `R{t}+Y{t}+Z{t}` (`0.00` for legacy row; exact sum when active) | **PASS — REPAIRED** |
| `Summary!F8` (`NSITF`) | **`0.19` (BUG)** | Propagated from `AD8` | **`0.18`** | **PASS — REPAIRED** |
| `Summary!F9` (`Total Grosspay` / Employer Cost) | `19.99` (off by `0.01`) | Propagated from `AD8` | **`19.98`** (`18.00 + 1.80 + 0.18 = 13.88 + 5.92 + 0 + 0.18`) | **EXACT DOUBLE-ENTRY BALANCE (`0.00` variance)** |

---

## 4. Independent Calculation Cross-Check (Backend `PayrollCalculator` vs Frontend `citadelWorkbook.ts`)

### Scenario A — Standard Monthly Staff (`₦1,000,000` CSOG Gross, 30/30 Days, Loan `₦50,000`, Dev Levy `₦5,000`, NHF 2.5% Enabled)
- Basic: `₦400,000.00` (40%), Housing: `₦300,000.00` (30%), Transport: `₦300,000.00` (30%), Total Monthly Gross: `₦1,000,000.00`
- Employee Pension (8% of BHT): `₦80,000.00` | Employer Pension (10% of BHT): `₦100,000.00`
- NHF (2.5% of Basic): `₦10,000.00` (included in `totalDeductions` and `Summary!F7` after `AUD-07` fix)
- NSITF (1% of Period Gross): `₦10,000.00`
- PITA CRA (Annual Gross `₦12,000,000`): `max(₦200,000, 1% * ₦12M) + 20% * (₦12M - ₦960k Pension - ₦120k NHF) = ₦200,000 + ₦2,184,000 = ₦2,384,000`
- Double-Entry Check (`AUD-07` verified in `citadelWorkbookAndHrFixes.test.ts`):
  `Total Netpay + Total Pension & Tax (EE + PAYE + ER) + Total Other Deductions (NHF + Loan + Dev Levy) + NSITF === Total Gross With Leave + Employer Pension + NSITF` (`₦0.00` variance).

### Scenario B — Mid-Period Proration (15 / 30 Days Worked, `₦1,000,000` Monthly Gross)
- Period Gross: `₦500,000.00`
- Employee Pension (8% of prorated BHT): `₦40,000.00` (Exported Excel formula `IF(L7>0,(F7+G7+H7)*(M7/L7)*0.08,0)` evaluates to `₦40,000.00`)
- Employer Pension (10% of prorated BHT): `₦50,000.00` (Exported Excel formula `IF(L7>0,(F7+G7+H7)*(M7/L7)*0.1,0)` evaluates to `₦50,000.00`)
- NSITF (1% of Period Gross): `₦5,000.00`

### Scenario C — Excel Import Commit Persistence (`AUD-04` Verified in `IndependentAuditRegressionTest.php`)
- Imported row (`Basic 200k`, `Housing 150k`, `Transport 150k`, `Leave Allowance 50k`, `PAYE 45k`, `Pension EE 40k`, `NHF 5k`, `Loan 10k`, `ER Pension 50k`, `NSITF 5k`):
  - `payroll_runs.created_by` = importer user ID (enforces maker-checker `403` on self-approval)
  - `payroll_runs.entity_id` = canonical `entity-csog`, `run_type = 'regular'`
  - `payroll_items.basic_salary = 200,000.00`, `allowance_total = 350,000.00` (includes Leave Allowance), `nhf_deduction = 5,000.00`, `employer_pf_contribution = 50,000.00`, `nsitf_contribution = 5,000.00`, `total_deduction = 100,000.00`, `net_payable = 450,000.00`.

---

## 5. Statutory Assumptions Requiring Finance & Legal Sign-Off (Do Not Hardcode Changes Without Authorization)

1. **Active Nigerian Tax Regime (`NG-PITA-2020` vs `NG-NTA-2026-DRAFT`):** Both rule sets are seeded in `payroll_tax_rule_sets` with `verified_by_legal = false` and `verified_by_finance = false`. Finance and Legal must formally verify the active rule set via `POST /api/v1/payroll/tax-rules/{code}/verify` before live production payroll finalization.
2. **NHF Deduction Policy:** Confirm per entity (CGCC, CSOG, Holdings) whether 2.5% NHF on Basic is actively withheld from all staff or opt-in/exempt (e.g., CSOG's attached sample workbook had NHF `#NAME?` / `0`, while default statutory settings enable 2.5% NHF).
3. **NSITF Base (`Period Gross` vs `Total Gross with Leave`):** Both HR's attached workbook (`AD7 = O7 * 0.01`) and Citadel compute 1% NSITF on `Period Gross` (excluding Leave Allowance). Confirm with Finance whether Leave Allowance is excluded under Citadel's NSITF remittance schedule.
4. **Development Levy Treatment:** Currently mapped as a per-employee deduction (`Col Z` in Excel, `other_deduction` / `attendance_penalty` on import). Confirm whether Development Levy is an annual fixed state levy (e.g., Lagos `₦100`/yr) or a monthly internal deduction so Payroll configures the exact recurring deduction rule.
5. **Non-Nigerian Entities:** Entities with `country_code != 'NG'` have no invented statutory rates; Finance/Legal must supply verified tax brackets and social security rules before running live payroll for international entities.
