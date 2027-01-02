/**
 * Official Citadel Multi-Entity Payroll Workbook Engine (`Summary` + `<Month> Payroll`)
 * =====================================================================================
 * Implements exact 1:1 fidelity with the official Citadel HR Excel Payroll Workbook
 * (e.g., `THE CITADEL SCHOOL OF GOVERNMENT _Payroll` / `HRMS_Copy.xlsx`):
 *
 * Sheet 1: `Summary`
 *   1. Total Netpay            = SUM(Monthly Net Salary [Col AB])
 *   2. Total Pension & Tax     = SUM(Monthly Pension [V] + Monthly Tax [X] + Employer Pension [AC])
 *   3. Total Other Deductions  = SUM(NHF [R] + Loan Deduction [Y] + Development Levy [Z])
 *   4. NSITF                   = SUM(NSITF [AD])
 *   5. Total Grosspay          = SUM(1..4) (Total Cost to Employer)
 *
 * Sheet 2: `<Month> Payroll` (31 Columns: A through AE)
 *   - EMOLUMENT (A..K): S/N, No of months worked, Role, Surname, First name,
 *     Basic (40%), Housing (30% CSOG / 25% CGCC), Transport D (30% CSOG / 15% CGCC),
 *     Benefit in Kind, Other Allowance, Total Monthly Gross Emolument
 *   - PRORATION, RELIEFS & LEAVE (L..U): No of Days in Month, No of Days worked,
 *     Earning Per Day (=K/L), Period Gross (=N*M), BIK (Annual), Rent Paid (Annual),
 *     NHF, NHIS, Leave Allowance, Total Gross Emolument with Leave (=O+T)
 *   - DEDUCTIONS (V..AB): Monthly Pension (8% of prorated Basic+Housing+Transport),
 *     PAYE ETR (%), Monthly Tax, Loan Deduction, Development Levy Deduction,
 *     Total Deductions (=R+V+X+Y+Z), Monthly Net Salary (=U-AA)
 *   - BENEFITS (AC..AE): Employer Pension (10% of prorated Basic+Housing+Transport),
 *     NSITF (1% of Period Gross), Total Benefit (=AC+AD)
 *
 * Spreadsheet Formula Repairs Automatically Enforced:
 *   1. Replaces broken `#NAME?` / `=#ref!*12` cells (Cols P..S in legacy sheet) with clean numeric values.
 *   2. Fixes `AD8` total so it NEVER sums Row 6 header `1%` (`0.01`) into the NSITF total.
 *   3. Fixes `AA8` total deduction formula to include Loan Deduction (`Y`) + Development Levy (`Z`).
 */

import * as XLSX from 'xlsx';
import {
  calculateNigerianStatutoryDeductions,
  DEFAULT_NIGERIAN_STATUTORY_RATES,
  type StatutoryRateSettings,
} from './statutoryCalculator';

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export type CitadelTemplateProfile = 'CSOG' | 'CGCC';

export interface CitadelPayrollRow {
  sn: number;
  staffId: string;
  monthsWorked: number;
  role: string;
  department: string;
  surname: string;
  firstName: string;
  fullName: string;
  // EMOLUMENT (F..K)
  basic: number;
  housing: number;
  transport: number;
  medical: number;
  benefitInKind: number;
  otherAllowance: number;
  totalMonthlyGross: number;
  // PRORATION & RELIEFS (L..U)
  daysInMonth: number;
  daysWorked: number;
  earningPerDay: number;
  periodGross: number;
  annualBik: number;
  rentPaid: number;
  nhf: number;
  nhis: number;
  leaveAllowance: number;
  totalGrossWithLeave: number;
  // DEDUCTIONS (V..AB)
  monthlyPension: number;
  voluntaryPension: number;
  payeEtr: number; // Percentage with 4 decimals, e.g. 14.9071
  monthlyTax: number;
  loanDeduction: number;
  developmentLevy: number;
  attendancePenalty: number;
  totalDeductions: number;
  monthlyNetSalary: number;
  // EMPLOYER BENEFITS (AC..AE)
  employerPension: number;
  nsitf: number;
  totalBenefit: number;
  // Validation & reconciliation metadata
  status: 'valid' | 'warning' | 'error';
  statusMessage: string;
}

export interface CitadelPayrollSummary {
  totalNetpay: number;
  totalPensionAndTax: number; // EE Pension + PAYE + ER Pension
  totalOtherDeductions: number; // Loans + Development Levy + Attendance Penalty
  nsitf: number;
  totalGrosspay: number; // Total Cost to Employer = Netpay + Pension&Tax + OtherDeductions + NSITF
  totalMonthlyGrossEmolument: number;
  totalPeriodGross: number;
  totalGrossWithLeave: number;
  totalEmployeePension: number;
  totalEmployerPension: number;
  totalMonthlyTax: number;
  totalEmployeeDeductions: number;
  totalEmployerBenefits: number;
  headcount: number;
}

export interface ParsedCitadelPayrollResult {
  profile: CitadelTemplateProfile;
  entityTitle: string;
  periodLabel: string;
  rows: CitadelPayrollRow[];
  summary: CitadelPayrollSummary;
  warnings: string[];
  repairedFormulaCount: number;
}

export const CITADEL_PROFILE_SPLITS: Record<
  CitadelTemplateProfile,
  {
    label: string;
    entityHeading: string;
    basicPct: number;
    housingPct: number;
    transportPct: number;
    medicalPct: number;
    otherPct: number;
  }
> = {
  CSOG: {
    label: 'CSOG Official Workbook (40% Basic / 30% Housing / 30% Transport)',
    entityHeading: 'THE CITADEL SCHOOL OF GOVERNMENT',
    basicPct: 0.4,
    housingPct: 0.3,
    transportPct: 0.3,
    medicalPct: 0,
    otherPct: 0,
  },
  CGCC: {
    label: 'CGCC Standard Structure (40% Basic / 25% Housing / 15% Transport / 10% Medical / 10% Other)',
    entityHeading: 'THE CITADEL GLOBAL COMMUNITY CHURCH (CGCC)',
    basicPct: 0.4,
    housingPct: 0.25,
    transportPct: 0.15,
    medicalPct: 0.1,
    otherPct: 0.1,
  },
};

/**
 * Recompute all derived columns (K, N, O, U, V, W, X, AA, AB, AC, AD, AE) on a
 * single Citadel payroll row with exact decimal rounding and PRA 2014 + PITA compliance.
 */
