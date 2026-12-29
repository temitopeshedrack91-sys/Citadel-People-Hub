import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CitadelPayrollScheduleModal } from '../components/payroll/CitadelPayrollScheduleModal';
import { computeCitadelScheduleItemPreview } from '../domain/payroll/citadelWorkbook';
import type { PayrollItem, PayrollRun } from '../types/payroll';

function buildDraftRun(overrides: Partial<PayrollRun> = {}): PayrollRun {
  return {
    id: 'run-dec-2026',
    run_number: 'PR-2026-12',
    title: 'December 2026 Monthly Payroll',
    period_label: 'December 2026 Monthly Payroll',
    calculation_mode: 'citadel_template',
    days_in_month: 30,
    period_start: '2026-12-01',
    period_end: '2026-12-30',
    pay_date: '2026-12-28',
    status: 'draft',
    currency: 'NGN',
    total_gross: 600000,
    total_deduction: 48000,
    total_net: 552000,
    created_by: 'hr-user-1',
    ...overrides,
  };
}

function buildItems(): PayrollItem[] {
  return [
    {
      id: 'item-1',
      payroll_run_id: 'run-dec-2026',
      employee_id: 'emp-1',
      employee: {
        id: 'emp-1',
        first_name: 'Adaeze',
        last_name: 'Okafor',
        full_name: 'Adaeze Okafor',
        staff_id: 'CSOG/001',
      },
      basic_monthly: 120000,
      housing_monthly: 90000,
      transport_monthly: 90000,
      other_monthly_allowance: 0,
      monthly_gross: 300000,
      days_in_month: 30,
      days_worked: 30,
      earning_per_day: 10000,
      month_gross: 300000,
      leave_allowance: 0,
      total_gross_with_leave: 300000,
      basic_salary: 120000,
      allowance_total: 180000,
      gross_salary: 300000,
      provident_fund_deduction: 24000,
      voluntary_pension_deduction: 0,
      paye_etr: 0,
      tax_deduction: 0,
      loan_deduction: 10000,
      development_levy_deduction: 0,
      total_deduction: 34000,
      net_payable: 266000,
      net_salary: 266000,
      employer_pf_contribution: 30000,
      nsitf_contribution: 3000,
      has_qualifying_leave: true,
      qualifying_leave_id: 'lr-1',
      qualifying_leave_type: 'Annual Leave',
      qualifying_leave_dates: '2026-12-07 to 2026-12-18',
      payment_status: 'pending',
    },
    {
      id: 'item-2',
      payroll_run_id: 'run-dec-2026',
      employee_id: 'emp-2',
      employee: {
        id: 'emp-2',
        first_name: 'Chinedu',
        last_name: 'Balogun',
        full_name: 'Chinedu Balogun',
        staff_id: 'CSOG/002',
      },
      basic_monthly: 120000,
      housing_monthly: 90000,
      transport_monthly: 90000,
      other_monthly_allowance: 0,
      monthly_gross: 300000,
      days_in_month: 30,
      days_worked: 30,
      earning_per_day: 10000,
      month_gross: 300000,
      leave_allowance: 0,
      total_gross_with_leave: 300000,
      basic_salary: 120000,
      allowance_total: 180000,
      gross_salary: 300000,
      provident_fund_deduction: 24000,
      voluntary_pension_deduction: 0,
      paye_etr: 0,
      tax_deduction: 0,
      loan_deduction: 0,
      development_levy_deduction: 0,
      total_deduction: 24000,
      net_payable: 276000,
      net_salary: 276000,
      employer_pf_contribution: 30000,
      nsitf_contribution: 3000,
      has_qualifying_leave: false,
      payment_status: 'pending',
    },
  ];
}

