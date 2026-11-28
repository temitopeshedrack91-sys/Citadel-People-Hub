import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../services/laravelClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/laravelClient')>();
  return { ...actual, isLaravelApiConfigured: () => false };
});

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthContext } from '../context/AuthContext';
import { AttendanceView } from '../components/views/AttendanceView';
import { TeamNotesView } from '../components/views/TeamNotesView';
import { AuditLogsView } from '../components/views/AuditLogsView';
import { getRolePermissions, isManagerUser } from '../utils/rbac';
import { auditRepository, timesheetRepository } from '../services';
import { createTeamNote, fetchTeamNotes, loadTeamNotes } from '../services/teamNotesStore';
import { LaravelAuditRepository } from '../services/laravelAdapter';
import type { AuditLogEntry, User, UserRole } from '../types';

function renderWithAuth(ui: React.ReactElement, role: UserRole = 'EMPLOYEE', employeeId = 'emp-1') {
  const user: User = {
    id: employeeId,
    employeeId,
    staffId: 'CGCC-001',
    name: role === 'VIEWER' ? 'Audit Observer' : 'Bayu Staff',
    email: 'bayu@citadel.ng',
    role,
    entityId: 'entity-cgcc',
    entityName: 'Citadel Global Community Church (CGCC)',
    departmentId: 'dept-cgcc-ict',
    departmentName: 'Information & Communication Technology',
    jobTitle: role === 'VIEWER' ? 'Auditor' : 'Systems Specialist',
    avatarUrl: '',
    permissions: role === 'VIEWER' ? ['read_only'] : ['self_service'],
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

describe('Phase 15 Remediation: Team Notes Persistence & Multi-Row Timesheet Activity Modal', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('persists created Team Notes and emits synchronization event across views', async () => {
    const syncSpy = vi.fn();
    window.addEventListener('citadel:team-notes-updated', syncSpy);

    const created = await createTeamNote({
      title: 'Handover Protocol Check',
      category: 'In Progress',
      description: 'Verify shared services roster before Sunday service.',
      collaborators: 'Collaborate with Sussan Afuwape',
      avatars: [{ initials: 'SA', bg: 'bg-[#174EA6]', name: 'Sussan Afuwape' }],
    });

    expect(created.title).toBe('Handover Protocol Check');
    expect(syncSpy).toHaveBeenCalled();

    const fetched = await fetchTeamNotes();
    expect(fetched.some((n) => n.title === 'Handover Protocol Check')).toBe(true);
    expect(loadTeamNotes().some((n) => n.title === 'Handover Protocol Check')).toBe(true);

    window.removeEventListener('citadel:team-notes-updated', syncSpy);
  });

  it('prevents VIEWER role from creating Team Notes in TeamNotesView', async () => {
    renderWithAuth(<TeamNotesView />, 'VIEWER', 'emp-viewer');
    expect(screen.queryByRole('button', { name: /new team note/i })).not.toBeInTheDocument();
  });

  it('allows multi-row activity entry and submission in Weekly Timesheet Activity Modal', async () => {
    const saveSpy = vi.spyOn(timesheetRepository, 'saveDraftTimesheet');
    const submitSpy = vi.spyOn(timesheetRepository, 'submitTimesheet');

    renderWithAuth(<AttendanceView />, 'EMPLOYEE', 'emp-4');

    const timesheetsTab = await screen.findByRole('tab', { name: /weekly timesheets/i });
    fireEvent.click(timesheetsTab);

    const openBtn = await screen.findByTestId('open-timesheet-modal-btn');
    fireEvent.click(openBtn);

    const modal = await screen.findByTestId('weekly-timesheet-modal');
    expect(modal).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('add-timesheet-row-btn'));

    const descInputs = screen.getAllByPlaceholderText(/describe project deliverable or operational task/i);
    expect(descInputs.length).toBe(2);

    fireEvent.change(descInputs[0], { target: { value: 'ZKTeco attendance sync audit' } });
    fireEvent.change(descInputs[1], { target: { value: 'Payroll exception reconciliation' } });

    expect(screen.getByText('16 hrs')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('submit-timesheet-approval-btn'));

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(submitSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('weekly-timesheet-modal')).not.toBeInTheDocument();
    });

    const payload = saveSpy.mock.calls[0][0];
    expect(payload.employeeId).toBe(4);
    expect(payload.items).toHaveLength(2);
    expect(payload.items[0].activityName).toBe('ZKTeco attendance sync audit');
    expect(payload.items[1].activityName).toBe('Payroll exception reconciliation');
  });

  it('hides Weekly Timesheet submission trigger for VIEWER role', async () => {
    renderWithAuth(<AttendanceView />, 'VIEWER', 'emp-viewer');

    const timesheetsTab = await screen.findByRole('tab', { name: /weekly timesheets/i });
    fireEvent.click(timesheetsTab);

    expect(screen.queryByTestId('open-timesheet-modal-btn')).not.toBeInTheDocument();
  });

  it('supports cursor-based pagination in AuditLogsView and deduplicates appended entries', async () => {
    const page1: AuditLogEntry[] = [
      {
        id: '100',
        timestamp: '2026-11-28 09:00',
        userId: '1',
        userName: 'Tunde Admin',
        userRole: 'ADMIN',
        module: 'Leave Management',
        action: 'Approve Leave',
        recordAffectedId: 'leave-10',
        recordAffectedTitle: 'Bayu Staff Annual Leave',
        previousValue: 'Pending',
        newValue: 'Approved',
        severity: 'Info',
      },
    ];
    const page2: AuditLogEntry[] = [
      // Overlapping duplicate id '100' plus new older entry '50'
      page1[0],
      {
        id: '50',
        timestamp: '2026-11-27 14:30',
        userId: '2',
        userName: 'Sussan HR',
        userRole: 'HR_STAFF',
        module: 'Employee Management',
        action: 'Update Profile',
        recordAffectedId: 'emp-4',
        recordAffectedTitle: 'Chinedu Okafor',
        previousValue: 'Grade 4',
        newValue: 'Grade 5',
        severity: 'Warning',
      },
    ];

    const getLogsPageMock = vi
      .fn()
      .mockResolvedValueOnce({ data: page1, hasMore: true, nextCursor: 50, limit: 50 })
      .mockResolvedValueOnce({ data: page2, hasMore: false, nextCursor: null, limit: 50 });

    const repoAny = auditRepository as any;
    const originalGetLogsPage = repoAny.getLogsPage;
    repoAny.getLogsPage = getLogsPageMock;

    try {
      renderWithAuth(<AuditLogsView />, 'ADMIN', 'emp-admin');

      expect(await screen.findByText('Approve Leave')).toBeInTheDocument();
      const loadMoreBtn = await screen.findByTestId('audit-load-more-btn');
      fireEvent.click(loadMoreBtn);

      expect(await screen.findByText('Update Profile')).toBeInTheDocument();
      expect(getLogsPageMock).toHaveBeenNthCalledWith(2, {
        module: undefined,
        limit: 50,
        cursor: 50,
      });
      // Deduplicated: 'Approve Leave' should only appear once
      expect(screen.getAllByText('Approve Leave')).toHaveLength(1);
      expect(screen.queryByTestId('audit-load-more-btn')).not.toBeInTheDocument();
    } finally {
      if (originalGetLogsPage === undefined) {
        delete repoAny.getLogsPage;
      } else {
        repoAny.getLogsPage = originalGetLogsPage;
      }
    }
  });

  it('parses cursor metadata cleanly in LaravelAuditRepository.getLogsPage', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:8000');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: '200',
            timestamp: '2026-11-28 08:00',
            userId: '1',
            userName: 'Admin',
            userRole: 'ADMIN',
            module: 'Leave Management',
            action: 'Submit Request',
            recordAffectedId: '1',
            recordAffectedTitle: 'Leave #1',
            severity: 'Info',
          },
        ],
        meta: {
          limit: 25,
          has_more: true,
          next_cursor: 200,
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const repo = new LaravelAuditRepository();
      const page = await repo.getLogsPage({ module: 'Leave Management', limit: 25, cursor: 250 });

      expect(page.data).toHaveLength(1);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).toBe(200);
      expect(page.limit).toBe(25);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/audit-logs?module=Leave+Management&limit=25&cursor=250'),
        expect.any(Object)
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

