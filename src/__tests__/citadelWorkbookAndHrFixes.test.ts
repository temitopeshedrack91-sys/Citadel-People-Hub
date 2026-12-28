import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  buildCitadelWorksheetRows,
  computeCitadelPayrollSummary,
  exportCitadelPayrollXlsx,
  parseCitadelPayrollFile,
  recalculateCitadelPayrollRow,
} from '../domain/payroll/citadelWorkbook';
import {
  generateSampleOnboardingXlsx,
  parseOnboardingChecklistWorkbook,
} from '../utils/checklistParser';

describe('Citadel HR Template Parity & Workbook Fixes', () => {
  it('reproduces and auto-repairs HR attached CSOG payroll workbook (31 cols + Summary sheet + broken #NAME?/NSITF fixes)', () => {
    // Replicate the exact row from HR's attached `THE CITADEL SCHOOL OF GOVERNMENT _Payroll` (`December Payroll`)
    const aoa: unknown[][] = [
      [],
      ['', 'THE CITADEL SCHOOL OF GOVERNMENT'],
      ['', 'Employee Payroll', '', 'DECEMBER 2026'],
      ['', 'EMOLUMENT'],
      [
        'S/N', 'No of months worked', 'Role.', 'Surname', 'First name',
        'Basic (40%)', 'Housing (30%)', 'Transport D (30%)', 'Benefit in Kind', 'Other Allowance',
        'Total Monthly Gross Emolument', 'No of Days in Dec', 'No of Days worked', 'Earning Per Day',
        'December Gross', 'BIK', 'Rent Paid', 'NHF', 'NHIS', 'Leave Alowance',
        'Total Gross Emolument with Leave', 'Montly Pension', 'PAYE ETR', 'Monthly Tax',
        'Loan Deduction', 'Development Levy Deduction', 'Total Deductions', 'Monthly Net Salary',
        'Employer Pension', 'NSITF', 'Total Benefit',
      ],
      ['', '', '', '', '', '₦', '₦', '₦', '', '', '', 30, 30, '', '', '₦', '₦', '₦', '₦', '', '', '₦', '', '₦', '', '', '', '', '10%', '1%', ''],
      [1, 12, 'Academic Coordinator', 'Nwosu', 'Adaobi', 5, 6, 7, 0, 0, 18, 30, 30, 0.6, 18, '#NAME?', '#NAME?', '#NAME?', '#NAME?', 0, 18, 1.44, 14.9071, 2.68, 0, 0, 4.12, 13.88, 1.8, 0.18, 1.98],
      ['', '', '', '', '', 5, 6, 7, 0, 0, 18, '', '', 0.6, 18, '#NAME?', '#NAME?', '#NAME?', '#NAME?', 0, 18, 1.44, 77.57, 2.68, 0, 0, 4.12, 13.88, 1.8, 0.19, 1.98],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'December Payroll');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = parseCitadelPayrollFile(buf, 'CSOG_December_Payroll.xlsx', [
      { staffId: 'CSOG-002', firstName: 'Adaobi', lastName: 'Nwosu', fullName: 'Adaobi Nwosu', departmentName: 'Academy & Programmes' },
    ]);

    expect(parsed.profile).toBe('CSOG');
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.repairedFormulaCount).toBe(4); // P7, Q7, R7, S7 #NAME? detected & repaired
    expect(parsed.warnings[0]).toMatch(/Repaired 4 broken spreadsheet formula cell/i);

    const row = parsed.rows[0];
    expect(row.staffId).toBe('CSOG-002');
    expect(row.totalMonthlyGross).toBe(18);
    expect(row.earningPerDay).toBe(0.6);
    expect(row.periodGross).toBe(18);
    expect(row.monthlyPension).toBe(1.44); // 8% of (5+6+7)
    expect(row.monthlyTax).toBe(2.68);
    expect(row.totalDeductions).toBe(4.12);
    expect(row.monthlyNetSalary).toBe(13.88);
    expect(row.employerPension).toBe(1.8); // 10% of (5+6+7)
    expect(row.nsitf).toBe(0.18); // Fixed: does NOT add Row 6 header 1% (0.01)!
    expect(row.totalBenefit).toBe(1.98);

    // Executive Summary Sheet reconciliation
    expect(parsed.summary.totalNetpay).toBe(13.88);
    expect(parsed.summary.totalPensionAndTax).toBe(5.92); // 1.44 + 2.68 + 1.80
    expect(parsed.summary.totalOtherDeductions).toBe(0);
    expect(parsed.summary.nsitf).toBe(0.18); // Fixed from HR's 0.19 bug!
    expect(parsed.summary.totalGrosspay).toBe(19.98); // 13.88 + 5.92 + 0 + 0.18
  });

  it('exports a genuine 2-sheet Excel (.xlsx) workbook with live formulas and exact 40/30/30 CSOG split', () => {
    const rows = buildCitadelWorksheetRows(
      [
        { staffId: 'CSOG-001', firstName: 'Omoaholo', lastName: 'Omoakhalen', jobTitle: 'Director of Programmes', departmentName: 'Academy & Programmes', monthlyGross: 1_000_000, loanDeduction: 50_000, developmentLevy: 5_000 },
        { staffId: 'CSOG-002', firstName: 'Adaobi', lastName: 'Nwosu', jobTitle: 'Academic Coordinator', departmentName: 'Academy & Programmes', monthlyGross: 500_000, leaveAllowance: 50_000 },
      ],
      'CSOG'
    );

    expect(rows[0].basic).toBe(400_000);
    expect(rows[0].housing).toBe(300_000);
    expect(rows[0].transport).toBe(300_000);
    expect(rows[0].monthlyPension).toBe(80_000); // 8% of BHT (1,000,000)
    expect(rows[0].employerPension).toBe(100_000); // 10% of BHT
    expect(rows[0].nsitf).toBe(10_000); // 1% of Period Gross

    // Test mid-month proration (15 / 30 days worked)
    const prorated = recalculateCitadelPayrollRow({ ...rows[0], daysWorked: 15 });
    expect(prorated.periodGross).toBe(500_000);
    expect(prorated.nsitf).toBe(5_000);
    expect(prorated.monthlyPension).toBe(40_000);

    const bytes = exportCitadelPayrollXlsx(rows, { profile: 'CSOG', monthName: 'December', year: 2026 });
    const wb = XLSX.read(bytes, { type: 'array' });
    expect(wb.SheetNames).toEqual(['Summary', 'December Payroll']);

    const summarySheet = wb.Sheets['Summary'];
    expect(summarySheet['F5'].f).toContain("'December Payroll'!AB9");
    expect(summarySheet['F6'].f).toContain("'December Payroll'!V9+'December Payroll'!X9+'December Payroll'!AC9");
    expect(summarySheet['F7'].f).toContain("'December Payroll'!R9+'December Payroll'!Y9+'December Payroll'!Z9");
    expect(summarySheet['F8'].f).toContain("'December Payroll'!AD9");
    expect(summarySheet['F9'].f).toBe('SUM(F5:F8)');

    const detailSheet = wb.Sheets['December Payroll'];
    expect(detailSheet['AA7'].f).toBe('R7+V7+X7+Y7+Z7');
    expect(detailSheet['V7'].f).toContain('(M7/L7)*0.08');
    expect(detailSheet['AC7'].f).toContain('(M7/L7)*0.1');

    // AUD-07: NHF (2.5% of Basic = 10,000 + 5,000 = 15,000) is included in deductions & Summary!F7
    // so double-entry identity balances with zero variance: Total Cost === GrossWithLeave + ER Pension + NSITF
    const summary = computeCitadelPayrollSummary(rows);
    expect(rows[0].nhf).toBe(10_000);
    expect(rows[1].nhf).toBe(5_000);
    expect(summary.totalOtherDeductions).toBe(70_000); // NHF 15k + Loan 50k + Dev Levy 5k
    expect(summary.totalGrosspay).toBeCloseTo(
      summary.totalNetpay + summary.totalPensionAndTax + summary.totalOtherDeductions + summary.nsitf,
      2
    );
    expect(summary.totalGrosspay).toBeCloseTo(
      summary.totalGrossWithLeave + summary.totalEmployerPension + summary.nsitf,
      2
    );

    // Explicit nhf=0 disables phantom NHF tax relief and still preserves exact accounting identity
    const zeroNhfRow = recalculateCitadelPayrollRow({ ...rows[0], nhf: 0 });
    expect(zeroNhfRow.nhf).toBe(0);
    expect(zeroNhfRow.monthlyTax).toBeGreaterThan(rows[0].monthlyTax);
    const zeroNhfSummary = computeCitadelPayrollSummary([zeroNhfRow]);
    expect(zeroNhfSummary.totalGrosspay).toBeCloseTo(
      zeroNhfSummary.totalGrossWithLeave + zeroNhfSummary.totalEmployerPension + zeroNhfSummary.nsitf,
      2
    );
  });

  it('generates and parses HR Excel (.xlsx) onboarding checklist templates cleanly', () => {
    const xlsxBytes = generateSampleOnboardingXlsx();
    const arrayBuffer = xlsxBytes.buffer.slice(
      xlsxBytes.byteOffset,
      xlsxBytes.byteOffset + xlsxBytes.byteLength
    ) as ArrayBuffer;

    const parsed = parseOnboardingChecklistWorkbook(
      arrayBuffer,
      'CGCC_Custom_Onboarding_Checklist.xlsx',
      xlsxBytes.byteLength
    );

    expect(parsed.title).toBe('CGCC Custom Onboarding Checklist');
    expect(parsed.tasks.length).toBeGreaterThanOrEqual(8);
    expect(parsed.tasks.some((t) => t.department === 'IT')).toBe(true);
    expect(parsed.tasks.some((t) => t.department === 'PCCM')).toBe(true);
    expect(parsed.tasks.some((t) => t.department === 'Finance')).toBe(true);
    expect(parsed.tasks.some((t) => t.timeline === '90 Days')).toBe(true);
  });
});
