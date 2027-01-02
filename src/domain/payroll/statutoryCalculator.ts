/**
 * Citadel People Hub — Nigerian Statutory Payroll Calculation Module
 * ==================================================================
 * Standard Nigerian statutory rates applied by default (all editable via Settings):
 *
 * 1. PAYE Income Tax (Personal Income Tax Act [PITA] as amended by Finance Act 2020):
 *    - Tax-exempt deductions subtracted before taxable income: Employee Pension + NHF.
 *    - Consolidated Relief Allowance (CRA): max(₦200,000/yr, 1% of Annual Gross) + 20% of Annual Gross.
 *    - Annual progressive tax bands:
 *        * First ₦300,000         ->  7%
 *        * Next  ₦300,000         -> 11%
 *        * Next  ₦500,000         -> 15%
 *        * Next  ₦500,000         -> 19%
 *        * Next  ₦1,600,000       -> 21%
 *        * Above ₦3,200,000       -> 24%
 *    - Minimum annual tax floor: 1% of Annual Gross (when enabled).
 *    - Monthly PAYE = Annual PAYE / 12.
 *    - Optional flat-rate override mode is supported if HR configures a simplified percentage.
 *
 * 2. Pension Contribution (Pension Reform Act 2014):
 *    - Employee contribution: 8.0% of pensionable pay (Basic + Housing + Transport, or Basic when unsplit).
 *    - Employer contribution: 10.0% of pensionable pay (recorded in Provident Fund / Pension Pool, not deducted from Net).
 *
 * 3. National Housing Fund (NHF Act):
 *    - Employee contribution: 2.5% of Basic Salary (toggleable and rate-editable).
 *
 * 4. Estimated Gross Formula:
 *    Estimated Gross = Basic Salary + Allowances + Approved Overtime − Unpaid Leave Deduction.
 */

export interface PayeBracket {
  /** Annual band size in NGN; null means unlimited (top band). */
  limit: number | null;
  /** Rate in percentage (e.g. 7 for 7%). */
  ratePercent: number;
}

export interface StatutoryRateSettings {
  payeMode: 'progressive' | 'flat';
  payeFlatRatePercent: number;
  payeMinimumTaxPercent: number;
  payeBrackets: PayeBracket[];
  pensionEmployeePercent: number;
  pensionEmployerPercent: number;
  pensionBasis: 'basic_housing_transport' | 'basic_only';
  nhfEnabled: boolean;
  nhfRatePercent: number;
  standardWorkingDaysPerMonth: number;
  updatedAt?: string;
}

export const DEFAULT_NIGERIAN_STATUTORY_RATES: StatutoryRateSettings = {
  payeMode: 'progressive',
  payeFlatRatePercent: 10,
  payeMinimumTaxPercent: 1,
  payeBrackets: [
    { limit: 300_000, ratePercent: 7 },
    { limit: 300_000, ratePercent: 11 },
    { limit: 500_000, ratePercent: 15 },
    { limit: 500_000, ratePercent: 19 },
    { limit: 1_600_000, ratePercent: 21 },
    { limit: null, ratePercent: 24 },
  ],
  pensionEmployeePercent: 8,
  pensionEmployerPercent: 10,
  pensionBasis: 'basic_housing_transport',
  nhfEnabled: true,
  nhfRatePercent: 2.5,
  standardWorkingDaysPerMonth: 22,
};

export interface StatutoryInput {
  basicSalary: number;
  allowances: number;
  housingAllowance?: number;
  transportAllowance?: number;
  overtimeAmount?: number;
  unpaidLeaveDeduction?: number;
}

export interface StatutoryBreakdown {
  estimatedGross: number;
  pensionableBase: number;
  pensionEmployee: number;
  pensionEmployer: number;
  nhfDeduction: number;
  annualGross: number;
  consolidatedReliefAllowance: number;
  annualTaxableIncome: number;
  payeTax: number;
  totalStatutoryDeductions: number;
}

export interface EstimatedGrossInput {
  basicSalary: number;
  allowances: number;
  approvedOvertimeAmount: number;
  unpaidLeaveDays?: number;
  unpaidLeaveDeduction?: number;
  workingDaysPerMonth?: number;
}

export interface EstimatedGrossResult {
  basicSalary: number;
  allowances: number;
  approvedOvertimeAmount: number;
  unpaidLeaveDeduction: number;
  estimatedGross: number;
}

export interface LoanRepaymentResult {
  scheduledInstallment: number;
  deductedAmount: number;
  previousBalance: number;
  remainingBalance: number;
  paidInstallments: number;
  isFullyRepaid: boolean;
}

