import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_NIGERIAN_STATUTORY_RATES,
  formatNaira,
  roundNaira,
  validateStatutoryRates,
  calculateEstimatedGross,
  calculateNigerianStatutoryDeductions,
  calculateLoanRepayment,
  buildBankDisbursementCsv,
} from '../domain/payroll/statutoryCalculator';
import {
  CITADEL_SEED_STAFF_PROFILES,
  loadStatutoryRates,
  saveStatutoryRates,
  resetStatutoryRates,
  lookupStaffBankDetails,
} from '../services/payrollStorage';

describe('Nigerian Statutory Payroll Calculator', () => {
  it('formats Nigerian Naira with thousands separators and two decimals', () => {
    expect(formatNaira(0)).toBe('₦0.00');
    expect(formatNaira(1250500.5)).toBe('₦1,250,500.50');
    expect(formatNaira(undefined)).toBe('₦0.00');
    expect(formatNaira(null)).toBe('₦0.00');
    expect(roundNaira(10.005)).toBe(10.01);
  });

  it('computes Estimated Gross as Basic + Allowances + Overtime - Unpaid Leave Deduction', () => {
    const clean = calculateEstimatedGross({
      basicSalary: 500_000,
      allowances: 250_000,
      approvedOvertimeAmount: 35_000,
      unpaidLeaveDeduction: 0,
    });
    expect(clean.estimatedGross).toBe(785_000);
    expect(clean.unpaidLeaveDeduction).toBe(0);

    const withExplicitDeduction = calculateEstimatedGross({
      basicSalary: 500_000,
      allowances: 250_000,
      approvedOvertimeAmount: 20_000,
      unpaidLeaveDeduction: 34_090.91,
    });
    expect(withExplicitDeduction.estimatedGross).toBe(735_909.09);

    const withUnpaidDays = calculateEstimatedGross({
      basicSalary: 440_000,
      allowances: 220_000,
      approvedOvertimeAmount: 10_000,
      unpaidLeaveDays: 2,
      workingDaysPerMonth: 22,
    });
    // Daily rate = 660,000 / 22 = 30,000; 2 days = 60,000
    expect(withUnpaidDays.unpaidLeaveDeduction).toBe(60_000);
    expect(withUnpaidDays.estimatedGross).toBe(610_000);

    const clampedZero = calculateEstimatedGross({
      basicSalary: 100_000,
      allowances: 0,
      approvedOvertimeAmount: 0,
      unpaidLeaveDeduction: 250_000,
    });
    expect(clampedZero.estimatedGross).toBe(0);
  });

  it('computes PITA progressive PAYE, PRA 2014 8%/10% Pension, and 2.5% NHF accurately', () => {
    // Basic 400k, Housing 250k, Transport 150k, Other 200k => Gross 1,000,000/mo (12,000,000/yr)
    const breakdown = calculateNigerianStatutoryDeductions(
      {
        basicSalary: 400_000,
        allowances: 600_000,
        housingAllowance: 250_000,
        transportAllowance: 150_000,
      },
      DEFAULT_NIGERIAN_STATUTORY_RATES
    );

    // Pensionable base = 400k + 250k + 150k = 800,000
    expect(breakdown.pensionableBase).toBe(800_000);
    expect(breakdown.pensionEmployee).toBe(64_000); // 8%
    expect(breakdown.pensionEmployer).toBe(80_000); // 10%
    expect(breakdown.nhfDeduction).toBe(10_000); // 2.5% of 400k basic

    // Annual Gross = 12,000,000; Tax-exempt = (64,000 + 10,000) * 12 = 888,000
    // Gross after tax-exempt (Finance Act 2020) = 11,112,000
    // CRA = max(200,000, 1% of 11.112M = 111,120) + 20% of 11.112M (2,222,400) = 2,422,400
    expect(breakdown.annualGross).toBe(12_000_000);
    expect(breakdown.consolidatedReliefAllowance).toBe(2_422_400);

    // Annual Taxable Income = 12,000,000 - 888,000 - 2,422,400 = 8,689,600
    expect(breakdown.annualTaxableIncome).toBe(8_689_600);

    // Progressive PAYE on 8,689,600:
    // 300k*7% (21,000) + 300k*11% (33,000) + 500k*15% (75,000) + 500k*19% (95,000)
    // + 1,600k*21% (336,000) + 5,489.6k*24% (1,317,504) = 1,877,504 / 12 = 156,458.67
    expect(breakdown.payeTax).toBe(156_458.67);
    expect(breakdown.totalStatutoryDeductions).toBe(roundNaira(156_458.67 + 64_000 + 10_000));
  });

  it('enforces PITA 1% minimum annual tax floor for low earners and respects custom rate toggles', () => {
    // Low earner: ₦25,000/mo = ₦300,000/yr; CRA = 200k + 60k = 260k; taxable low => 1% floor = ₦3,000/yr = ₦250/mo
    const lowEarner = calculateNigerianStatutoryDeductions(
      { basicSalary: 25_000, allowances: 0 },
      { ...DEFAULT_NIGERIAN_STATUTORY_RATES, nhfEnabled: false }
    );
    expect(lowEarner.nhfDeduction).toBe(0);
    expect(lowEarner.payeTax).toBe(250);

    // Flat PAYE override + basic_only pension
    const customFlat = calculateNigerianStatutoryDeductions(
      { basicSalary: 500_000, allowances: 200_000 },
      {
        ...DEFAULT_NIGERIAN_STATUTORY_RATES,
        payeMode: 'flat',
        payeFlatRatePercent: 12,
        pensionBasis: 'basic_only',
        nhfEnabled: false,
      }
    );
    expect(customFlat.pensionableBase).toBe(500_000);
    expect(customFlat.pensionEmployee).toBe(40_000);
    expect(customFlat.nhfDeduction).toBe(0);
    expect(customFlat.payeTax).toBeGreaterThan(0);
  });

  it('validates statutory rate bounds and rejects invalid configurations', () => {
    expect(validateStatutoryRates(DEFAULT_NIGERIAN_STATUTORY_RATES)).toEqual([]);

    const errors = validateStatutoryRates({
      ...DEFAULT_NIGERIAN_STATUTORY_RATES,
      pensionEmployeePercent: 60,
      pensionEmployerPercent: -1,
      nhfRatePercent: 25,
      payeFlatRatePercent: 55,
      payeMinimumTaxPercent: 15,
      standardWorkingDaysPerMonth: 0,
    });
    expect(errors.length).toBeGreaterThanOrEqual(6);
  });

  it('calculates loan repayments accurately, clamping final balances and marking completion', () => {
    const midCycle = calculateLoanRepayment({
      remainingBalance: 200_000,
      monthlyInstallment: 25_000,
      paidInstallments: 2,
      totalInstallments: 10,
    });
    expect(midCycle.deductedAmount).toBe(25_000);
    expect(midCycle.remainingBalance).toBe(175_000);
    expect(midCycle.paidInstallments).toBe(3);
    expect(midCycle.isFullyRepaid).toBe(false);

    const finalPartial = calculateLoanRepayment({
      remainingBalance: 12_500,
      monthlyInstallment: 25_000,
      paidInstallments: 9,
      totalInstallments: 10,
    });
    expect(finalPartial.deductedAmount).toBe(12_500);
    expect(finalPartial.remainingBalance).toBe(0);
    expect(finalPartial.paidInstallments).toBe(10);
    expect(finalPartial.isFullyRepaid).toBe(true);

    const zeroRemaining = calculateLoanRepayment({
      remainingBalance: 0,
      monthlyInstallment: 25_000,
      paidInstallments: 10,
      totalInstallments: 10,
    });
    expect(zeroRemaining.deductedAmount).toBe(0);
    expect(zeroRemaining.paidInstallments).toBe(10);
    expect(zeroRemaining.isFullyRepaid).toBe(true);
  });

  it('generates RFC 4180 formula-safe bank disbursement CSV preserving entity staff codes', () => {
    const csv = buildBankDisbursementCsv([
      {
        runNumber: 'PR-2026-12',
        payDate: '2026-12-28',
        staffId: 'CGCC-001',
        employeeName: 'Dr. Bukola Adeleke',
        department: 'People, Culture & Change',
        bankName: 'Access Bank',
        accountNumber: '0045123401',
        grossPay: 1_200_000,
        totalDeductions: 210_500.5,
        netPay: 989_499.5,
        narration: '=HYPERLINK("bad") Salary',
      },
      {
        runNumber: 'PR-2026-12',
        payDate: '2026-12-28',
        staffId: 'CSOG-002',
        employeeName: 'Adaobi Nwosu',
        department: 'Academy & Programmes',
        bankName: 'United Bank for Africa',
        accountNumber: '1022984509',
        grossPay: 570_000,
        totalDeductions: 82_000,
        netPay: 488_000,
        narration: 'December 2026 Salary',
      },
    ]);

    expect(csv).toContain('"Run Code","Pay Date","Staff Code","Beneficiary Name"');
    expect(csv).toContain('"CGCC-001","Dr. Bukola Adeleke"');
    expect(csv).toContain('"CSOG-002","Adaobi Nwosu"');
    expect(csv).toContain('"989499.50"');
    // Formula injection must be neutralized with leading apostrophe
    expect(csv).toContain(`"'=HYPERLINK(""bad"") Salary"`);
  });
});

