# Citadel People Hub — Payroll Engine Validation Report

**Authoritative Engine:** `backend/app/Domain/Payroll/Engine/PayrollCalculator.php`  
**Service Facade:** `backend/app/Services/PayrollService.php` + `backend/app/Services/PayrollTaxRuleService.php`  
**Validation Date:** 28 December 2026

---

## 1. Consolidation Summary (Split-Brain Elimination)

Before remediation, Citadel People Hub had three divergent calculators:
1. `PayrollService` (flat `%` on basic salary, NGN-only overtime, arbitrary `SalaryTemplate::first()` fallback).
2. `App\Domain\Payroll\Engine\PayrollCalculator` (integer minor-unit `Money`, progressive brackets, reliefs, statutory rules — unused by UI).
3. Client-side `src/domain/payroll/statutoryCalculator.ts` reading `localStorage`.

**Post-Remediation Architecture:**
- `PayrollService::calculateEmployeeSnapshot()` constructs a `CalculationInput` and delegates **every** gross-to-net computation (both `generatePayrollRun()` and `getMonthlySummary()`) to `App\Domain\Payroll\Engine\PayrollCalculator`.
- `PayrollEngineController` and `PayrollController` both resolve rules through `PayrollTaxRuleService` backed by the `payroll_tax_rule_sets` table (lazily seeded from `config/payroll_rules.php`).
- Every `payroll_items` row persists its complete reconciled snapshot (`snapshot_payload`, `tax_rule_code`, `tax_rule_hash`, `nhf_deduction`, `nsitf_contribution`, `proration_factor`, `currency`), ensuring Payslips, Payroll Run totals, and Bank Disbursement CSV exports reconcile to the exact minor unit (kobo/cent).
- `src/services/payrollStorage.ts` hydrates statutory settings from `GET /api/v1/payroll/tax-rules` and persists edits via `PUT /api/v1/payroll/tax-rules/{code}` whenever `VITE_API_BASE_URL` is configured.

---

## 2. Validated Calculation Scenarios & Edge Cases

All scenarios below are verified by automated PHPUnit tests (`PayrollEngineTest`, `PayrollApiTest`, `PhaseASecurityAndIntegrityTest`, `PhaseBPayrollConsolidationTest`, `PhaseCLeaveConsolidationTest`):

| Scenario | Expected Behavior | Verification Test | Result |
|---|---|---|---|
| **Missing Salary Assignment (`PAY-04`)** | Reject run with HTTP `422`, list every affected employee in `missing_assignments`, create zero `payroll_runs` rows. Never fall back to `SalaryTemplate::first()`. | `PhaseASecurityAndIntegrityTest::test_pay04_missing_salary_assignment_rejects_run_with_422_and_zero_partial_run` | **PASS** |
| **Monthly Preview vs Generated Run Parity (`PAY-01`, `PAY-04`)** | Monthly Preview (`GET /payroll/monthly-summary`) and generated Pay Run (`POST /payroll/runs`) produce identical `gross_salary`, `unpaidLeaveDeduction`, `tax_deduction`, `provident_fund_deduction`, `nhf_deduction`, and `net_payable`. | `PhaseBPayrollConsolidationTest::test_pay01_and_pay04_monthly_preview_reconciles_with_generated_payroll_run` | **PASS** |
| **Progressive PAYE, PRA 2014 Pension (8% EE / 10% ER on BHT), NHF (2.5% Basic), NSITF (1% Gross)** | Integer minor-unit (`Money`) calculation with half-up/half-even rounding, CRA relief, 7%–24% progressive bands, and 1% minimum tax floor. | `PayrollEngineTest`, `PhaseBPayrollConsolidationTest` | **PASS** |
| **Multi-Currency Overtime & Auditable FX (`PAY-02`)** | Native entity currency overtime (`GHS`, `NGN`, etc.) included automatically. Foreign overtime with explicit `fx_rate_to_payroll` / `converted_amount` / run `fx_rates` converted cleanly; unconverted foreign overtime flagged in `foreignOvertimePendingFx` and never summed 1:1. | `PhaseBPayrollConsolidationTest::test_pay02_db_tax_rules_verification_gate_and_multi_currency_overtime_fx` | **PASS** |
| **Unverified Statutory Rule Finalization Gate (`PAY-02`)** | Updating a DB tax rule bumps `version`, recomputes SHA-256 `rule_hash`, and resets `verified_by_legal` + `verified_by_finance` to `false`. Finalization fails `422` until both Legal & Finance verify OR an authorized audited exception (`allow_unverified_tax_rules=true` + `exception_reason`) is logged. | `PhaseBPayrollConsolidationTest::test_pay02_db_tax_rules_verification_gate_and_multi_currency_overtime_fx` | **PASS** |
| **Mid-Period Exit Proration (`PAY-03`)** | Finalizing offboarding persists `employees.termination_date = proposed_last_day` and creates a `'termination'` `EmployeeProrationRecord`. Final period includes the leaver with exact working-day proration; next period excludes them automatically. | `PhaseBPayrollConsolidationTest::test_pay03_mid_period_offboarding_persists_termination_date_and_prorates_final_pay` | **PASS** |
| **Unpaid Leave Working-Day Parity (`LVE-01`)** | Unpaid leave deduction uses `WorkingDayCalculator` (entity weekend days + entity/country holidays) matching the exact day count deducted by `LeaveWorkflowService` and synced to Attendance. | `PhaseCLeaveConsolidationTest::test_lve01_shared_working_day_calculator_handles_country_weekends_holidays_and_payroll_consistency` | **PASS** |
| **Maker-Checker Approval & Adjustment Runs (`PAY-05`)** | `draft -> submitted -> approved -> processed`. Creator/submitter receives `403` on self-approval and self-finalization. Finalized run is immutable (`422` on edit/delete); adjustments create linked `run_type='adjustment'` child runs. | `PayrollApiTest`, `PhaseASecurityAndIntegrityTest` | **PASS** |
| **Entity-Scoped Multi-Entity Runs (`EMP-03`, `PAY-05`)** | Separate CGCC, CSOG, and Holdings runs can coexist for the exact same pay period using alias-safe `Entity::matchingEntityIds()`. | `PhaseASecurityAndIntegrityTest::test_emp03_and_pay05_alias_safe_entity_filtering_across_modules` | **PASS** |

---

## 3. Statutory Rule Governance Notice (No Unverified Rates Fabricated)

- **`NG-PITA-2020`** (Nigerian Personal Income Tax Act CRA + 7%–24% progressive bands, 1% minimum tax floor, PRA 2014 8% EE / 10% ER on Basic+Housing+Transport, 2.5% NHF on Basic, 1% NSITF ER on Gross) is seeded with `verified_by_legal = false`, `verified_by_finance = false`.
- **`NG-NTA-2026-DRAFT`** (placeholder configuration for Nigeria Tax Act 2025 transition) is seeded unverified (`verified_by_legal = false`, `verified_by_finance = false`) and requires formal Legal & Finance review before activation.
- **Non-Nigerian Jurisdictions (e.g., GH, UK, US, KE):** Zero rates were fabricated in code. Before launching payroll for any international entity, Finance & Legal must submit the verified rule payload via `PUT /api/v1/payroll/tax-rules/{code}` and record dual sign-off via `POST /api/v1/payroll/tax-rules/{code}/verify`.