export function recalculateCitadelPayrollRow(
  input: Partial<CitadelPayrollRow> & {
    sn: number;
    staffId: string;
    surname: string;
    firstName: string;
  },
  rates: StatutoryRateSettings = DEFAULT_NIGERIAN_STATUTORY_RATES,
  options?: { preserveExplicitTax?: boolean; useExplicitEtr?: boolean }
): CitadelPayrollRow {
  const basic = round2(Math.max(0, Number(input.basic) || 0));
  const housing = round2(Math.max(0, Number(input.housing) || 0));
  const transport = round2(Math.max(0, Number(input.transport) || 0));
  const medical = round2(Math.max(0, Number(input.medical) || 0));
  const benefitInKind = round2(Math.max(0, Number(input.benefitInKind) || 0));
  const otherAllowance = round2(Math.max(0, Number(input.otherAllowance) || 0));

  const totalMonthlyGross = round2(
    basic + housing + transport + medical + benefitInKind + otherAllowance
  );

  const daysInMonth = Math.max(1, Math.round(Number(input.daysInMonth) || 30));
  const daysWorked = Math.max(0, Math.min(daysInMonth, Number(input.daysWorked ?? daysInMonth)));
  const earningPerDay = round2(totalMonthlyGross / daysInMonth);
  const periodGross =
    daysWorked === daysInMonth
      ? totalMonthlyGross
      : round2((totalMonthlyGross / daysInMonth) * daysWorked);

  const prorationRatio = totalMonthlyGross > 0 ? periodGross / totalMonthlyGross : 1;
  const leaveAllowance = round2(Math.max(0, Number(input.leaveAllowance) || 0));
  const totalGrossWithLeave = round2(periodGross + leaveAllowance);

  const annualBik = round2(Number(input.annualBik ?? benefitInKind * 12) || 0);
  const rentPaid = round2(Math.max(0, Number(input.rentPaid) || 0));
  const nhis = round2(Math.max(0, Number(input.nhis) || 0));

  // PRA 2014: Pension base = Basic + Housing + Transport (BHT) unless configured basic-only
  const bhtBase = round2((basic + housing + transport) * prorationRatio);
  const pensionBase = rates.pensionBasis === 'basic_only' ? round2(basic * prorationRatio) : bhtBase;
  const monthlyPension = round2(pensionBase * (rates.pensionEmployeePercent / 100));
  const employerPension = round2(pensionBase * (rates.pensionEmployerPercent / 100));

  const proratedBasic = round2(basic * prorationRatio);
  const proratedHousing = round2(housing * prorationRatio);
  const proratedTransport = round2(transport * prorationRatio);
  const proratedAllowances = round2(Math.max(0, totalGrossWithLeave - proratedBasic));

  // AUD-07: Only apply NHF pre-tax relief when NHF is actually deducted (> 0), preventing phantom tax relief
  const explicitZeroNhf = input.nhf !== undefined && Number.isFinite(Number(input.nhf)) && Number(input.nhf) <= 0;
  const effectiveRates: StatutoryRateSettings = explicitZeroNhf
    ? { ...rates, nhfEnabled: false }
    : rates;

  const statutory = calculateNigerianStatutoryDeductions(
    {
      basicSalary: proratedBasic,
      allowances: proratedAllowances,
      housingAllowance: proratedHousing,
      transportAllowance: proratedTransport,
    },
    effectiveRates
  );

  const nhf =
    input.nhf !== undefined && Number.isFinite(Number(input.nhf))
      ? round2(Math.max(0, Number(input.nhf)))
      : statutory.nhfDeduction;

  const voluntaryPension = round2(Math.max(0, Number(input.voluntaryPension) || 0));

  const explicitEtrValue =
    options?.useExplicitEtr && input.payeEtr !== undefined && Number.isFinite(Number(input.payeEtr))
      ? Math.max(0, Math.min(100, Number(input.payeEtr)))
      : null;

  const monthlyTax =
    explicitEtrValue !== null
      ? round2(totalGrossWithLeave * (explicitEtrValue / 100))
      : options?.preserveExplicitTax && input.monthlyTax !== undefined && Number.isFinite(Number(input.monthlyTax))
        ? round2(Math.max(0, Number(input.monthlyTax)))
        : statutory.payeTax;

  const payeEtr =
    explicitEtrValue !== null
      ? Number(explicitEtrValue.toFixed(4))
      : totalGrossWithLeave > 0
        ? Number(((monthlyTax / totalGrossWithLeave) * 100).toFixed(4))
        : 0;

  const loanDeduction = round2(Math.max(0, Number(input.loanDeduction) || 0));
  const developmentLevy = round2(Math.max(0, Number(input.developmentLevy) || 0));
  const attendancePenalty = round2(Math.max(0, Number(input.attendancePenalty) || 0));

  // Include NHF and Voluntary Pension in totalDeductions so double-entry accounting balances identically with PayrollCalculator
  const totalDeductions = round2(
    monthlyPension + voluntaryPension + monthlyTax + nhf + loanDeduction + developmentLevy + attendancePenalty
  );
  const monthlyNetSalary = round2(Math.max(0, totalGrossWithLeave - totalDeductions));

  // NSITF = 1% of Period Gross (Col AD = O * 0.01)
  const nsitf = round2(periodGross * 0.01);
  const totalBenefit = round2(employerPension + nsitf);

  const fullName =
    (input.fullName || `${input.firstName} ${input.surname}`).trim() || 'Staff Member';

  return {
    sn: input.sn,
    staffId: input.staffId,
    monthsWorked: Math.max(1, Math.min(12, Math.round(Number(input.monthsWorked) || 12))),
    role: input.role || 'Staff',
    department: input.department || 'Operations',
    surname: input.surname,
    firstName: input.firstName,
    fullName,
    basic,
    housing,
    transport,
    medical,
    benefitInKind,
    otherAllowance,
    totalMonthlyGross,
    daysInMonth,
    daysWorked,
    earningPerDay,
    periodGross,
    annualBik,
    rentPaid,
    nhf,
    nhis,
    leaveAllowance,
    totalGrossWithLeave,
    monthlyPension,
    voluntaryPension,
    payeEtr,
    monthlyTax,
    loanDeduction,
    developmentLevy,
    attendancePenalty,
    totalDeductions,
    monthlyNetSalary,
    employerPension,
    nsitf,
    totalBenefit,
    status: input.status || 'valid',
    statusMessage: input.statusMessage || 'Verified Active Employee Record',
  };
}

/**
 * Computes Sheet 1 (`Summary`) executive remittance totals from Sheet 2 rows.
 * Fixes legacy Excel bugs (`AD8` summing header `1%`, `AA8` omitting loan/levy).
 */
