import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const {
  submitPayrollRunMock,
  approvePayrollRunMock,
  rejectPayrollRunMock,
  finalizePayrollRunMock,
  mockRunsState,
} = vi.hoisted(() => ({
  submitPayrollRunMock: vi.fn(),
  approvePayrollRunMock: vi.fn(),
  rejectPayrollRunMock: vi.fn(),
  finalizePayrollRunMock: vi.fn(),
  mockRunsState: {
    runs: [
      {
        id: '101',
        run_number: 'PR-2026-12-DRAFT',
        title: 'December 2026 Draft Run',
        period_label: 'December 2026 Draft Run',
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        pay_date: '2026-12-28',
        status: 'draft',
        total_gross: 500000,
        total_deduction: 90000,
        total_net: 410000,
      },
      {
        id: '102',
        run_number: 'PR-2026-12-PEND',
        title: 'December 2026 Pending Run',
        period_label: 'December 2026 Pending Run',
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        pay_date: '2026-12-28',
        status: 'pending_approval',
        total_gross: 600000,
        total_deduction: 110000,
        total_net: 490000,
      },
      {
        id: '103',
        run_number: 'PR-2026-12-APPR',
        title: 'December 2026 Approved Run',
        period_label: 'December 2026 Approved Run',
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        pay_date: '2026-12-28',
        status: 'approved',
        total_gross: 700000,
        total_deduction: 120000,
        total_net: 580000,
      },
    ],
  },
}));

vi.mock('../services/laravelClient', () => ({
  isLaravelApiConfigured: () => true,
}));

vi.mock('../services/payrollStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/payrollStorage')>();
  return {
    ...actual,
    syncStatutoryRatesFromServer: vi.fn().mockResolvedValue(actual.loadStatutoryRates()),
  };
});

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    currentUser: {
      id: 'u-hr-1',
      employeeId: '1',
      staffId: 'CGCC-001',
      name: 'Dr. Bukola Adeleke',
      email: 'bukola@citadel.ng',
      role: 'HR_STAFF',
      entityId: 'CGCC',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-1',
      departmentName: 'People, Culture & Change',
      jobTitle: 'Chief People Officer',
      avatarUrl: '',
      permissions: [],
    },
    currentRole: 'HR_STAFF',
  }),
}));

vi.mock('../hooks/useRealtimeTable', () => ({
  useRealtimeTable: () => undefined,
}));

vi.mock('../services', () => ({
  payrollRepository: {
    getPayrollRuns: vi.fn(async () => mockRunsState.runs),
    getPayslips: vi.fn(async () => []),
    getSalaryTemplates: vi.fn(async () => []),
    getAssignments: vi.fn(async () => []),
    getLoans: vi.fn(async () => []),
    getDeductions: vi.fn(async () => []),
    getProvidentFunds: vi.fn(async () => []),
    getMonthlySummary: vi.fn(async () => []),
    getBonuses: vi.fn(async () => []),
    submitPayrollRun: submitPayrollRunMock,
    approvePayrollRun: approvePayrollRunMock,
    rejectPayrollRun: rejectPayrollRunMock,
    finalizePayrollRun: finalizePayrollRunMock,
  },
  employeeRepository: {
    getAll: vi.fn(async () => []),
  },
  auditRepository: {
    logAction: vi.fn(async () => undefined),
  },
}));

import { PayrollView } from '../components/views/PayrollView';

describe('AUD-06: PayrollView Live Laravel Maker-Checker Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    submitPayrollRunMock.mockResolvedValue({ id: '101', run_number: 'PR-2026-12-DRAFT', status: 'pending_approval' });
    approvePayrollRunMock.mockResolvedValue({ id: '102', run_number: 'PR-2026-12-PEND', status: 'approved' });
    rejectPayrollRunMock.mockResolvedValue({ id: '102', run_number: 'PR-2026-12-PEND', status: 'draft' });
    finalizePayrollRunMock.mockResolvedValue({ id: '103', run_number: 'PR-2026-12-APPR', status: 'processed' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Submit for Approval (draft), Approve/Return (pending_approval), and Finalize & Lock (approved) instead of direct draft finalization', async () => {
    render(<PayrollView />);

    await waitFor(() => {
      expect(screen.getAllByText('PR-2026-12-DRAFT').length).toBeGreaterThan(0);
      expect(screen.getByText('PR-2026-12-PEND')).toBeInTheDocument();
      expect(screen.getByText('PR-2026-12-APPR')).toBeInTheDocument();
    });

    // Direct "Finalize & Approve" shortcut must NOT appear when connected to live Laravel maker-checker API
    expect(screen.queryByRole('button', { name: /Finalize & Approve/i })).not.toBeInTheDocument();

    // Status filter contains pending_approval option
    const statusSelect = screen.getByLabelText('Filter pay runs by status') as HTMLSelectElement;
    expect(Array.from(statusSelect.options).map((o) => o.value)).toContain('pending_approval');

    // Draft -> Submit for Approval
    fireEvent.click(screen.getByRole('button', { name: /Submit for Approval/i }));
    await waitFor(() => expect(submitPayrollRunMock).toHaveBeenCalledWith('101'));

    // Pending Approval -> Approve Run & Return to Draft
    fireEvent.click(screen.getByRole('button', { name: /Approve Run/i }));
    await waitFor(() => expect(approvePayrollRunMock).toHaveBeenCalledWith('102'));

    fireEvent.click(screen.getByRole('button', { name: /Return to Draft/i }));
    await waitFor(() => expect(rejectPayrollRunMock).toHaveBeenCalledWith('102', expect.any(String)));

    // Approved -> Finalize & Lock
    fireEvent.click(screen.getByRole('button', { name: /Finalize & Lock/i }));
    await waitFor(() => expect(finalizePayrollRunMock).toHaveBeenCalledWith('103'));
  });
});
