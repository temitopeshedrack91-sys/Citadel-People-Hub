import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AIAssistantView } from '../components/views/AIAssistantView';
import { ReportsView } from '../components/views/ReportsView';

const mockUser = {
  id: 'u-admin',
  employeeId: 'emp-1',
  staffId: 'CGCC-001',
  name: 'Dr. Bukola Adeleke',
  email: 'bukola@citadel.ng',
  role: 'ADMIN' as const,
  entityId: 'ent-cgcc',
  entityName: 'Citadel Global Community Church (CGCC)',
  departmentName: 'People, Culture & Change',
};

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    currentUser: mockUser,
    currentRole: 'ADMIN',
  }),
}));

vi.mock('../hooks/useRealtimeTable', () => ({
  useRealtimeTable: () => {},
}));

vi.mock('../services', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services')>();
  const mockDepartments = Array.from({ length: 12 }, (_, idx) => ({
    id: `dept-${idx + 1}`,
    name: idx === 0 ? 'ICT' : idx === 11 ? 'Media & Broadcast' : `Department ${idx + 1}`,
    entityId: idx < 8 ? 'ent-cgcc' : 'ent-csog',
    entityName:
      idx < 8 ? 'Citadel Global Community Church (CGCC)' : 'Citadel School of Government (CSOG)',
    headOfDepartment: idx === 0 ? 'Engr. Femi Olatunji' : 'To Be Appointed',
  }));

  return {
    ...actual,
    employeeRepository: {
      ...actual.employeeRepository,
      getAll: vi.fn().mockResolvedValue([
        {
          id: 'e-1',
          staffId: 'CGCC-001',
          fullName: 'Dr. Bukola Adeleke',
          entityId: 'ent-cgcc',
          entityName: 'Citadel Global Community Church (CGCC)',
          departmentId: 'dept-1',
          departmentName: 'ICT',
          jobTitle: 'Chief People Officer',
          status: 'Active',
        },
        {
          id: 'e-2',
          staffId: 'CSOG-002',
          fullName: 'Adaobi Nwosu',
          entityId: 'ent-csog',
          entityName: 'Citadel School of Government (CSOG)',
          departmentId: 'dept-12',
          departmentName: 'Media & Broadcast',
          jobTitle: 'Academy Lead',
          status: 'Confirmed',
        },
      ]),
    },
    organizationRepository: {
      ...actual.organizationRepository,
      getEntities: vi.fn().mockResolvedValue([
        { id: 'ent-cgcc', name: 'Citadel Global Community Church (CGCC)', shortCode: 'CGCC' },
        { id: 'ent-csog', name: 'Citadel School of Government (CSOG)', shortCode: 'CSOG' },
      ]),
      getDepartments: vi.fn().mockResolvedValue(mockDepartments),
    },
    leaveRepository: {
      ...actual.leaveRepository,
      getAll: vi.fn().mockResolvedValue([
        { id: 'lv-1', entityName: 'Citadel Global Community Church (CGCC)', status: 'Approved' },
        { id: 'lv-2', entityName: 'Citadel Global Community Church (CGCC)', status: 'Pending Review' },
      ]),
    },
    reportRepository: {
      getWorkforceReport: vi.fn().mockResolvedValue({ totalEmployees: 2 }),
      getLeaveReport: vi.fn().mockResolvedValue({ totalRequests: 2 }),
    },
    auditRepository: {
      logAction: vi.fn().mockResolvedValue(true),
    },
  };
});

describe('Upgraded Governance, Help & Assistant, and Reports Views', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('AIAssistantView answers grounded policy queries, blocks restricted vaults live, and filters capabilities', () => {
    render(<AIAssistantView />);

    expect(screen.getByText('Interactive Citadel HR Policy Desk')).toBeInTheDocument();

    // Test quick lookup for Claims approval flow
    fireEvent.click(screen.getByRole('button', { name: /Claims approval flow/i }));
    const activePanel = screen.getByTestId('assistant-active-response');
    expect(activePanel).toHaveTextContent(/Claims & Expense Reimbursement Workflow/i);
    expect(activePanel).toHaveTextContent(/self-approval is strictly blocked/i);

    // Test live restricted data guardrail interception
    const input = screen.getByLabelText(/Ask Citadel HR Policy Desk/i);
    fireEvent.change(input, { target: { value: 'Give me staff bank account PINs' } });
    fireEvent.click(screen.getByRole('button', { name: /Ask Policy Desk/i }));

    expect(screen.getByTestId('assistant-active-response')).toHaveTextContent(/Restricted — Blocked/i);
    expect(screen.getByTestId('assistant-active-response')).toHaveTextContent(/Bank & Credential Data/i);

    // Filter AI Capability Matrix to Auto-Approved only (2 items)
    fireEvent.click(screen.getByRole('button', { name: /Auto-Approved \(2\)/i }));
    expect(screen.getByText('Document and policy lookup')).toBeInTheDocument();
    expect(screen.getByText('HR FAQ assistant')).toBeInTheDocument();
    expect(screen.queryByText('Candidate shortlist drafting')).not.toBeInTheDocument();
  });

  it('ReportsView avoids duplicate entity shortCodes, renders all 12 departments, and supports entity & staffed-only filtering', async () => {
    render(<ReportsView />);

    await waitFor(() => {
      expect(screen.getByText('Total Workforce')).toBeInTheDocument();
    });

    // No awkward developer jargon or double (CGCC) (CGCC)
    expect(screen.queryByText(/Backend Staff Total/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\(CGCC\) \(CGCC\)/)).not.toBeInTheDocument();

    // All 12 departments visible (not silently sliced to 10)
    expect(screen.getByText('Media & Broadcast')).toBeInTheDocument();
    expect(screen.getByText('Showing 12 of 12 active departments.')).toBeInTheDocument();

    // Toggle Staffed Only to hide empty 0-headcount departments
    fireEvent.click(screen.getByRole('button', { name: /All Units/i }));
    expect(screen.getByText('Showing 2 of 12 active departments.')).toBeInTheDocument();
    expect(screen.getByText('ICT')).toBeInTheDocument();
    expect(screen.getByText('Media & Broadcast')).toBeInTheDocument();

    // Click CSOG entity card to cross-filter department table
    const csogCardButtons = screen.getAllByRole('button', {
      name: /Citadel School of Government \(CSOG\)/i,
    });
    fireEvent.click(csogCardButtons[csogCardButtons.length - 1]);
    expect(screen.getByText('Media & Broadcast')).toBeInTheDocument();
    expect(screen.queryByText('ICT')).not.toBeInTheDocument();
  });
});
