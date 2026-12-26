import { describe, it, expect, vi, beforeEach } from 'vitest';

// The UI workflow tests use the repository's local test fixtures. The direct
// Laravel repository contract is covered by the integration tests below.
vi.mock('../services/laravelClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/laravelClient')>();
  return { ...actual, isLaravelApiConfigured: () => false };
});

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PayrollView } from '../components/views/PayrollView';
import { Sidebar } from '../components/layout/Sidebar';
import { AuthContext } from '../context/AuthContext';
import { payrollRepository } from '../services';
import { getRolePermissions, isManagerUser } from '../utils/rbac';
import type { User, UserRole } from '../types';

function renderWithAuthRole(ui: React.ReactElement, role: UserRole = 'PCCM_SUPER_ADMIN', employeeId = 'emp-1', staffId = 'CGCC-001') {
  const user: User = {
    id: employeeId,
    employeeId,
    staffId,
    name: role === 'EMPLOYEE' ? 'Self-Service Staff' : 'Dr. Bukola Adeleke',
    email: 'staff@citadel.ng',
    role,
    entityId: 'entity-cgcc',
    entityName: 'Citadel Global Community Church (CGCC)',
    departmentId: 'dept-cgcc-pccm',
    departmentName: 'People, Culture & Change',
    jobTitle: role === 'EMPLOYEE' ? 'Operations Officer' : 'Chief People Officer',
    avatarUrl: '',
    permissions: role === 'EMPLOYEE' ? ['self_service'] : ['*'],
  };
  const permissions = getRolePermissions(role);
  const isManager = isManagerUser(user);

  return render(
    <AuthContext.Provider
      value={{
        currentUser: user,
        currentRole: role,
        currentPersona: {
          user,
          badgeLabel: role,
          description: user.jobTitle,
        },
        selectedEntityFilter: 'all',
        setSelectedEntityFilter: vi.fn(),
        switchPersona: vi.fn(() => true),
        backendEnabled: false,
        isAuthenticated: true,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
        permissions,
        canViewSensitiveData: permissions.canViewSensitiveData,
        canAccessAuditLogs: permissions.canViewAuditLogs,
        canManageEntities: permissions.canManageEntitiesAndDepts,
        canApproveLeave: permissions.canApproveLeave || isManager,
        canManageSettings: permissions.canManageSettings,
        isReadOnly: permissions.isReadOnly,
        isManager,
        refreshUser: vi.fn(),
        updateProfile: vi.fn(),
      }}
    >
      {ui}
    </AuthContext.Provider>
  );
}