export function roundNaira(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function formatNaira(amount?: number | null): string {
  const safe = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  return `₦${safe.toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Validates statutory rate configuration before saving.
 * Returns an array of human-readable inline validation errors (empty when valid).
 */
export function validateStatutoryRates(rates: StatutoryRateSettings): string[] {
  const errors: string[] = [];
  if (rates.pensionEmployeePercent < 0 || rates.pensionEmployeePercent > 50) {
    errors.push('Employee pension rate must be between 0% and 50%.');
  }
  if (rates.pensionEmployerPercent < 0 || rates.pensionEmployerPercent > 50) {
    errors.push('Employer pension rate must be between 0% and 50%.');
  }
  if (rates.nhfRatePercent < 0 || rates.nhfRatePercent > 20) {
    errors.push('NHF rate must be between 0% and 20%.');
  }
  if (rates.payeFlatRatePercent < 0 || rates.payeFlatRatePercent > 50) {
    errors.push('Flat PAYE rate must be between 0% and 50%.');
  }
  if (rates.payeMinimumTaxPercent < 0 || rates.payeMinimumTaxPercent > 10) {
    errors.push('PAYE minimum tax floor must be between 0% and 10%.');
  }
  if (rates.standardWorkingDaysPerMonth < 1 || rates.standardWorkingDaysPerMonth > 31) {
    errors.push('Standard working days per month must be between 1 and 31.');
  }
  if (rates.payeBrackets.some((b) => b.ratePercent < 0 || b.ratePercent > 60)) {
    errors.push('Every PAYE bracket percentage must be between 0% and 60%.');
  }
  return errors;
}

/**
 * Calculates Estimated Gross:
 *   Estimated Gross = Basic Salary + Allowances + Approved Overtime − Unpaid Leave Deduction
 */
export function calculateEstimatedGross(input: EstimatedGrossInput): EstimatedGrossResult {
  const basicSalary = Math.max(0, roundNaira(Number(input.basicSalary) || 0));
  const allowances = Math.max(0, roundNaira(Number(input.allowances) || 0));
  const approvedOvertimeAmount = Math.max(0, roundNaira(Number(input.approvedOvertimeAmount) || 0));

  let unpaidLeaveDeduction = 0;
  if (typeof input.unpaidLeaveDeduction === 'number' && Number.isFinite(input.unpaidLeaveDeduction)) {
    unpaidLeaveDeduction = Math.max(0, roundNaira(input.unpaidLeaveDeduction));
  } else if (typeof input.unpaidLeaveDays === 'number' && input.unpaidLeaveDays > 0) {
    const daysInMonth = input.workingDaysPerMonth && input.workingDaysPerMonth > 0
      ? input.workingDaysPerMonth
      : DEFAULT_NIGERIAN_STATUTORY_RATES.standardWorkingDaysPerMonth;
    const dailyRate = (basicSalary + allowances) / daysInMonth;
    unpaidLeaveDeduction = roundNaira(dailyRate * input.unpaidLeaveDays);
  }

  const rawGross = basicSalary + allowances + approvedOvertimeAmount - unpaidLeaveDeduction;
  return {
    basicSalary,
    allowances,
    approvedOvertimeAmount,
    unpaidLeaveDeduction,
    estimatedGross: Math.max(0, roundNaira(rawGross)),
  };
}

/**
 * Computes Nigerian statutory deductions (PAYE, Employee/Employer Pension, NHF)
 * for a single monthly pay period using the supplied rate settings.
 */
export function calculateNigerianStatutoryDeductions(
  input: StatutoryInput,
  rates: StatutoryRateSettings = DEFAULT_NIGERIAN_STATUTORY_RATES
): StatutoryBreakdown {
  const grossCalc = calculateEstimatedGross({
    basicSalary: input.basicSalary,
    allowances: input.allowances,
    approvedOvertimeAmount: input.overtimeAmount ?? 0,
    unpaidLeaveDeduction: input.unpaidLeaveDeduction ?? 0,
    workingDaysPerMonth: rates.standardWorkingDaysPerMonth,
  });

  const estimatedGross = grossCalc.estimatedGross;
  const basic = grossCalc.basicSalary;

  // Determine pensionable base (Basic + Housing + Transport per PRA 2014, falling back cleanly)
  const housing = input.housingAllowance ?? 0;
  const transport = input.transportAllowance ?? 0;
  const hasSplitBht = housing > 0 || transport > 0;
  const pensionableBase =
    rates.pensionBasis === 'basic_only'
      ? basic
      : hasSplitBht
        ? roundNaira(basic + housing + transport)
        : roundNaira(Math.min(estimatedGross, basic + grossCalc.allowances * 0.65));

  const pensionEmployee = roundNaira(pensionableBase * (rates.pensionEmployeePercent / 100));
  const pensionEmployer = roundNaira(pensionableBase * (rates.pensionEmployerPercent / 100));
  const nhfDeduction = rates.nhfEnabled
    ? roundNaira(basic * (rates.nhfRatePercent / 100))
    : 0;

  const annualGross = roundNaira(estimatedGross * 12);
  const annualTaxExempt = roundNaira((pensionEmployee + nhfDeduction) * 12);
  // Finance Act 2020 (PITA amendment): CRA applies to gross income AFTER deducting tax-exempt items (Pension & NHF)
  const grossAfterExempt = Math.max(0, roundNaira(annualGross - annualTaxExempt));
  const craFixed = Math.max(200_000, grossAfterExempt * 0.01);
  const consolidatedReliefAllowance = roundNaira(craFixed + grossAfterExempt * 0.2);
  const annualTaxableIncome = Math.max(
    0,
    roundNaira(annualGross - annualTaxExempt - consolidatedReliefAllowance)
  );

  let annualPaye = 0;
  if (annualGross > 0) {
    if (rates.payeMode === 'flat') {
      annualPaye = roundNaira(annualTaxableIncome * (rates.payeFlatRatePercent / 100));
    } else {
      let remaining = annualTaxableIncome;
      for (const bracket of rates.payeBrackets) {
        if (remaining <= 0) break;
        const slice = bracket.limit === null ? remaining : Math.min(remaining, bracket.limit);
        annualPaye += slice * (bracket.ratePercent / 100);
        remaining -= slice;
      }
      const minimumAnnualTax = annualGross * (rates.payeMinimumTaxPercent / 100);
      if (annualPaye < minimumAnnualTax) {
        annualPaye = minimumAnnualTax;
      }
    }
  }

  const payeTax = roundNaira(annualPaye / 12);
  const totalStatutoryDeductions = roundNaira(payeTax + pensionEmployee + nhfDeduction);

  return {
    estimatedGross,
    pensionableBase,
    pensionEmployee,
    pensionEmployer,
    nhfDeduction,
    annualGross,
    consolidatedReliefAllowance,
    annualTaxableIncome,
    payeTax,
    totalStatutoryDeductions,
  };
}

/**
 * Calculates a single cycle loan repayment clamped to the remaining balance.
 */
export function calculateLoanRepayment(params: {
  remainingBalance: number;
  monthlyInstallment: number;
  paidInstallments: number;
  totalInstallments: number;
}): LoanRepaymentResult {
  const previousBalance = Math.max(0, roundNaira(params.remainingBalance));
  const scheduledInstallment = Math.max(0, roundNaira(params.monthlyInstallment));
  const deductedAmount = roundNaira(Math.min(previousBalance, scheduledInstallment));
  const remainingBalance = Math.max(0, roundNaira(previousBalance - deductedAmount));
  const paidInstallments =
    deductedAmount > 0
      ? Math.min(params.totalInstallments || params.paidInstallments + 1, params.paidInstallments + 1)
      : params.paidInstallments;
  const isFullyRepaid = remainingBalance <= 0.009;

  return {
    scheduledInstallment,
    deductedAmount,
    previousBalance,
    remainingBalance: isFullyRepaid ? 0 : remainingBalance,
    paidInstallments,
    isFullyRepaid,
  };
}

export interface BankDisbursementRow {
  runNumber: string;
  payDate: string;
  staffId: string;
  employeeName: string;
  department: string;
  bankName: string;
  accountNumber: string;
  grossPay: number;
  totalDeductions: number;
  netPay: number;
  narration: string;
}

const escapeCsvCell = (value: string | number): string => {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula injection (=, +, -, @)
  const neutralized = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
};

/**
 * Builds an RFC 4180 formula-safe bank disbursement CSV for a selected pay run.
 */
export function buildBankDisbursementCsv(rows: BankDisbursementRow[]): string {
  const headers = [
    'Run Code',
    'Pay Date',
    'Staff Code',
    'Beneficiary Name',
    'Entity / Department',
    'Bank Name',
    'Account Number',
    'Gross Pay (NGN)',
    'Total Deductions (NGN)',
    'Net Disbursement (NGN)',
    'Narration',
  ];

  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) =>
      [
        r.runNumber,
        r.payDate,
        r.staffId,
        r.employeeName,
        r.department,
        r.bankName,
        r.accountNumber,
        roundNaira(r.grossPay).toFixed(2),
        roundNaira(r.totalDeductions).toFixed(2),
        roundNaira(r.netPay).toFixed(2),
        r.narration,
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];

  return lines.join('\n');
}