describe('Isolated Payroll Storage Adapter', () => {
  beforeEach(() => {
    resetStatutoryRates();
  });

  it('seeds all 10 Citadel multi-entity staff profiles with CGCC and CSOG codes', () => {
    expect(CITADEL_SEED_STAFF_PROFILES).toHaveLength(10);
    expect(CITADEL_SEED_STAFF_PROFILES.some((s) => s.staffId === 'CGCC-001')).toBe(true);
    expect(CITADEL_SEED_STAFF_PROFILES.some((s) => s.staffId === 'CSOG-002')).toBe(true);
    expect(lookupStaffBankDetails('CGCC-001').bankName).toBe('Access Bank');
    expect(lookupStaffBankDetails('CGCC/001').bankName).toBe('Access Bank');
  });

  it('persists updated statutory rates to localStorage and supports reset', () => {
    const initial = loadStatutoryRates();
    expect(initial.pensionEmployeePercent).toBe(8);
    expect(initial.nhfRatePercent).toBe(2.5);

    saveStatutoryRates({
      ...initial,
      pensionEmployeePercent: 9,
      nhfRatePercent: 3,
    });

    const reloaded = loadStatutoryRates();
    expect(reloaded.pensionEmployeePercent).toBe(9);
    expect(reloaded.nhfRatePercent).toBe(3);

    expect(() =>
      saveStatutoryRates({ ...initial, pensionEmployeePercent: 99 })
    ).toThrow(/between 0% and 50%/i);

    const reset = resetStatutoryRates();
    expect(reset.pensionEmployeePercent).toBe(8);
    expect(loadStatutoryRates().pensionEmployeePercent).toBe(8);
  });
});