export function computeCitadelPayrollSummary(rows: CitadelPayrollRow[]): CitadelPayrollSummary {
  const sum = (fn: (r: CitadelPayrollRow) => number) =>
    round2(rows.reduce((acc, r) => acc + fn(r), 0));

  const totalNetpay = sum((r) => r.monthlyNetSalary);
  const totalEmployeePension = sum((r) => r.monthlyPension);
  const totalEmployerPension = sum((r) => r.employerPension);
  const totalMonthlyTax = sum((r) => r.monthlyTax);
  const totalPensionAndTax = round2(totalEmployeePension + totalMonthlyTax + totalEmployerPension);
  const totalOtherDeductions = sum((r) => r.voluntaryPension + r.nhf + r.loanDeduction + r.developmentLevy + r.attendancePenalty);
  const nsitf = sum((r) => r.nsitf);
  const totalGrosspay = round2(totalNetpay + totalPensionAndTax + totalOtherDeductions + nsitf);

  return {
    totalNetpay,
    totalPensionAndTax,
    totalOtherDeductions,
    nsitf,
    totalGrosspay,
    totalMonthlyGrossEmolument: sum((r) => r.totalMonthlyGross),
    totalPeriodGross: sum((r) => r.periodGross),
    totalGrossWithLeave: sum((r) => r.totalGrossWithLeave),
    totalEmployeePension,
    totalEmployerPension,
    totalMonthlyTax,
    totalEmployeeDeductions: sum((r) => r.totalDeductions),
    totalEmployerBenefits: sum((r) => r.totalBenefit),
    headcount: rows.length,
  };
}

/**
 * Generates populated Citadel payroll rows from active employees & salary structures.
 */
export function buildCitadelWorksheetRows(
  staffList: Array<{
    id?: string;
    staffId?: string;
    firstName?: string;
    lastName?: string;
    fullName?: string;
    jobTitle?: string;
    departmentName?: string;
    monthlyGross?: number;
    loanDeduction?: number;
    leaveAllowance?: number;
    developmentLevy?: number;
  }>,
  profile: CitadelTemplateProfile = 'CSOG',
  rates: StatutoryRateSettings = DEFAULT_NIGERIAN_STATUTORY_RATES,
  daysInMonth = 30
): CitadelPayrollRow[] {
  const split = CITADEL_PROFILE_SPLITS[profile];

  return staffList.map((emp, idx) => {
    const parts = (emp.fullName || '').trim().split(/\s+/);
    const firstName = emp.firstName || parts[0] || 'Staff';
    const surname = emp.lastName || parts.slice(1).join(' ') || `#${idx + 1}`;
    const targetGross = round2(emp.monthlyGross && emp.monthlyGross > 0 ? emp.monthlyGross : 650000 + (idx % 3) * 120000);

    const basic = round2(targetGross * split.basicPct);
    const housing = round2(targetGross * split.housingPct);
    const transport = round2(targetGross * split.transportPct);
    const medical = round2(targetGross * split.medicalPct);
    const otherAllowance = round2(Math.max(0, targetGross - basic - housing - transport - medical));

    return recalculateCitadelPayrollRow(
      {
        sn: idx + 1,
        staffId: emp.staffId || `${profile}-${String(idx + 1).padStart(3, '0')}`,
        monthsWorked: 12,
        role: emp.jobTitle || emp.departmentName || 'Operations',
        department: emp.departmentName || 'Operations',
        surname,
        firstName,
        fullName: `${firstName} ${surname}`.trim(),
        basic,
        housing,
        transport,
        medical,
        benefitInKind: 0,
        otherAllowance,
        daysInMonth,
        daysWorked: daysInMonth,
        leaveAllowance: emp.leaveAllowance ?? 0,
        loanDeduction: emp.loanDeduction ?? 0,
        developmentLevy: emp.developmentLevy ?? 0,
        status: 'valid',
        statusMessage: 'Matched Active Employee Record',
      },
      rates
    );
  });
}

function parseNumericCell(raw: unknown): { value: number; hadFormulaError: boolean } {
  if (typeof raw === 'number') {
    return { value: Number.isFinite(raw) ? raw : 0, hadFormulaError: false };
  }
  const str = String(raw ?? '').trim();
  if (!str || str === '-' || str === '—') {
    return { value: 0, hadFormulaError: false };
  }
  if (/^#(NAME\?|REF!|VALUE!|DIV\/0!|N\/A)/i.test(str)) {
    return { value: 0, hadFormulaError: true };
  }
  const cleaned = str.replace(/[₦$,%\s,*]/g, '').replace(/^\((.*)\)$/, '-$1');
  const num = Number(cleaned);
  return { value: Number.isFinite(num) ? num : 0, hadFormulaError: false };
}

/**
 * Parses an uploaded Excel (.xlsx / .xls) or CSV Citadel Payroll Workbook into
 * validated rows + Executive Summary. Supports BOTH the exact 31-column CSOG/Citadel
 * Excel sheet (`December Payroll` / `Payroll`) AND legacy 15-column CGCC CSV exports.
 */