describe('Payroll Domain & Sidebar Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders Payroll in the Sidebar under the MENU section', () => {
    const handleSelectModule = vi.fn();
    renderWithAuthRole(
      <Sidebar
        currentModule="dashboard"
        onSelectModule={handleSelectModule}
        isOpenMobile={false}
        onCloseMobile={vi.fn()}
      />
    );

    // Look for Payroll button in the navigation
    const payrollBtn = screen.getByRole('button', { name: /payroll/i });
    expect(payrollBtn).toBeDefined();

    fireEvent.click(payrollBtn);
    expect(handleSelectModule).toHaveBeenCalledWith('payroll');
  });

  it('renders PayrollView with overview stats, pay runs table, and tabs for HR roles', async () => {
    renderWithAuthRole(<PayrollView />);

    // Header title
    expect(screen.getByText('Payroll & Compensation Management')).toBeDefined();

    // Summary cards
    expect(screen.getByText('YTD Payroll Volume')).toBeDefined();
    expect(screen.getByText('Latest Net Payout')).toBeDefined();
    expect(screen.getByText('Structure Coverage')).toBeDefined();
    expect(screen.getByText('Revolving Loans')).toBeDefined();

    // Tabs
    expect(screen.getByRole('button', { name: /pay runs & cycles/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /salary structures/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /staff assignments/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /loans & advances/i })).toBeDefined();

    // Pay run PR-2026-10 should be visible (in KPI summary card and table row)
    await waitFor(
      () => {
        const runTags = screen.getAllByText('PR-2026-10');
        expect(runTags.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 4000 }
    );
  });

  it('opens Pay Run Generation Wizard with Chevron Stepper and steps through', async () => {
    const generateSpy = vi.spyOn(payrollRepository, 'generatePayrollRun');

    renderWithAuthRole(<PayrollView />);

    // Click "Generate Pay Run" in header
    const generateBtn = screen.getByRole('button', { name: /generate pay run/i });
    fireEvent.click(generateBtn);

    // Modal opens with ChevronStepper
    expect(screen.getByText('Generate Pay Run Cycle')).toBeDefined();
    expect(screen.getByText('Select Period')).toBeDefined();
    expect(screen.getByText('Details')).toBeDefined();
    expect(screen.getByText('Verify')).toBeDefined();
    expect(screen.getByText('Finish')).toBeDefined();

    // Advance to Step 2
    const nextBtn1 = screen.getByRole('button', { name: /next step/i });
    fireEvent.click(nextBtn1);
    expect(screen.getByText('Active Staff Eligibility Check')).toBeDefined();

    // Advance to Step 3
    const nextBtn2 = screen.getByRole('button', { name: /next step/i });
    fireEvent.click(nextBtn2);
    expect(screen.getByText('Estimated Baseline Basic Pay')).toBeDefined();

    // Advance to Step 4
    const nextBtn3 = screen.getByRole('button', { name: /next step/i });
    fireEvent.click(nextBtn3);
    expect(screen.getByText('Ready to Generate Draft Pay Run')).toBeDefined();

    // Finish & Generate
    const confirmBtn = screen.getByRole('button', { name: /generate pay run draft/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(generateSpy).toHaveBeenCalled();
    }, { timeout: 4000 });
  });

  it('allows switching to Salary Structures and Loans tabs', async () => {
    renderWithAuthRole(<PayrollView />);

    // Switch to Salary Structures tab
    const structuresTab = screen.getByRole('button', { name: /salary structures/i });
    fireEvent.click(structuresTab);

    await waitFor(() => {
      expect(screen.getByText('Executive & Pastoral Director Structure (Grade 1)')).toBeDefined();
    }, { timeout: 4000 });

    // Switch to Loans & Advances tab
    const loansTab = screen.getByRole('button', { name: /loans & advances/i });
    fireEvent.click(loansTab);

    await waitFor(() => {
      expect(screen.getByText('LN-2026-004')).toBeDefined();
      expect(screen.getByText('Home Appliance & Device Advance')).toBeDefined();
    }, { timeout: 4000 });
  });

  it('renders CGCC Worksheet & Template tab with 40/25/15/10/10 structure and preview', async () => {
    renderWithAuthRole(<PayrollView />);

    // Switch to CGCC Worksheet & Template tab
    const worksheetTab = screen.getByRole('button', { name: /cgcc worksheet & template/i });
    fireEvent.click(worksheetTab);

    await waitFor(() => {
      expect(screen.getByText('Official CGCC Structure')).toBeDefined();
      expect(screen.getByText('Download Excel Template')).toBeDefined();
      expect(screen.getByText('40%')).toBeDefined();
      expect(screen.getByText('25%')).toBeDefined();
      expect(screen.getByText('15%')).toBeDefined();
    }, { timeout: 4000 });

    // Click "Load Active CGCC Staff Data" button
    const loadDataBtn = screen.getAllByRole('button', { name: /load active cgcc staff data/i })[0];
    fireEvent.click(loadDataBtn);

    await waitFor(() => {
      expect(screen.getByText('Gross Volume')).toBeDefined();
      expect(screen.getByRole('button', { name: /commit worksheet to pay run/i })).toBeDefined();
    }, { timeout: 4000 });
  });

  it('scopes EMPLOYEE role strictly to Loans tab without admin tabs', async () => {
    renderWithAuthRole(<PayrollView />, 'EMPLOYEE', 'emp-3', 'CGCC/003');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /loans & advances/i })).toBeDefined();
    });

    expect(screen.queryByRole('button', { name: /pay runs & cycles/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /salary structures/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /payslips & history/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /generate pay run/i })).toBeNull();
  });

  describe('LaravelPayrollRepository API Integration', () => {
    beforeEach(() => {
      vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:8000');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('calls /payroll/templates when fetching salary templates', async () => {
      const { LaravelPayrollRepository } = await import('../services/laravelAdapter');
      const repo = new LaravelPayrollRepository();

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              id: 'st-live-1',
              name: 'Senior Leadership Structure',
              basic_salary: 750000,
              allowances: [],
              deductions: [],
              is_active: true,
            },
          ],
        }),
      } as any);

      const templates = await repo.getSalaryTemplates();
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/payroll/templates'),
        expect.any(Object)
      );
      expect(templates[0].name).toBe('Senior Leadership Structure');
      fetchSpy.mockRestore();
    });

    it('calls POST /payroll/runs when generating a pay run', async () => {
      const { LaravelPayrollRepository } = await import('../services/laravelAdapter');
      const repo = new LaravelPayrollRepository();

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: 'run-999',
            run_number: 'PR-2026-99',
            title: 'Live Backend Run',
            period_start: '2026-11-01',
            period_end: '2026-11-30',
            status: 'draft',
            total_gross: 5000000,
            total_net: 4200000,
          },
        }),
      } as any);

      const run = await repo.generatePayrollRun({
        title: 'Live Backend Run',
        period_start: '2026-11-01',
        period_end: '2026-11-30',
      });

      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/payroll/runs'),
        expect.objectContaining({
          method: 'POST',
        })
      );
      expect(run.run_number).toBe('PR-2026-99');
      fetchSpy.mockRestore();
    });

    it('calls POST /payroll/runs/:id/finalize when finalizing a pay run', async () => {
      const { LaravelPayrollRepository } = await import('../services/laravelAdapter');
      const repo = new LaravelPayrollRepository();

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: 'run-999',
            run_number: 'PR-2026-99',
            status: 'approved',
          },
        }),
      } as any);

      const run = await repo.finalizePayrollRun('run-999');
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/payroll/runs/run-999/finalize'),
        expect.objectContaining({ method: 'POST' })
      );
      expect(run.status).toBe('approved');
      fetchSpy.mockRestore();
    });

    it('calls PATCH /payroll/loans/:id/approve when approving a loan', async () => {
      const { LaravelPayrollRepository } = await import('../services/laravelAdapter');
      const repo = new LaravelPayrollRepository();

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: 'loan-55',
            loan_number: 'LN-2026-55',
            status: 'active',
          },
        }),
      } as any);

      const loan = await repo.approveLoan('loan-55');
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/payroll/loans/loan-55/approve'),
        expect.objectContaining({ method: 'PATCH' })
      );
      expect(loan.status).toBe('active');
      fetchSpy.mockRestore();
    });

    it('calls PATCH /payroll/runs/:id and DELETE /payroll/runs/:id for draft run edits and deletion', async () => {
      const { LaravelPayrollRepository } = await import('../services/laravelAdapter');
      const repo = new LaravelPayrollRepository();

      const patchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            id: 'run-55',
            run_number: 'PR-2026-55',
            title: 'Revised Draft Run',
            status: 'draft',
          },
        }),
      } as any);

      const updated = await repo.updatePayrollRun('run-55', {
        title: 'Revised Draft Run',
        period_label: 'Revised Draft Run',
      });
      expect(patchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/payroll/runs/run-55'),
        expect.objectContaining({ method: 'PATCH' })
      );
      expect(updated.title).toBe('Revised Draft Run');
      patchSpy.mockRestore();

      const deleteSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 204,
        json: async () => ({}),
      } as any);

      await repo.deletePayrollRun('run-55');
      expect(deleteSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/payroll/runs/run-55'),
        expect.objectContaining({ method: 'DELETE' })
      );
      deleteSpy.mockRestore();
    });
  });

  describe('Production Payroll Flows (Search, Edit, Delete, Preview, Structures, Loans, Statutory, Payslip & Bank CSV)', () => {
    it('filters pay runs by search query, renders preview totals footer, and refreshes monthly preview', async () => {
      const summarySpy = vi.spyOn(payrollRepository, 'getMonthlySummary');
      renderWithAuthRole(<PayrollView />);

      await waitFor(() => {
        expect(screen.getAllByText('PR-2026-10').length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText(/Totals \(\d+ Staff\)/i)).toBeDefined();
      }, { timeout: 4000 });

      // Search filters down to PR-2026-11 only
      const searchInput = screen.getByLabelText('Search pay runs');
      fireEvent.change(searchInput, { target: { value: 'PR-2026-11' } });
      expect(screen.getByText('PR-2026-11')).toBeDefined();

      // Unmatched query displays empty state
      fireEvent.change(searchInput, { target: { value: 'NON-EXISTENT-RUN-999' } });
      expect(screen.getByText('No matching pay runs found')).toBeDefined();
      fireEvent.change(searchInput, { target: { value: '' } });

      // Refresh preview calls repository
      fireEvent.click(screen.getByRole('button', { name: /refresh preview/i }));
      await waitFor(() => {
        expect(summarySpy).toHaveBeenCalled();
      });
    });

    it('validates and edits a draft pay run, then deletes a draft pay run after confirmation', async () => {
      const updateSpy = vi.spyOn(payrollRepository, 'updatePayrollRun');
      const deleteSpy = vi.spyOn(payrollRepository, 'deletePayrollRun');
      renderWithAuthRole(<PayrollView />);

      await waitFor(() => {
        expect(screen.getByLabelText('Edit PR-2026-11')).toBeDefined();
      }, { timeout: 4000 });

      // Open Edit modal for draft run PR-2026-11
      fireEvent.click(screen.getByLabelText('Edit PR-2026-11'));
      expect(screen.getByText(/Edit Draft Pay Run — PR-2026-11/i)).toBeDefined();

      // Blank title shows inline validation error
      const titleInput = screen.getByLabelText(/Pay Run Title/i);
      fireEvent.change(titleInput, { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
      expect(screen.getByRole('alert').textContent).toMatch(/title is required/i);

      // Valid edit persists
      fireEvent.change(titleInput, { target: { value: 'November 2026 Audited Draft' } });
      fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
      await waitFor(() => {
        expect(updateSpy).toHaveBeenCalledWith(
          'run-2026-11',
          expect.objectContaining({ title: 'November 2026 Audited Draft' })
        );
      });

      // Open Delete confirmation modal and confirm
      await waitFor(() => {
        expect(screen.getByLabelText('Delete PR-2026-11')).toBeDefined();
      });
      fireEvent.click(screen.getByLabelText('Delete PR-2026-11'));
      expect(screen.getByText('Delete Draft Pay Run?')).toBeDefined();

      fireEvent.click(screen.getByRole('button', { name: /confirm delete/i }));
      await waitFor(() => {
        expect(deleteSpy).toHaveBeenCalledWith('run-2026-11');
      });
    });

    it('creates a salary structure, assigns it to staff, records a loan, and updates coverage progress', async () => {
      const createTplSpy = vi.spyOn(payrollRepository, 'createSalaryTemplate');
      const assignSpy = vi.spyOn(payrollRepository, 'assignSalaryTemplate');
      const createLoanSpy = vi.spyOn(payrollRepository, 'createLoan');

      renderWithAuthRole(<PayrollView />);

      await waitFor(() => {
        expect(screen.getByRole('progressbar', { name: /salary structure coverage/i })).toBeDefined();
      }, { timeout: 4000 });

      // Create Salary Structure with inline validation check first
      fireEvent.click(screen.getByRole('button', { name: /new structure/i }));
      fireEvent.click(screen.getByRole('button', { name: /save structure/i }));
      expect(screen.getByRole('alert').textContent).toMatch(/enter a salary structure name/i);

      const nameInput = screen.getByPlaceholderText(/Media & Technology Specialist/i);
      fireEvent.change(nameInput, { target: { value: 'CSOG Faculty Structure (Grade 2)' } });
      fireEvent.click(screen.getByRole('button', { name: /save structure/i }));

      await waitFor(() => {
        expect(createTplSpy).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'CSOG Faculty Structure (Grade 2)' })
        );
      });

      // Assign Staff modal
      fireEvent.click(screen.getByRole('button', { name: /assign staff/i }));
      const selects = screen.getAllByRole('combobox');
      // First combobox inside modal is Employee, second is Salary Structure (skip page filter selects by taking last 2)
      const empSelect = selects[selects.length - 2];
      const tplSelect = selects[selects.length - 1];
      const empOptionVal = (empSelect.querySelectorAll('option')[1] as HTMLOptionElement)?.value;
      const tplOptionVal = (tplSelect.querySelectorAll('option')[1] as HTMLOptionElement)?.value;
      fireEvent.change(empSelect, { target: { value: empOptionVal } });
      fireEvent.change(tplSelect, { target: { value: tplOptionVal } });
      fireEvent.click(screen.getByRole('button', { name: /confirm assignment/i }));

      await waitFor(() => {
        expect(assignSpy).toHaveBeenCalled();
      });

      // Record Staff Loan
      fireEvent.click(screen.getByRole('button', { name: /loans & advances/i }));
      fireEvent.click(screen.getByRole('button', { name: /issue staff loan/i }));
      const loanSelects = screen.getAllByRole('combobox');
      const loanEmpSelect = loanSelects[loanSelects.length - 1];
      const loanEmpVal = (loanEmpSelect.querySelectorAll('option')[1] as HTMLOptionElement)?.value;
      fireEvent.change(loanEmpSelect, { target: { value: loanEmpVal } });
      fireEvent.click(screen.getByRole('button', { name: /submit application/i }));

      await waitFor(() => {
        expect(createLoanSpy).toHaveBeenCalled();
      });
    });

    it('edits Nigerian statutory rates with validation, views an official payslip, and exports bank disbursement CSV', async () => {
      renderWithAuthRole(<PayrollView />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /^statutory rates$/i })).toBeDefined();
      }, { timeout: 4000 });

      // Open Statutory Rate Settings modal
      fireEvent.click(screen.getByRole('button', { name: /^statutory rates$/i }));
      expect(screen.getByText('Nigerian Statutory Rate Settings')).toBeDefined();

      // Invalid rate triggers inline validation alert
      const eePensionInput = screen.getByLabelText(/Employee Pension/i);
      fireEvent.change(eePensionInput, { target: { value: '85' } });
      fireEvent.click(screen.getByRole('button', { name: /save statutory rates/i }));
      expect(screen.getByRole('alert').textContent).toMatch(/between 0% and 50%/i);

      // Valid update saves to localStorage
      fireEvent.change(eePensionInput, { target: { value: '8.5' } });
      fireEvent.click(screen.getByRole('button', { name: /save statutory rates/i }));
      await waitFor(() => {
        expect(screen.getByText(/8\.5% EE/i)).toBeDefined();
      });

      // Switch to Payslips tab, open formatted Official Payslip viewer, and export Bank Disbursement CSV
      fireEvent.click(screen.getByRole('button', { name: /^payslips/i }));
      await waitFor(() => {
        expect(screen.getAllByRole('button', { name: /view payslip/i }).length).toBeGreaterThanOrEqual(1);
      });

      fireEvent.click(screen.getAllByRole('button', { name: /view payslip/i })[0]);
      expect(screen.getByText(/Citadel People Hub · Official Payslip/i)).toBeDefined();
      expect(screen.getByText('Net Take-Home Pay')).toBeDefined();
      fireEvent.click(screen.getByLabelText('Close payslip viewer'));

      // Export Bank Disbursement CSV
      fireEvent.click(screen.getByRole('button', { name: /export bank disbursement csv/i }));
      await waitFor(() => {
        expect(screen.getByText(/Bank disbursement CSV exported/i)).toBeDefined();
      });

      // Switch to Deductions & Provident Fund tab and verify live updated rate label
      fireEvent.click(screen.getByRole('button', { name: /deductions & provident fund/i }));
      expect(screen.getByText(/Provident Fund & Pension Pool/i)).toBeDefined();
      expect(screen.getByText(/8\.5% Employee contribution/i)).toBeDefined();
    });
  });
});