describe('Citadel Approved 18-Column Payroll Schedule & Formula Parity', () => {
  it('matches December 2026 Excel Template Row 7 exact formula outputs', () => {
    const res = computeCitadelScheduleItemPreview({
      basicMonthly: 5,
      housingMonthly: 6,
      transportMonthly: 7,
      daysInMonth: 30,
      daysWorked: 30,
      leaveAllowance: 0,
      payeEtr: 14.9071,
      voluntaryPension: 0,
      loanDeduction: 0,
      developmentLevy: 0,
    });

    expect(res.monthlyGross).toBe(18);
    expect(res.earningPerDay).toBe(0.6);
    expect(res.monthGross).toBe(18);
    expect(res.totalGrossWithLeave).toBe(18);
    expect(res.pensionContribution).toBe(1.44);
    expect(res.payeTax).toBe(2.68);
    expect(res.totalDeductions).toBe(4.12);
    expect(res.monthlyNetPay).toBe(13.88);
    expect(res.employerPension).toBe(1.8);
    expect(res.nsitf).toBe(0.18);
  });

  it('renders the exact 18 approved payroll columns in order plus separate Employer Pension and NSITF', () => {
    render(
      <CitadelPayrollScheduleModal
        run={buildDraftRun()}
        items={buildItems()}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    const table = screen.getByRole('table');
    const headerRows = within(table).getAllByRole('row');
    const colHeaders = within(headerRows[1])
      .getAllByRole('columnheader')
      .map((th) => th.textContent?.trim());

    expect(colHeaders.slice(0, 20)).toEqual([
      '1. Employee Name (Surname, Name)',
      '2. Basic',
      '3. Housing',
      '4. Transport',
      '5. Total Monthly Gross Emolument',
      '6. Number of Days in the Month',
      '7. Number of Days Worked',
      '8. Earning per Day',
      '9. Month Gross',
      '10. Leave Allowance',
      '11. Total Gross Emolument with Leave',
      '12. Pension Contribution',
      '13. Voluntary Pension Contribution',
      '14. PAYE at Effective Tax Rate (ETR)',
      '15. Loan Deduction',
      '16. Development Levy',
      '17. Total Deductions',
      '18. Monthly Net Pay',
      'Employer Pension',
      'NSITF',
    ]);

    // Names formatted as Surname, Name
    expect(screen.getByText('Okafor, Adaeze')).toBeInTheDocument();
    expect(screen.getByText('Balogun, Chinedu')).toBeInTheDocument();

    // Leave Allowance enabled ONLY for employee with qualifying leave
    const leaveInputQualifying = screen.getByLabelText('Leave allowance for Okafor, Adaeze') as HTMLInputElement;
    const leaveInputNonQualifying = screen.getByLabelText('Leave allowance for Balogun, Chinedu') as HTMLInputElement;
    expect(leaveInputQualifying.disabled).toBe(false);
    expect(leaveInputNonQualifying.disabled).toBe(true);
  });

  it('recalculates live when HR edits Days Worked, Leave Allowance, ETR, Voluntary Pension, and Dev Levy, then saves to server', async () => {
    const onSaveItem = vi.fn(async (_runId, itemId, payload) => {
      const base = buildItems().find((i) => i.id === itemId)!;
      const calc = computeCitadelScheduleItemPreview({
        basicMonthly: 120000,
        housingMonthly: 90000,
        transportMonthly: 90000,
        daysInMonth: 30,
        daysWorked: payload.days_worked ?? 30,
        leaveAllowance: payload.leave_allowance ?? 0,
        payeEtr: payload.paye_etr ?? 0,
        voluntaryPension: payload.voluntary_pension_deduction ?? 0,
        loanDeduction: base.loan_deduction ?? 0,
        developmentLevy: payload.development_levy_deduction ?? 0,
      });
      return {
        item: {
          ...base,
          days_worked: calc.daysWorked,
          month_gross: calc.monthGross,
          leave_allowance: calc.leaveAllowance,
          total_gross_with_leave: calc.totalGrossWithLeave,
          provident_fund_deduction: calc.pensionContribution,
          voluntary_pension_deduction: calc.voluntaryPensionContribution,
          paye_etr: calc.payeEtr,
          tax_deduction: calc.payeTax,
          development_levy_deduction: calc.developmentLevy,
          total_deduction: calc.totalDeductions,
          net_payable: calc.monthlyNetPay,
          employer_pf_contribution: calc.employerPension,
          nsitf_contribution: calc.nsitf,
        },
      };
    });

    render(
      <CitadelPayrollScheduleModal
        run={buildDraftRun()}
        items={buildItems()}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={onSaveItem}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    // Edit Okafor, Adaeze: 15 days worked, ₦50,000 leave allowance, 10% ETR
    const daysInput = screen.getByLabelText('Days worked for Okafor, Adaeze');
    const leaveInput = screen.getByLabelText('Leave allowance for Okafor, Adaeze');
    const etrInput = screen.getByLabelText('ETR percentage for Okafor, Adaeze');

    fireEvent.change(daysInput, { target: { value: '15' } });
    fireEvent.change(leaveInput, { target: { value: '50000' } });
    fireEvent.change(etrInput, { target: { value: '10' } });

    // Live recalculation: Month Gross = ₦150,000, Total Gross with Leave = ₦200,000, PAYE = ₦20,000, Pension = ₦12,000, Loan = ₦10,000 => Total Ded = ₦42,000, Net = ₦158,000
    expect(screen.getAllByText(/150,000\.00/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/200,000\.00/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/158,000\.00/).length).toBeGreaterThanOrEqual(1);

    fireEvent.blur(etrInput);
    await waitFor(() => {
      expect(onSaveItem).toHaveBeenCalledWith(
        'run-dec-2026',
        'item-1',
        expect.objectContaining({
          days_in_month: 30,
          days_worked: 15,
          leave_allowance: 50000,
          paye_etr: 10,
        })
      );
    });
  });

  it('blocks submission on invalid Days Worked and enforces read-only + anti-self-approval on pending_approval runs', () => {
    const onSubmitRun = vi.fn();
    const { rerender } = render(
      <CitadelPayrollScheduleModal
        run={buildDraftRun()}
        items={buildItems()}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onSubmitRun={onSubmitRun}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    // Enter invalid days worked (35 in a 30-day period)
    const daysInput = screen.getByLabelText('Days worked for Okafor, Adaeze');
    fireEvent.change(daysInput, { target: { value: '35' } });
    expect(screen.getByRole('alert').textContent).toMatch(/cannot exceed 30 days/i);

    const submitBtn = screen.getByRole('button', { name: /submit for approval/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Rerender as pending_approval opened by the preparer (hr-user-1): inputs locked & self-approval blocked
    rerender(
      <CitadelPayrollScheduleModal
        run={buildDraftRun({ status: 'pending_approval', created_by: 'hr-user-1', submitted_by: 'hr-user-1' })}
        items={buildItems()}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onApproveRun={vi.fn()}
        onRejectRun={vi.fn()}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    expect(screen.queryByLabelText('Days worked for Okafor, Adaeze')).toBeNull();
    expect(screen.getByText(/Self-approval blocked/i)).toBeInTheDocument();
    expect((screen.getByRole('button', { name: /approve payroll/i }) as HTMLButtonElement).disabled).toBe(true);

    // Rerender as distinct higher approver (approver-2): Approve Payroll button enabled
    rerender(
      <CitadelPayrollScheduleModal
        run={buildDraftRun({ status: 'pending_approval', created_by: 'hr-user-1', submitted_by: 'hr-user-1' })}
        items={buildItems()}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="approver-2"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onApproveRun={vi.fn()}
        onRejectRun={vi.fn()}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    expect((screen.getByRole('button', { name: /approve payroll/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('supports adding and removing employees on a draft payroll run', async () => {
    const onAddEmployee = vi.fn(async () => ({ item: buildItems()[1] }));
    const onRemoveItem = vi.fn(async () => ({}));

    render(
      <CitadelPayrollScheduleModal
        run={buildDraftRun()}
        items={[buildItems()[0]]}
        loading={false}
        employees={[
          {
            id: 'emp-1',
            staffId: 'CSOG/001',
            firstName: 'Adaeze',
            lastName: 'Okafor',
            email: 'adaeze@citadel.ng',
            entityId: 'entity-csog',
            entityName: 'CSOG',
            departmentId: 'dept-1',
            departmentName: 'Admin',
            jobTitle: 'Officer',
            status: 'Active',
            employmentType: 'Full-Time',
            dateJoined: '2025-01-01',
            workLocation: 'Lagos',
            phone: '08000000001',
            avatarUrl: '',
          } as any,
          {
            id: 'emp-3',
            staffId: 'CSOG/003',
            firstName: 'Kemi',
            lastName: 'Adeyemi',
            email: 'kemi@citadel.ng',
            entityId: 'entity-csog',
            entityName: 'CSOG',
            departmentId: 'dept-1',
            departmentName: 'Admin',
            jobTitle: 'Analyst',
            status: 'Active',
            employmentType: 'Full-Time',
            dateJoined: '2025-06-01',
            workLocation: 'Lagos',
            phone: '08000000003',
            avatarUrl: '',
          } as any,
        ]}
        assignments={[
          { id: 'a-1', employee_id: 'emp-1', salary_template_id: 't-1', basic_salary: 120000, effective_date: '2026-01-01', is_active: true },
          { id: 'a-3', employee_id: 'emp-3', salary_template_id: 't-1', basic_salary: 120000, effective_date: '2026-01-01', is_active: true },
        ]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onAddEmployee={onAddEmployee}
        onRemoveItem={onRemoveItem}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    const addSelect = screen.getByLabelText('Add employee to draft payroll run');
    fireEvent.change(addSelect, { target: { value: 'emp-3' } });
    const daysInput = screen.getByLabelText('Initial days worked for added employee');
    fireEvent.change(daysInput, { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));

    await waitFor(() => {
      expect(onAddEmployee).toHaveBeenCalledWith('run-dec-2026', {
        employee_id: 'emp-3',
        days_in_month: 30,
        days_worked: 18,
      });
    });

    fireEvent.click(screen.getByLabelText('Remove Okafor, Adaeze from payroll run'));
    await waitFor(() => {
      expect(onRemoveItem).toHaveBeenCalledWith('run-dec-2026', 'item-1');
    });
  });

  it('covers Sussan Test Cases 4, 5, 6 and simple schedule search/filter navigation (different ETRs on same salary, voluntary pension + loan, separate employer benefits)', () => {
    // Test Case 4: Two employees on identical ₦300,000 gross with different ETRs (8% vs 14%)
    const empLowEtr = computeCitadelScheduleItemPreview({
      basicMonthly: 120000,
      housingMonthly: 90000,
      transportMonthly: 90000,
      daysInMonth: 30,
      daysWorked: 30,
      leaveAllowance: 0,
      payeEtr: 8,
      voluntaryPension: 0,
      loanDeduction: 0,
      developmentLevy: 0,
    });
    const empHighEtr = computeCitadelScheduleItemPreview({
      basicMonthly: 120000,
      housingMonthly: 90000,
      transportMonthly: 90000,
      daysInMonth: 30,
      daysWorked: 30,
      leaveAllowance: 0,
      payeEtr: 14,
      voluntaryPension: 0,
      loanDeduction: 0,
      developmentLevy: 0,
    });
    expect(empLowEtr.payeTax).toBe(24000);
    expect(empHighEtr.payeTax).toBe(42000);
    expect(empLowEtr.monthlyNetPay).toBeGreaterThan(empHighEtr.monthlyNetPay);

    // Test Case 5 & 6: Voluntary pension + loan deduction + employer pension/NSITF NOT deducted from net pay
    const withVolPenAndLoan = computeCitadelScheduleItemPreview({
      basicMonthly: 120000,
      housingMonthly: 90000,
      transportMonthly: 90000,
      daysInMonth: 30,
      daysWorked: 30,
      leaveAllowance: 0,
      payeEtr: 10,
      voluntaryPension: 15000,
      loanDeduction: 20000,
      developmentLevy: 5000,
    });
    // Deductions = 24,000 (8% Pension) + 15,000 (Vol Pen) + 30,000 (10% PAYE) + 20,000 (Loan) + 5,000 (Dev Levy) = 94,000
    expect(withVolPenAndLoan.totalDeductions).toBe(94000);
    expect(withVolPenAndLoan.monthlyNetPay).toBe(206000);
    // Employer benefits shown separately (10% BHT = 30,000; 1% Month Gross = 3,000), NOT included in totalDeductions
    expect(withVolPenAndLoan.employerPension).toBe(30000);
    expect(withVolPenAndLoan.nsitf).toBe(3000);

    // Verify simple UI filter chips (On Leave / Partial Month) & search
    const items = buildItems();
    items[1].days_worked = 15;
    render(
      <CitadelPayrollScheduleModal
        run={buildDraftRun()}
        items={items}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    // Filter to On Leave shows only Okafor, Adaeze
    fireEvent.click(screen.getByRole('button', { name: /On Leave \(1\)/i }));
    expect(screen.getByText('Okafor, Adaeze')).toBeInTheDocument();
    expect(screen.queryByText('Balogun, Chinedu')).toBeNull();

    // Filter to Partial Month shows only Balogun, Chinedu
    fireEvent.click(screen.getByRole('button', { name: /Partial Month \(1\)/i }));
    expect(screen.getByText('Balogun, Chinedu')).toBeInTheDocument();
    expect(screen.queryByText('Okafor, Adaeze')).toBeNull();

    // Return to All
    fireEvent.click(screen.getByRole('button', { name: /All \(2\)/i }));
    expect(screen.getByText('Okafor, Adaeze')).toBeInTheDocument();
    expect(screen.getByText('Balogun, Chinedu')).toBeInTheDocument();
  });

  it('populates Basic, Housing, Transport, Monthly Gross, Earning/Day, and NSITF for pre-migration legacy rows with zeroed new columns', () => {
    const legacyItem: PayrollItem = {
      id: 'legacy-1',
      payroll_run_id: 'run-dec-2026',
      employee_id: 'emp-1',
      employee: {
        id: 'emp-1',
        first_name: 'Tunde',
        last_name: 'Bakare',
        full_name: 'Tunde Bakare',
        staff_id: 'CGCC-000',
      },
      // Simulate pre-migration DB default 0.00 columns
      basic_monthly: 0,
      housing_monthly: 0,
      transport_monthly: 0,
      other_monthly_allowance: 0,
      monthly_gross: 0,
      days_in_month: 30,
      days_worked: 30,
      earning_per_day: 0,
      month_gross: 0,
      leave_allowance: 0,
      total_gross_with_leave: 0,
      // Real legacy columns preserved in DB
      basic_salary: 360000,
      allowance_total: 540000,
      gross_salary: 900000,
      provident_fund_deduction: 72000,
      tax_deduction: 90000,
      total_deduction: 162000,
      net_payable: 738000,
      net_salary: 738000,
      employer_pf_contribution: 90000,
      nsitf_contribution: 0,
      payment_status: 'paid',
    };

    render(
      <CitadelPayrollScheduleModal
        run={buildDraftRun({ status: 'paid' })}
        items={[legacyItem]}
        loading={false}
        employees={[]}
        assignments={[]}
        currentUserId="hr-user-1"
        useMakerCheckerFlow={true}
        onClose={vi.fn()}
        onSaveItem={vi.fn()}
        onMarkPaid={vi.fn()}
        onViewPayslip={vi.fn()}
        onExportBankCsv={vi.fn()}
      />
    );

    // Must show real ₦900,000.00 Monthly Gross, ₦360,000.00 Basic, ₦270,000.00 Housing/Transport, ₦30,000.00 Earning/Day, ₦9,000.00 NSITF
    expect(screen.getAllByText(/900,000\.00/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/360,000\.00/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/270,000\.00/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/30,000\.00/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/9,000\.00/).length).toBeGreaterThanOrEqual(1);
  });
});