export function parseCitadelPayrollFile(
  fileBufferOrText: ArrayBuffer | string,
  filename: string,
  knownEmployees: Array<{ staffId?: string; firstName?: string; lastName?: string; fullName?: string; departmentName?: string; jobTitle?: string }> = [],
  rates: StatutoryRateSettings = DEFAULT_NIGERIAN_STATUTORY_RATES
): ParsedCitadelPayrollResult {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  const warnings: string[] = [];
  let repairedFormulaCount = 0;

  let matrix: unknown[][] = [];
  let entityTitle = 'THE CITADEL SCHOOL OF GOVERNMENT';
  let periodLabel = `${new Date().toLocaleString('en-US', { month: 'long' }).toUpperCase()} ${new Date().getFullYear()}`;

  if (ext === 'xlsx' || ext === 'xls' || fileBufferOrText instanceof ArrayBuffer) {
    const wb = XLSX.read(fileBufferOrText, { type: fileBufferOrText instanceof ArrayBuffer ? 'array' : 'string' });
    const payrollSheetName =
      wb.SheetNames.find((name) => name.toLowerCase().includes('payroll')) ||
      wb.SheetNames.find((name) => name.toLowerCase() !== 'summary') ||
      wb.SheetNames[0];

    if (!payrollSheetName) {
      throw new Error('Uploaded Excel workbook contains no payroll worksheet.');
    }

    const sheet = wb.Sheets[payrollSheetName];
    // Count native Excel formula error cells (e.g., #NAME?, #REF!, #VALUE!) directly in the worksheet object
    for (const [addr, cell] of Object.entries(sheet)) {
      if (addr.startsWith('!')) continue;
      if ((cell as XLSX.CellObject)?.t === 'e') {
        repairedFormulaCount += 1;
      }
    }
    matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', blankrows: false });

    // Extract title & period banner if present in rows 1–3
    for (let r = 0; r < Math.min(matrix.length, 4); r += 1) {
      const joined = (matrix[r] || []).map((c) => String(c ?? '').trim()).filter(Boolean);
      if (joined.some((s) => /citadel/i.test(s))) {
        entityTitle = joined.find((s) => /citadel/i.test(s)) || entityTitle;
      }
      const periodCell = joined.find((s) =>
        /(january|february|march|april|may|june|july|august|september|october|november|december)\s*,?\s*20\d{2}/i.test(s)
      );
      if (periodCell) {
        periodLabel = periodCell;
      }
    }
  } else {
    const text = String(fileBufferOrText || '').replace(/^\uFEFF/, '');
    const wb = XLSX.read(text, { type: 'string' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', blankrows: false });
  }

  if (matrix.length === 0) {
    throw new Error('The uploaded payroll file is empty.');
  }

  // Locate header row (contains "Basic" or "Staff ID" or "Surname")
  let headerIdx = -1;
  let headersLower: string[] = [];
  for (let r = 0; r < Math.min(matrix.length, 12); r += 1) {
    const cells = (matrix[r] || []).map((v) => String(v ?? '').trim().toLowerCase());
    if (
      cells.some((c) => c.includes('basic')) &&
      (cells.some((c) => c.includes('housing')) || cells.some((c) => c.includes('gross')) || cells.some((c) => c.includes('staff id')))
    ) {
      headerIdx = r;
      headersLower = cells;
      break;
    }
  }

  if (headerIdx < 0) {
    throw new Error('Could not find payroll column headers (expected Basic, Housing, Transport, or Staff ID).');
  }

  const col = (patterns: string[], exclude?: string[]): number =>
    headersLower.findIndex(
      (h) =>
        patterns.some((p) => h.includes(p)) &&
        (!exclude || !exclude.some((ex) => h.includes(ex)))
    );

  const isCsogFormat = headersLower.some((h) => h.includes('30%') || h.includes('paye etr') || h.includes('nsitf') || h.includes('surname'));
  const profile: CitadelTemplateProfile = isCsogFormat ? 'CSOG' : 'CGCC';

  const idxSn = col(['s/n', 'sn']);
  const idxStaffId = col(['staff id', 'staff_id', 'employee code']);
  const idxMonths = col(['months worked', 'no of months']);
  const idxRole = col(['role', 'job title', 'designation']);
  const idxDept = col(['department', 'unit']);
  const idxFullName = col(['full name', 'employee name']);
  const idxSurname = col(['surname', 'last name']);
  const idxFirstName = col(['first name', 'firstname']);
  const idxBasic = col(['basic']);
  const idxHousing = col(['housing', 'house rent']);
  const idxTransport = col(['transport', 'conveyance']);
  const idxMedical = col(['medical']);
  const idxBik = col(['benefit in kind']);
  const idxOther = col(['other allowance', 'other']);
  const idxDaysInMonth = col(['no of days in', 'days in month']);
  const idxDaysWorked = col(['no of days worked', 'days worked']);
  const idxRentPaid = col(['rent paid']);
  const idxNhf = col(['nhf']);
  const idxNhis = col(['nhis']);
  const idxLeaveAllow = col(['leave alowance', 'leave allowance']);
  const idxTax = col(['monthly tax', 'paye tax', 'paye'], ['etr']);
  const idxLoan = col(['loan']);
  const idxDevLevy = col(['development levy']);
  const idxPenalty = col(['penalty', 'attendance penalty']);

  const rows: CitadelPayrollRow[] = [];

  for (let r = headerIdx + 1; r < matrix.length; r += 1) {
    const rawRow = matrix[r] || [];
    const joinedText = rawRow.map((c) => String(c ?? '').trim()).join('');
    if (!joinedText) continue;

    // Skip sub-header unit rows (e.g. Row 6 containing "₦", "30", "10%", "1%" with blank S/N & names & basic)
    const snText = idxSn >= 0 ? String(rawRow[idxSn] ?? '').trim() : '';
    const staffIdCell = idxStaffId >= 0 ? String(rawRow[idxStaffId] ?? '').trim() : '';
    const surnameCell = idxSurname >= 0 ? String(rawRow[idxSurname] ?? '').trim() : '';
    const firstNameCell = idxFirstName >= 0 ? String(rawRow[idxFirstName] ?? '').trim() : '';
    const fullNameCell = idxFullName >= 0 ? String(rawRow[idxFullName] ?? '').trim() : '';
    const basicParsed = idxBasic >= 0 ? parseNumericCell(rawRow[idxBasic]) : { value: 0, hadFormulaError: false };
    const housingParsed = idxHousing >= 0 ? parseNumericCell(rawRow[idxHousing]) : { value: 0, hadFormulaError: false };
    const transportParsed = idxTransport >= 0 ? parseNumericCell(rawRow[idxTransport]) : { value: 0, hadFormulaError: false };

    const isUnitHeaderRow =
      rawRow.some((c) => String(c ?? '').trim() === '₦') ||
      (basicParsed.value === 0 && housingParsed.value === 0 && !surnameCell && !firstNameCell && !fullNameCell && !staffIdCell);
    if (isUnitHeaderRow) continue;

    // Skip Totals / Summary footer row (blank S/N AND blank names AND blank Staff ID while rows already parsed)
    const looksLikeTotalRow =
      /^total/i.test(snText) ||
      /^total/i.test(fullNameCell) ||
      /^total/i.test(surnameCell) ||
      (rows.length > 0 && !snText && !staffIdCell && !surnameCell && !firstNameCell && !fullNameCell);
    if (looksLikeTotalRow) continue;

    // Inspect every cell for #NAME? / #REF! errors so we notify HR transparently
    for (const cellVal of rawRow) {
      if (parseNumericCell(cellVal).hadFormulaError) {
        repairedFormulaCount += 1;
      }
    }

    const medicalParsed = idxMedical >= 0 ? parseNumericCell(rawRow[idxMedical]) : { value: 0, hadFormulaError: false };
    const bikParsed = idxBik >= 0 ? parseNumericCell(rawRow[idxBik]) : { value: 0, hadFormulaError: false };
    const otherParsed = idxOther >= 0 ? parseNumericCell(rawRow[idxOther]) : { value: 0, hadFormulaError: false };
    const daysInMonthParsed = idxDaysInMonth >= 0 ? parseNumericCell(rawRow[idxDaysInMonth]) : { value: 30, hadFormulaError: false };
    const daysWorkedParsed = idxDaysWorked >= 0 ? parseNumericCell(rawRow[idxDaysWorked]) : { value: daysInMonthParsed.value || 30, hadFormulaError: false };
    const rentParsed = idxRentPaid >= 0 ? parseNumericCell(rawRow[idxRentPaid]) : { value: 0, hadFormulaError: false };
    const nhfParsed = idxNhf >= 0 ? parseNumericCell(rawRow[idxNhf]) : { value: 0, hadFormulaError: false };
    const nhisParsed = idxNhis >= 0 ? parseNumericCell(rawRow[idxNhis]) : { value: 0, hadFormulaError: false };
    const leaveAllowParsed = idxLeaveAllow >= 0 ? parseNumericCell(rawRow[idxLeaveAllow]) : { value: 0, hadFormulaError: false };
    const taxParsed = idxTax >= 0 ? parseNumericCell(rawRow[idxTax]) : { value: 0, hadFormulaError: false };
    const loanParsed = idxLoan >= 0 ? parseNumericCell(rawRow[idxLoan]) : { value: 0, hadFormulaError: false };
    const devLevyParsed = idxDevLevy >= 0 ? parseNumericCell(rawRow[idxDevLevy]) : { value: 0, hadFormulaError: false };
    const penaltyParsed = idxPenalty >= 0 ? parseNumericCell(rawRow[idxPenalty]) : { value: 0, hadFormulaError: false };
    const monthsParsed = idxMonths >= 0 ? parseNumericCell(rawRow[idxMonths]) : { value: 12, hadFormulaError: false };

    let resolvedFirst = firstNameCell;
    let resolvedSurname = surnameCell;
    if (!resolvedFirst && !resolvedSurname && fullNameCell) {
      const splitName = fullNameCell.split(/\s+/);
      resolvedFirst = splitName[0] || 'Staff';
      resolvedSurname = splitName.slice(1).join(' ');
    }
    const candidateFullName = `${resolvedFirst} ${resolvedSurname}`.trim() || fullNameCell || `Employee #${rows.length + 1}`;

    const matchedEmp = knownEmployees.find(
      (e) =>
        (staffIdCell && e.staffId?.toLowerCase() === staffIdCell.toLowerCase()) ||
        (candidateFullName &&
          (e.fullName || `${e.firstName || ''} ${e.lastName || ''}`).trim().toLowerCase() === candidateFullName.toLowerCase())
    );

    const row = recalculateCitadelPayrollRow(
      {
        sn: Number(snText) || rows.length + 1,
        staffId: matchedEmp?.staffId || staffIdCell || `${profile}-${String(rows.length + 1).padStart(3, '0')}`,
        monthsWorked: monthsParsed.value || 12,
        role: (idxRole >= 0 ? String(rawRow[idxRole] ?? '').trim() : '') || matchedEmp?.jobTitle || 'Staff',
        department: (idxDept >= 0 ? String(rawRow[idxDept] ?? '').trim() : '') || matchedEmp?.departmentName || 'Operations',
        surname: resolvedSurname || matchedEmp?.lastName || '',
        firstName: resolvedFirst || matchedEmp?.firstName || candidateFullName,
        fullName: matchedEmp?.fullName || candidateFullName,
        basic: basicParsed.value,
        housing: housingParsed.value,
        transport: transportParsed.value,
        medical: medicalParsed.value,
        benefitInKind: bikParsed.value,
        otherAllowance: otherParsed.value,
        daysInMonth: daysInMonthParsed.value || 30,
        daysWorked: daysWorkedParsed.value || daysInMonthParsed.value || 30,
        rentPaid: rentParsed.value,
        nhf: idxNhf >= 0 ? nhfParsed.value : undefined,
        nhis: nhisParsed.value,
        leaveAllowance: leaveAllowParsed.value,
        monthlyTax: idxTax >= 0 && taxParsed.value > 0 ? taxParsed.value : undefined,
        loanDeduction: loanParsed.value,
        developmentLevy: devLevyParsed.value,
        attendancePenalty: penaltyParsed.value,
        status: matchedEmp ? 'valid' : 'warning',
        statusMessage: matchedEmp
          ? 'Verified Active Employee Record'
          : 'Unmatched staff row — review surname/Staff ID before committing',
      },
      rates,
      { preserveExplicitTax: idxTax >= 0 && taxParsed.value > 0 }
    );

    rows.push(row);
  }

  if (rows.length === 0) {
    throw new Error('No payroll data rows were found beneath the header row.');
  }

  if (repairedFormulaCount > 0) {
    warnings.push(
      `Repaired ${repairedFormulaCount} broken spreadsheet formula cell(s) (#NAME? / #REF!) and recomputed clean statutory totals.`
    );
  }

  return {
    profile,
    entityTitle,
    periodLabel,
    rows,
    summary: computeCitadelPayrollSummary(rows),
    warnings,
    repairedFormulaCount,
  };
}

/**
 * Exports a genuine 2-sheet Microsoft Excel (`.xlsx`) Citadel Payroll Workbook
 * containing live Excel formulas on BOTH `Summary` (Sheet 1) and `<Month> Payroll`
 * (Sheet 2, columns A..AE) with zero `#NAME?` or header-inclusion errors.
 */
export function exportCitadelPayrollXlsx(
  rows: CitadelPayrollRow[],
  options: {
    profile?: CitadelTemplateProfile;
    entityTitle?: string;
    monthName?: string;
    year?: number;
  } = {}
): Uint8Array {
  const profile = options.profile || 'CSOG';
  const split = CITADEL_PROFILE_SPLITS[profile];
  const entityTitle = options.entityTitle || split.entityHeading;
  const now = new Date();
  const monthName = options.monthName || now.toLocaleString('en-US', { month: 'long' });
  const year = options.year || now.getFullYear();
  const detailSheetName = `${monthName} Payroll`.slice(0, 31);
  const shortMonth = monthName.slice(0, 3);

  const wb = XLSX.utils.book_new();
  const firstDataRow = 7; // 1-indexed Excel row 7 (matches HR's workbook exactly!)
  const lastDataRow = firstDataRow + Math.max(1, rows.length) - 1;
  const totalRow = lastDataRow + 1;

  // Build Sheet 2 (`<Month> Payroll`) rows 1..6 headers
  const detailAoA: unknown[][] = [
    [],
    ['', entityTitle],
    ['', 'Employee Payroll', '', `${monthName.toUpperCase()} ${year}`],
    [
      '',
      'EMOLUMENT', '', '', '', '', '', '', '', '', '',
      '', '', '', '', '', '', '', '', '', '',
      'DEDUCTIONS', '', '', '', '', '',
      '',
      'BENEFITS', '', '',
    ],
    [
      'S/N',
      'No of months worked',
      'Role.',
      'Surname',
      'First name',
      `Basic (${Math.round(split.basicPct * 100)}%)`,
      `Housing (${Math.round(split.housingPct * 100)}%)`,
      `Transport D (${Math.round(split.transportPct * 100)}%)`,
      'Benefit in Kind',
      'Other Allowance',
      'Total Monthly Gross Emolument',
      `No of Days in ${shortMonth}`,
      'No of Days worked',
      'Earning Per Day',
      `${monthName} Gross`,
      'BIK (Annual)',
      'Rent Paid',
      'NHF',
      'NHIS',
      'Leave Allowance',
      'Total Gross Emolument with Leave',
      'Monthly Pension',
      'PAYE ETR',
      'Monthly Tax',
      'Loan Deduction',
      'Development Levy Deduction',
      'Total Deductions',
      'Monthly Net Salary',
      'Employer Pension',
      'NSITF',
      'Total Benefit',
    ],
    [
      '', '', '', '', '',
      '₦', '₦', '₦', '', '', '',
      rows[0]?.daysInMonth ?? 30, rows[0]?.daysInMonth ?? 30, '', '',
      '₦', '₦', '₦', '₦', '', '',
      '₦', '%', '₦', '', '', '', '',
      '10%', '1%', '',
    ],
  ];

  // Add employee data rows (starting at Excel row 7)
  rows.forEach((row, idx) => {
    const r = firstDataRow + idx;
    detailAoA.push([
      row.sn,
      row.monthsWorked,
      row.role,
      row.surname,
      row.firstName,
      row.basic,
      row.housing,
      row.transport,
      row.benefitInKind,
      round2(row.medical + row.otherAllowance),
      { f: `SUM(F${r}:J${r})`, v: row.totalMonthlyGross },
      row.daysInMonth,
      row.daysWorked,
      { f: `IF(L${r}>0,K${r}/L${r},0)`, v: row.earningPerDay },
      { f: `N${r}*M${r}`, v: row.periodGross },
      { f: `I${r}*12`, v: row.annualBik },
      row.rentPaid,
      row.nhf,
      row.nhis,
      row.leaveAllowance,
      { f: `O${r}+T${r}`, v: row.totalGrossWithLeave },
      { f: `IF(L${r}>0,(F${r}+G${r}+H${r})*(M${r}/L${r})*0.08,0)`, v: row.monthlyPension },
      { f: `IF(U${r}>0,(X${r}/U${r})*100,0)`, v: row.payeEtr },
      row.monthlyTax,
      row.loanDeduction,
      row.developmentLevy,
      { f: `R${r}+V${r}+X${r}+Y${r}+Z${r}`, v: row.totalDeductions },
      { f: `U${r}-AA${r}`, v: row.monthlyNetSalary },
      { f: `IF(L${r}>0,(F${r}+G${r}+H${r})*(M${r}/L${r})*0.1,0)`, v: row.employerPension },
      { f: `O${r}*0.01`, v: row.nsitf },
      { f: `AC${r}+AD${r}`, v: row.totalBenefit },
    ]);
  });

  // Clean Totals Row (repaired — NEVER includes Row 6 headers and includes all deduction cols)
  const summary = computeCitadelPayrollSummary(rows);
  detailAoA.push([
    'TOTAL', '', '', '', '',
    { f: `SUM(F${firstDataRow}:F${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.basic, 0)) },
    { f: `SUM(G${firstDataRow}:G${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.housing, 0)) },
    { f: `SUM(H${firstDataRow}:H${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.transport, 0)) },
    { f: `SUM(I${firstDataRow}:I${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.benefitInKind, 0)) },
    { f: `SUM(J${firstDataRow}:J${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.medical + r.otherAllowance, 0)) },
    { f: `SUM(K${firstDataRow}:K${lastDataRow})`, v: summary.totalMonthlyGrossEmolument },
    '', '',
    { f: `SUM(N${firstDataRow}:N${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.earningPerDay, 0)) },
    { f: `SUM(O${firstDataRow}:O${lastDataRow})`, v: summary.totalPeriodGross },
    { f: `SUM(P${firstDataRow}:P${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.annualBik, 0)) },
    { f: `SUM(Q${firstDataRow}:Q${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.rentPaid, 0)) },
    { f: `SUM(R${firstDataRow}:R${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.nhf, 0)) },
    { f: `SUM(S${firstDataRow}:S${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.nhis, 0)) },
    { f: `SUM(T${firstDataRow}:T${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.leaveAllowance, 0)) },
    { f: `SUM(U${firstDataRow}:U${lastDataRow})`, v: summary.totalGrossWithLeave },
    { f: `SUM(V${firstDataRow}:V${lastDataRow})`, v: summary.totalEmployeePension },
    { f: `IF(U${totalRow}>0,(X${totalRow}/U${totalRow})*100,0)`, v: summary.totalGrossWithLeave > 0 ? Number(((summary.totalMonthlyTax / summary.totalGrossWithLeave) * 100).toFixed(4)) : 0 },
    { f: `SUM(X${firstDataRow}:X${lastDataRow})`, v: summary.totalMonthlyTax },
    { f: `SUM(Y${firstDataRow}:Y${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.loanDeduction, 0)) },
    { f: `SUM(Z${firstDataRow}:Z${lastDataRow})`, v: round2(rows.reduce((a, r) => a + r.developmentLevy, 0)) },
    { f: `R${totalRow}+V${totalRow}+X${totalRow}+Y${totalRow}+Z${totalRow}`, v: summary.totalEmployeeDeductions },
    { f: `U${totalRow}-AA${totalRow}`, v: summary.totalNetpay },
    { f: `SUM(AC${firstDataRow}:AC${lastDataRow})`, v: summary.totalEmployerPension },
    { f: `SUM(AD${firstDataRow}:AD${lastDataRow})`, v: summary.nsitf },
    { f: `AC${totalRow}+AD${totalRow}`, v: summary.totalEmployerBenefits },
  ]);

  const detailSheet = XLSX.utils.aoa_to_sheet(detailAoA);
  detailSheet['!merges'] = [
    { s: { r: 3, c: 1 }, e: { r: 3, c: 10 } }, // B4:K4 EMOLUMENT
    { s: { r: 3, c: 21 }, e: { r: 3, c: 26 } }, // V4:AA4 DEDUCTIONS
    { s: { r: 3, c: 28 }, e: { r: 3, c: 30 } }, // AC4:AE4 BENEFITS
  ];
  detailSheet['!cols'] = [
    { wch: 6 }, { wch: 10 }, { wch: 24 }, { wch: 18 }, { wch: 16 },
    { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 14 }, { wch: 15 }, { wch: 18 },
    { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 15 }, { wch: 18 },
    { wch: 15 }, { wch: 12 }, { wch: 15 }, { wch: 14 }, { wch: 15 }, { wch: 16 }, { wch: 18 },
    { wch: 16 }, { wch: 13 }, { wch: 15 },
  ];

  // Build Sheet 1 (`Summary`) mirroring HR's exact executive remittance layout
  const quotedSheet = `'${detailSheetName.replace(/'/g, "''")}'`;
  const summaryAoA: unknown[][] = [
    [`${entityTitle} _Payroll`, '', '', '', '', ''],
    ['Employee Payroll', '', `${monthName}, ${year}`, '', '', ''],
    [],
    ['Payroll-Full Time', '', '', '', '', 'Amount'],
    [1, 'Total Netpay', '', '', '', { f: `${quotedSheet}!AB${totalRow}`, v: summary.totalNetpay }],
    [2, 'Total Pension & Tax', '', '', '', { f: `${quotedSheet}!V${totalRow}+${quotedSheet}!X${totalRow}+${quotedSheet}!AC${totalRow}`, v: summary.totalPensionAndTax }],
    [3, 'Total Other Deductions', '', '', '', { f: `${quotedSheet}!R${totalRow}+${quotedSheet}!Y${totalRow}+${quotedSheet}!Z${totalRow}`, v: summary.totalOtherDeductions }],
    [4, 'NSITF', '', '', '', { f: `${quotedSheet}!AD${totalRow}`, v: summary.nsitf }],
    [5, 'Total Grosspay', '', '', '', { f: 'SUM(F5:F8)', v: summary.totalGrosspay }],
  ];
  const summarySheet = XLSX.utils.aoa_to_sheet(summaryAoA);
  summarySheet['!cols'] = [{ wch: 18 }, { wch: 28 }, { wch: 18 }, { wch: 6 }, { wch: 6 }, { wch: 20 }];

  XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');
  XLSX.utils.book_append_sheet(wb, detailSheet, detailSheetName);

  const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
}

/**
 * Live UI preview helper implementing the exact Citadel December Payroll Template formulas
 * (matches backend `PayrollCalculator` in `citadel_template` mode).
 *
 * NOTE: Backend `PayrollCalculator` remains the authoritative source of truth on save.
 */
export interface CitadelSchedulePreviewInput {
  basicMonthly: number;
  housingMonthly: number;
  transportMonthly: number;
  otherMonthlyAllowance?: number;
  daysInMonth: number;
  daysWorked: number;
  leaveAllowance: number;
  payeEtr: number;
  voluntaryPension: number;
  loanDeduction: number;
  developmentLevy: number;
  otherDeduction?: number;
  employeePensionRatePercent?: number;
  employerPensionRatePercent?: number;
  nsitfRatePercent?: number;
}

export interface CitadelSchedulePreviewResult {
  monthlyGross: number;
  daysInMonth: number;
  daysWorked: number;
  earningPerDay: number;
  monthGross: number;
  leaveAllowance: number;
  totalGrossWithLeave: number;
  pensionContribution: number;
  voluntaryPensionContribution: number;
  payeEtr: number;
  payeTax: number;
  loanDeduction: number;
  developmentLevy: number;
  totalDeductions: number;
  monthlyNetPay: number;
  employerPension: number;
  nsitf: number;
  totalBenefits: number;
  shortfall: number;
}

export function computeCitadelScheduleItemPreview(
  input: CitadelSchedulePreviewInput
): CitadelSchedulePreviewResult {
  const basic = round2(Math.max(0, Number(input.basicMonthly) || 0));
  const housing = round2(Math.max(0, Number(input.housingMonthly) || 0));
  const transport = round2(Math.max(0, Number(input.transportMonthly) || 0));
  const other = round2(Math.max(0, Number(input.otherMonthlyAllowance) || 0));
  const monthlyGross = round2(basic + housing + transport + other);

  const daysInMonth = Math.max(1, Math.min(31, Math.round(Number(input.daysInMonth) || 30)));
  const daysWorked = Math.max(0, Math.min(daysInMonth, Math.round(Number(input.daysWorked) || 0)));

  // Exact Excel formulas: N = K / L, O = prorated component sum (matches PayrollCalculator integer-kobo math)
  const earningPerDay = round2(monthlyGross / daysInMonth);
  const proratedBasic = round2((basic * daysWorked) / daysInMonth);
  const proratedHousing = round2((housing * daysWorked) / daysInMonth);
  const proratedTransport = round2((transport * daysWorked) / daysInMonth);
  const proratedOther = round2((other * daysWorked) / daysInMonth);
  const proratedBht = round2(proratedBasic + proratedHousing + proratedTransport);
  const monthGross = round2(proratedBht + proratedOther);

  const leaveAllowance = round2(Math.max(0, Number(input.leaveAllowance) || 0));
  // Col U = O + T
  const totalGrossWithLeave = round2(monthGross + leaveAllowance);

  const eeRate = (input.employeePensionRatePercent ?? 8) / 100;
  const erRate = (input.employerPensionRatePercent ?? 10) / 100;
  const nsitfRate = (input.nsitfRatePercent ?? 1) / 100;

  // Col V = (Basic + Housing + Transport prorated) * 8%
  const pensionContribution = round2(proratedBht * eeRate);
  const voluntaryPensionContribution = round2(Math.max(0, Number(input.voluntaryPension) || 0));

  // Col X = U * W / 100
  const payeEtr = Math.max(0, Math.min(100, Number(input.payeEtr) || 0));
  const payeTax = round2(totalGrossWithLeave * (payeEtr / 100));

  const loanDeduction = round2(Math.max(0, Number(input.loanDeduction) || 0));
  const developmentLevy = round2(Math.max(0, Number(input.developmentLevy) || 0));
  const otherDeduction = round2(Math.max(0, Number(input.otherDeduction) || 0));

  // Col AA = Pension + Voluntary Pension + PAYE + Loan + Dev Levy (+ any recurring other deduction)
  const rawTotalDeductions = round2(
    pensionContribution + voluntaryPensionContribution + payeTax + loanDeduction + developmentLevy + otherDeduction
  );
  const rawNet = round2(totalGrossWithLeave - rawTotalDeductions);
  const shortfall = rawNet < 0 ? round2(-rawNet) : 0;
  const totalDeductions = rawNet < 0 ? totalGrossWithLeave : rawTotalDeductions;
  const monthlyNetPay = rawNet < 0 ? 0 : rawNet;

  // Employer benefits (NEVER included in employee deductions):
  // Col AC = BHT * 10%, Col AD = Month Gross (O) * 1%
  const employerPension = round2(proratedBht * erRate);
  const nsitf = round2(monthGross * nsitfRate);
  const totalBenefits = round2(employerPension + nsitf);

  return {
    monthlyGross,
    daysInMonth,
    daysWorked,
    earningPerDay,
    monthGross,
    leaveAllowance,
    totalGrossWithLeave,
    pensionContribution,
    voluntaryPensionContribution,
    payeEtr: Number(payeEtr.toFixed(4)),
    payeTax,
    loanDeduction,
    developmentLevy,
    totalDeductions,
    monthlyNetPay,
    employerPension,
    nsitf,
    totalBenefits,
    shortfall,
  };
}

/**
 * Formats an employee name as `Surname, Name` per Sussan's approved 18-column schedule.
 */
export function formatCitadelSurnameFirst(employee?: {
  first_name?: string;
  last_name?: string;
  full_name?: string;
  name?: string;
}): string {
  if (!employee) return 'Employee';
  const last = (employee.last_name || '').trim();
  const first = (employee.first_name || '').trim();
  if (last && first) return `${last}, ${first}`;
  const combined = (employee.full_name || employee.name || '').trim();
  if (!combined) return 'Employee';
  const parts = combined.split(/\s+/);
  if (parts.length >= 2) {
    const surname = parts[parts.length - 1];
    const given = parts.slice(0, -1).join(' ');
    return `${surname}, ${given}`;
  }
  return combined;
}

/**
 * Export the exact 18-column Approved Citadel Payroll Schedule + separate Employer Benefits
 * (Employer Pension & NSITF) to `.xlsx` with live Excel formulas.
 */
export function exportApprovedCitadelScheduleXlsx(
  items: Array<{
    employeeName: string;
    basic: number;
    housing: number;
    transport: number;
    otherAllowance?: number;
    monthlyGross: number;
    daysInMonth: number;
    daysWorked: number;
    earningPerDay: number;
    monthGross: number;
    leaveAllowance: number;
    bonusOvertime?: number;
    totalGrossWithLeave: number;
    pensionContribution: number;
    voluntaryPension: number;
    payeEtr: number;
    payeTax: number;
    loanDeduction: number;
    developmentLevy: number;
    otherDeduction?: number;
    totalDeductions: number;
    monthlyNetPay: number;
    employerPension: number;
    nsitf: number;
  }>,
  options: {
    title?: string;
    periodLabel?: string;
    employeePensionRatePercent?: number;
    employerPensionRatePercent?: number;
    nsitfRatePercent?: number;
  } = {}
): Uint8Array {
  const wb = XLSX.utils.book_new();
  const eeRate = Number(((options.employeePensionRatePercent ?? 8) / 100).toFixed(6));
  const erRate = Number(((options.employerPensionRatePercent ?? 10) / 100).toFixed(6));
  const nsitfRate = Number(((options.nsitfRatePercent ?? 1) / 100).toFixed(6));
  const firstDataRow = 5;
  const lastDataRow = firstDataRow + Math.max(1, items.length) - 1;

  const sheetAoA: unknown[][] = [
    [options.title || 'CITADEL PEOPLE HUB — APPROVED PAYROLL SCHEDULE'],
    [`Period: ${options.periodLabel || 'Current Payroll Period'}`],
    [],
    [
      'Employee Name (Surname, Name)',
      'Basic',
      'Housing',
      'Transport',
      'Total Monthly Gross Emolument',
      'Number of Days in the Month',
      'Number of Days Worked',
      'Earning per Day',
      'Month Gross',
      'Leave Allowance',
      'Total Gross Emolument with Leave',
      'Pension Contribution',
      'Voluntary Pension Contribution',
      'ETR (%)',
      'PAYE at Effective Tax Rate (ETR)',
      'Loan Deduction',
      'Development Levy',
      'Total Deductions',
      'Monthly Net Pay',
      'Employer Pension (Benefit — Not Deducted)',
      'NSITF (Benefit — Not Deducted)',
    ],
  ];

  items.forEach((row, idx) => {
    const r = firstDataRow + idx;
    const otherAllow = round2(Number(row.otherAllowance || 0));
    const bonusOt = round2(Number(row.bonusOvertime || 0));
    const otherDed = round2(Number(row.otherDeduction || 0));
    sheetAoA.push([
      row.employeeName,
      row.basic,
      row.housing,
      row.transport,
      { f: otherAllow > 0 ? `B${r}+C${r}+D${r}+${otherAllow}` : `B${r}+C${r}+D${r}`, v: row.monthlyGross },
      row.daysInMonth,
      row.daysWorked,
      { f: `IF(F${r}>0,E${r}/F${r},0)`, v: row.earningPerDay },
      { f: `H${r}*G${r}`, v: row.monthGross },
      row.leaveAllowance,
      { f: bonusOt > 0 ? `I${r}+J${r}+${bonusOt}` : `I${r}+J${r}`, v: row.totalGrossWithLeave },
      { f: `IF(F${r}>0,(B${r}+C${r}+D${r})*(G${r}/F${r})*${eeRate},0)`, v: row.pensionContribution },
      row.voluntaryPension,
      row.payeEtr,
      { f: `K${r}*N${r}/100`, v: row.payeTax },
      row.loanDeduction,
      row.developmentLevy,
      { f: otherDed > 0 ? `L${r}+M${r}+O${r}+P${r}+Q${r}+${otherDed}` : `L${r}+M${r}+O${r}+P${r}+Q${r}`, v: row.totalDeductions },
      { f: `MAX(0,K${r}-R${r})`, v: row.monthlyNetPay },
      { f: `IF(F${r}>0,(B${r}+C${r}+D${r})*(G${r}/F${r})*${erRate},0)`, v: row.employerPension },
      { f: `I${r}*${nsitfRate}`, v: row.nsitf },
    ]);
  });

  const sumCol = (colLetter: string, fn: (row: (typeof items)[number]) => number) => ({
    f: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`,
    v: round2(items.reduce((acc, row) => acc + fn(row), 0)),
  });

  sheetAoA.push([
    'TOTAL',
    sumCol('B', (r) => r.basic),
    sumCol('C', (r) => r.housing),
    sumCol('D', (r) => r.transport),
    sumCol('E', (r) => r.monthlyGross),
    '',
    '',
    sumCol('H', (r) => r.earningPerDay),
    sumCol('I', (r) => r.monthGross),
    sumCol('J', (r) => r.leaveAllowance),
    sumCol('K', (r) => r.totalGrossWithLeave),
    sumCol('L', (r) => r.pensionContribution),
    sumCol('M', (r) => r.voluntaryPension),
    '',
    sumCol('O', (r) => r.payeTax),
    sumCol('P', (r) => r.loanDeduction),
    sumCol('Q', (r) => r.developmentLevy),
    sumCol('R', (r) => r.totalDeductions),
    sumCol('S', (r) => r.monthlyNetPay),
    sumCol('T', (r) => r.employerPension),
    sumCol('U', (r) => r.nsitf),
  ]);

  const ws = XLSX.utils.aoa_to_sheet(sheetAoA);
  ws['!cols'] = [
    { wch: 28 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 18 },
    { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 15 },
    { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 10 }, { wch: 16 },
    { wch: 14 }, { wch: 15 }, { wch: 16 }, { wch: 16 }, { wch: 18 }, { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Payroll Schedule');
  const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
}
