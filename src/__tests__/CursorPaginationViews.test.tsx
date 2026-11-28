import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../services/laravelClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/laravelClient')>();
  return { ...actual, isLaravelApiConfigured: () => false };
});

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthContext } from '../context/AuthContext';
import { LeaveManagementView } from '../components/views/LeaveManagementView';
import { AttendanceView } from '../components/views/AttendanceView';
import {
  leaveRepository,
  employeeRepository,
  attendanceRepository,
  timesheetRepository,
} from '../services';
import {
  LaravelLeaveRepository,
  LaravelAttendanceRepository,
  LaravelTimesheetRepository,
} from '../services/laravelAdapter';
import { getRolePermissions, isManagerUser } from '../utils/rbac';
import type { AttendanceRecord, LeaveRequest, Timesheet, User, UserRole } from '../types';

function renderWithAuth(ui: React.ReactElement, role: UserRole = 'HR_STAFF', employeeId = 'emp-1') {
  const user: User = {
    id: employeeId,
    employeeId,
    staffId: 'CGCC-001',
    name: 'Dr. Bukola Adeleke',
    email: 'bukola@citadel.ng',
    role,
    entityId: 'entity-cgcc',
    entityName: 'Citadel Global Community Church (CGCC)',
    departmentId: 'dept-pcc',
    departmentName: 'People & Culture',
    jobTitle: 'Chief People Officer',
    avatarUrl: '',
    permissions: [],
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

describe('Cursor-Based Pagination: LeaveManagementView & AttendanceView', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('paginates LeaveManagementView via getPage, deduplicates rows, and resets cursor on tab/search change', async () => {
    const req1: LeaveRequest = {
      id: '300',
      employeeId: 'emp-4',
      employeeStaffId: 'CGCC-004',
      employeeName: 'Bayu Wirawan',
      entityName: 'CGCC',
      departmentName: 'ICT',
      leaveType: 'Annual Leave',
      startDate: '2026-12-10',
      endDate: '2026-12-12',
      totalDays: 3,
      reason: 'Annual rest',
      status: 'Pending Review',
      appliedDate: '2026-11-28',
      approvalStage: 'HR',
    };
    const req2: LeaveRequest = {
      id: '299',
      employeeId: 'emp-5',
      employeeStaffId: 'CGCC-005',
      employeeName: 'Kemi Benson',
      entityName: 'CGCC',
      departmentName: 'ICT',
      leaveType: 'Sick Leave',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      totalDays: 2,
      reason: 'Clinic visit',
      status: 'Approved',
      appliedDate: '2026-11-25',
      approvalStage: 'COMPLETE',
    };

    const getPageSpy = vi
      .spyOn(leaveRepository, 'getPage')
      .mockResolvedValueOnce({
        data: [req1],
        hasMore: true,
        nextCursor: 300,
        limit: 25,
        counts: { all: 2, pending: 1, manager_stage: 0, hr_stage: 1, approved: 1, rejected: 0 },
      })
      .mockResolvedValueOnce({
        // Includes duplicate req1 + older req2
        data: [req1, req2],
        hasMore: false,
        nextCursor: null,
        limit: 25,
        counts: { all: 2, pending: 1, manager_stage: 0, hr_stage: 1, approved: 1, rejected: 0 },
      })
      .mockResolvedValueOnce({
        data: [req2],
        hasMore: false,
        nextCursor: null,
        limit: 25,
        counts: { all: 2, pending: 1, manager_stage: 0, hr_stage: 1, approved: 1, rejected: 0 },
      })
      .mockResolvedValueOnce({
        data: [req2],
        hasMore: false,
        nextCursor: null,
        limit: 25,
        counts: { all: 1, pending: 0, manager_stage: 0, hr_stage: 0, approved: 1, rejected: 0 },
      });

    vi.spyOn(leaveRepository, 'getBalances').mockResolvedValue([]);
    vi.spyOn(leaveRepository, 'getCategories').mockResolvedValue([]);
    vi.spyOn(employeeRepository, 'getAll').mockResolvedValue([]);

    renderWithAuth(<LeaveManagementView />, 'HR_STAFF', 'emp-1');

    expect((await screen.findAllByText('Bayu Wirawan')).length).toBeGreaterThan(0);
    expect(getPageSpy).toHaveBeenNthCalledWith(1, {
      limit: 25,
      cursor: null,
      status: 'all',
      search: undefined,
    });
    expect(screen.getByTestId('filter-tab-all')).toHaveTextContent('2');
    expect(screen.getByTestId('filter-tab-approved')).toHaveTextContent('1');

    // Click Load More Requests
    const loadMoreBtn = await screen.findByTestId('leave-load-more-btn');
    fireEvent.click(loadMoreBtn);

    expect((await screen.findAllByText('Kemi Benson')).length).toBeGreaterThan(0);
    expect(getPageSpy).toHaveBeenNthCalledWith(2, {
      limit: 25,
      cursor: 300,
      status: 'all',
      search: undefined,
    });
    // req1 deduplicated (only one list item card with list-item-300)
    expect(screen.getAllByTestId('list-item-300')).toHaveLength(1);
    expect(screen.queryByTestId('leave-load-more-btn')).not.toBeInTheDocument();

    // Switching tab resets cursor to null and passes status filter
    fireEvent.click(screen.getByTestId('filter-tab-approved'));
    await waitFor(() => {
      expect(getPageSpy).toHaveBeenNthCalledWith(3, {
        limit: 25,
        cursor: null,
        status: 'approved',
        search: undefined,
      });
    });

    // Search debounces and passes search param with cursor null
    const searchInput = screen.getByTestId('list-detail-search-input');
    fireEvent.change(searchInput, { target: { value: 'Kemi' } });
    await waitFor(
      () => {
        expect(getPageSpy).toHaveBeenLastCalledWith({
          limit: 25,
          cursor: null,
          status: 'approved',
          search: 'Kemi',
        });
      },
      { timeout: 1500 }
    );
  });

  it('surfaces LeaveManagementView list error and retries cleanly', async () => {
    const getPageSpy = vi
      .spyOn(leaveRepository, 'getPage')
      .mockRejectedValueOnce(new Error('Service temporarily unavailable'))
      .mockResolvedValueOnce({
        data: [],
        hasMore: false,
        nextCursor: null,
        limit: 25,
      });
    vi.spyOn(leaveRepository, 'getBalances').mockResolvedValue([]);
    vi.spyOn(leaveRepository, 'getCategories').mockResolvedValue([]);
    vi.spyOn(employeeRepository, 'getAll').mockResolvedValue([]);

    renderWithAuth(<LeaveManagementView />, 'HR_STAFF', 'emp-1');

    const errorBanner = await screen.findByTestId('leave-list-error');
    expect(errorBanner).toHaveTextContent('Service temporarily unavailable');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(getPageSpy).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('leave-list-error')).not.toBeInTheDocument();
    });
  });

  it('paginates AttendanceView daily logs and weekly timesheets via cursor endpoints and supports date/search filtering', async () => {
    const log1: AttendanceRecord = {
      id: '500',
      employeeId: 'emp-4',
      employeeStaffId: 'CGCC-004',
      employeeName: 'Bayu Wirawan',
      entityName: 'CGCC',
      departmentName: 'ICT',
      date: '2026-11-28',
      clockInTime: '08:45:00',
      clockOutTime: '16:10:00',
      status: 'Present',
      verificationSource: 'Biometric_ZKTeco',
      notes: 'Biometric sync (2 punches)',
    };
    const log2: AttendanceRecord = {
      id: '499',
      employeeId: 'emp-5',
      employeeStaffId: 'CGCC-005',
      employeeName: 'Kemi Benson',
      entityName: 'CGCC',
      departmentName: 'Facilities',
      date: '2026-11-27',
      clockInTime: '07:15:00',
      clockOutTime: '16:00:00',
      status: 'Late',
      verificationSource: 'Biometric_ZKTeco',
      notes: 'Biometric sync (2 punches)',
    };

    const ts1: Timesheet = {
      id: 201,
      employeeId: 4,
      employeeName: 'Bayu Wirawan',
      employeeStaffId: 'CGCC-004',
      periodStart: '2026-11-23',
      periodEnd: '2026-11-27',
      status: 'SUBMITTED',
      totalHours: 40,
      items: [{ date: '2026-11-23', activityName: 'API Pagination', durationHours: 8 }],
    };
    const ts2: Timesheet = {
      id: 200,
      employeeId: 5,
      employeeName: 'Kemi Benson',
      employeeStaffId: 'CGCC-005',
      periodStart: '2026-11-16',
      periodEnd: '2026-11-20',
      status: 'APPROVED',
      totalHours: 40,
      items: [{ date: '2026-11-16', activityName: 'Facility Audit', durationHours: 8 }],
    };

    vi.spyOn(employeeRepository, 'getAll').mockResolvedValue([]);

    const getLogsPageSpy = vi
      .spyOn(attendanceRepository, 'getRecentLogsPage')
      .mockResolvedValueOnce({
        data: [log1],
        hasMore: true,
        nextCursor: 500,
        limit: 25,
        availableDates: ['2026-11-28', '2026-11-27'],
      })
      .mockResolvedValueOnce({
        data: [log1, log2],
        hasMore: false,
        nextCursor: null,
        limit: 25,
        availableDates: ['2026-11-28', '2026-11-27'],
      })
      .mockResolvedValueOnce({
        data: [log2],
        hasMore: false,
        nextCursor: null,
        limit: 25,
        availableDates: ['2026-11-28', '2026-11-27'],
      });

    const getTsPageSpy = vi
      .spyOn(timesheetRepository, 'getTimesheetsPage')
      .mockResolvedValueOnce({
        data: [ts1],
        hasMore: true,
        nextCursor: 201,
        limit: 25,
      })
      .mockResolvedValueOnce({
        data: [ts1, ts2],
        hasMore: false,
        nextCursor: null,
        limit: 25,
      });

    renderWithAuth(<AttendanceView />, 'HR_STAFF', 'emp-1');

    expect(await screen.findByText('Bayu Wirawan')).toBeInTheDocument();
    expect(getLogsPageSpy).toHaveBeenNthCalledWith(1, {
      limit: 25,
      cursor: null,
      date: undefined,
      search: undefined,
    });

    // Load older attendance records
    const attLoadMore = await screen.findByTestId('attendance-load-more-btn');
    fireEvent.click(attLoadMore);

    expect(await screen.findByText('Kemi Benson')).toBeInTheDocument();
    expect(getLogsPageSpy).toHaveBeenNthCalledWith(2, {
      limit: 25,
      cursor: 500,
      date: undefined,
      search: undefined,
    });
    // Deduplicated log1 appears once
    expect(screen.getAllByText('Bayu Wirawan')).toHaveLength(1);
    expect(screen.queryByTestId('attendance-load-more-btn')).not.toBeInTheDocument();

    // Date filter change resets cursor
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-27' } });
    await waitFor(() => {
      expect(getLogsPageSpy).toHaveBeenNthCalledWith(3, {
        limit: 25,
        cursor: null,
        date: '2026-11-27',
        search: undefined,
      });
    });

    // Weekly timesheets pagination
    fireEvent.click(screen.getByRole('tab', { name: /weekly timesheets/i }));
    expect(await screen.findByText('API Pagination')).toBeInTheDocument();

    const tsLoadMore = await screen.findByTestId('timesheets-load-more-btn');
    fireEvent.click(tsLoadMore);

    expect(await screen.findByText('Facility Audit')).toBeInTheDocument();
    expect(getTsPageSpy).toHaveBeenNthCalledWith(2, {
      limit: 25,
      cursor: 201,
    });
    expect(screen.getAllByText('API Pagination')).toHaveLength(1);
    expect(screen.queryByTestId('timesheets-load-more-btn')).not.toBeInTheDocument();
  });

  it('sends cursor query params and parses metadata in Laravel cursor repositories', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:8000');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: '12', employeeName: 'Bayu', leaveType: 'Annual Leave', startDate: '2026-12-01', endDate: '2026-12-02', totalDays: 2, reason: 'Rest', status: 'Submitted', appliedDate: '2026-11-28', employeeId: '4' }],
          meta: { limit: 25, has_more: true, next_cursor: 12, counts: { all: 4, pending: 2, manager_stage: 1, hr_stage: 1, approved: 2, rejected: 0 } },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: '88', employeeId: '4', employeeStaffId: 'CGCC-004', employeeName: 'Bayu', entityName: 'CGCC', departmentName: 'ICT', date: '2026-11-28', status: 'Present', verificationSource: 'Biometric_ZKTeco' }],
          meta: { limit: 25, has_more: true, next_cursor: 88, available_dates: ['2026-11-28', '2026-11-27'] },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: { punches: [], punchCount: 142, lastFileName: 'nov.csv', lastImportedAt: '2026-11-28T09:00:00Z' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 10, employeeId: 4, periodStart: '2026-11-23', periodEnd: '2026-11-27', status: 'SUBMITTED', totalHours: 40, items: [] }],
          meta: { limit: 25, has_more: false, next_cursor: null },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const leavePage = await new LaravelLeaveRepository().getPage({
        limit: 25,
        cursor: 20,
        status: 'hr_stage',
        search: 'Bayu',
      });
      expect(leavePage.hasMore).toBe(true);
      expect(leavePage.nextCursor).toBe(12);
      expect(leavePage.counts?.hr_stage).toBe(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('/api/v1/leave-requests?limit=25&cursor=20&status=hr_stage&search=Bayu'),
        expect.any(Object)
      );

      const attRepo = new LaravelAttendanceRepository();
      const attPage = await attRepo.getRecentLogsPage({
        limit: 25,
        cursor: 90,
        date: '2026-11-28',
        search: 'ICT',
      });
      expect(attPage.hasMore).toBe(true);
      expect(attPage.nextCursor).toBe(88);
      expect(attPage.availableDates).toEqual(['2026-11-28', '2026-11-27']);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('/api/v1/attendance?limit=25&cursor=90&date=2026-11-28&search=ICT'),
        expect.any(Object)
      );

      const stats = await attRepo.getBiometricImportStats();
      expect(stats).toEqual({
        punchCount: 142,
        lastFileName: 'nov.csv',
        lastImportedAt: '2026-11-28T09:00:00Z',
      });
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining('/api/v1/attendance/biometric-punches?limit=1'),
        expect.any(Object)
      );

      const tsPage = await new LaravelTimesheetRepository().getTimesheetsPage({
        limit: 25,
        cursor: 15,
      });
      expect(tsPage.hasMore).toBe(false);
      expect(tsPage.nextCursor).toBeNull();
      expect(tsPage.data).toHaveLength(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        expect.stringContaining('/api/v1/timesheets?limit=25&cursor=15'),
        expect.any(Object)
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});
