import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthContext } from '../context/AuthContext';
import { DashboardView } from '../components/views/DashboardView';
import { AccessControlView } from '../components/views/AccessControlView';
import { OnboardingView } from '../components/views/OnboardingView';
import Sidebar from '../components/layout/Sidebar';
import {
  canAccessModule,
  canPerformAction,
  checkRouteAccess,
  getRolePermissionsForUser,
} from '../utils/rbac';
import { User } from '../types';

const adminUser: User = {
  id: 'emp-admin',
  staffId: 'CGCC-000A',
  name: 'Engr. Tunde Afolabi',
  email: 'sysadmin@citadel.ng',
  role: 'ADMIN',
  entityId: 'entity-cgcc',
  entityName: 'Citadel Global Community Church (CGCC)',
  departmentId: 'dept-cgcc-ict',
  departmentName: 'ICT',
  jobTitle: 'Enterprise Systems Administrator',
  avatarUrl: '',
  permissions: ['*'],
};

const hrUser: User = {
  id: 'emp-1',
  staffId: 'CGCC-001',
  name: 'Dr. Bukola Adeleke',
  email: 'dr.adeleke@citadel.ng',
  role: 'HR_STAFF',
  entityId: 'entity-cgcc',
  entityName: 'Citadel Global Community Church (CGCC)',
  departmentId: 'dept-cgcc-pccm',
  departmentName: 'People, Culture & Change',
  jobTitle: 'Chief People Officer',
  avatarUrl: '',
  permissions: [],
};

const managerUser: User = {
  id: 'emp-2',
  staffId: 'CGCC-002',
  name: 'Engr. Femi Olatunji',
  email: 'femi.olatunji@citadel.ng',
  role: 'MANAGER',
  entityId: 'entity-cgcc',
  entityName: 'Citadel Global Community Church (CGCC)',
  departmentId: 'dept-cgcc-ict',
  departmentName: 'ICT',
  jobTitle: 'Head of Technology',
  avatarUrl: '',
  isSupervisor: true,
  permissions: [],
};

const employeeUser: User = {
  id: 'emp-4',
  staffId: 'CGCC-004',
  name: 'Bayu Wirawan',
  email: 'bayu@citadel.ng',
  role: 'EMPLOYEE',
  entityId: 'entity-cgcc',
  entityName: 'Citadel Global Community Church (CGCC)',
  departmentId: 'dept-cgcc-ict',
  departmentName: 'ICT',
  jobTitle: 'Senior Android Engineer',
  avatarUrl: '',
  permissions: [],
};

function renderWithAuth(user: User, ui: React.ReactElement) {
  const permissions = getRolePermissionsForUser(user);
  return render(
    <AuthContext.Provider
      value={{
        currentUser: user,
        currentRole: user.role,
        currentPersona: {
          user,
          badgeLabel: user.role,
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
        canApproveLeave: permissions.canApproveLeave,
        canManageSettings: permissions.canManageSettings,
        isReadOnly: permissions.isReadOnly,
        isManager: user.role === 'MANAGER',
        refreshUser: vi.fn(),
        updateProfile: vi.fn(),
      }}
    >
      {ui}
    </AuthContext.Provider>
  );
}

describe('Access Control, Role Elevation & Remaining UI Completeness', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  describe('1. RBAC Access Control & Custom Permission Overrides', () => {
    it('restricts access-control module strictly to ADMIN by default and blocks HR, Manager, and Employee', () => {
      expect(canAccessModule(adminUser, 'access-control')).toBe(true);
      expect(checkRouteAccess(adminUser, 'access-control').status).toBe(200);

      expect(canAccessModule(hrUser, 'access-control')).toBe(false);
      expect(checkRouteAccess(hrUser, 'access-control').status).toBe(403);
      expect(canAccessModule(managerUser, 'access-control')).toBe(false);
      expect(canAccessModule(employeeUser, 'access-control')).toBe(false);
    });

    it('enforces granular custom permission grants and revocations on top of base roles', () => {
      const elevatedManager: User = {
        ...managerUser,
        customPermissions: {
          grant: ['view_audit_logs', 'manage_onboarding'],
          revoke: ['approve_leave'],
        },
      };

      expect(canAccessModule(elevatedManager, 'audit-logs')).toBe(true);
      expect(canAccessModule(elevatedManager, 'onboarding')).toBe(true);
      expect(canPerformAction(elevatedManager, 'view_audit_logs').allowed).toBe(true);
      expect(canPerformAction(elevatedManager, 'approve_leave').allowed).toBe(false);

      const perms = getRolePermissionsForUser(elevatedManager);
      expect(perms.canViewAuditLogs).toBe(true);
      expect(perms.canManageOnboarding).toBe(true);
      expect(perms.canApproveLeave).toBe(false);
    });

    it('renders Access Control in Sidebar for ADMIN and hides it for HR_STAFF', () => {
      const { unmount } = renderWithAuth(
        adminUser,
        <Sidebar
          currentModule="dashboard"
          onSelectModule={vi.fn()}
          isOpenMobile={false}
          onCloseMobile={vi.fn()}
        />
      );
      expect(screen.getByTestId('nav-item-access-control')).toBeInTheDocument();
      unmount();

      renderWithAuth(
        hrUser,
        <Sidebar
          currentModule="dashboard"
          onSelectModule={vi.fn()}
          isOpenMobile={false}
          onCloseMobile={vi.fn()}
        />
      );
      expect(screen.queryByTestId('nav-item-access-control')).not.toBeInTheDocument();
    });
  });

  describe('2. Creative Admin Dashboard Role & Permission Observatory', () => {
    it('renders Observatory for ADMIN, allows adding a new HR user and editing an existing employee directly from Dashboard', async () => {
      const onNavigate = vi.fn();
      renderWithAuth(
        adminUser,
        <DashboardView
          onNavigate={onNavigate}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('admin-access-observatory')).toBeInTheDocument();
      });

      // Open Add User modal right from the Admin Dashboard Observatory
      fireEvent.click(screen.getByTestId('dashboard-add-user-access-btn'));
      expect(screen.getByTestId('user-access-editor-modal')).toBeInTheDocument();

      // Choose HR Staff rung on elevation ladder
      fireEvent.click(screen.getByTestId('role-ladder-rung-HR_STAFF'));
      fireEvent.change(screen.getByTestId('access-user-name-input'), {
        target: { value: 'Mrs. Bimpe Ogunleye' },
      });
      fireEvent.change(screen.getByTestId('access-user-email-input'), {
        target: { value: 'bimpe.hr@citadel.ng' },
      });
      fireEvent.change(screen.getByTestId('access-user-password-input'), {
        target: { value: 'CitadelHR2026!' },
      });

      fireEvent.click(screen.getByTestId('save-user-access-btn'));

      await waitFor(
        () => {
          expect(screen.queryByTestId('user-access-editor-modal')).not.toBeInTheDocument();
        },
        { timeout: 4000 }
      );

      // Newly created HR user appears immediately in the Observatory roster
      await waitFor(
        () => {
          expect(screen.getByTestId('observatory-user-row-bimpe.hr@citadel.ng')).toBeInTheDocument();
        },
        { timeout: 4000 }
      );

      // Click Edit Access on that user and elevate them to Full Admin
      fireEvent.click(screen.getByTestId('observatory-edit-btn-bimpe.hr@citadel.ng'));
      expect(screen.getByTestId('user-access-editor-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('role-ladder-rung-ADMIN'));
      fireEvent.click(screen.getByTestId('save-user-access-btn'));

      await waitFor(
        () => {
          expect(screen.queryByTestId('user-access-editor-modal')).not.toBeInTheDocument();
        },
        { timeout: 4000 }
      );
      expect(screen.getByTestId('observatory-user-row-bimpe.hr@citadel.ng')).toHaveTextContent(/Full Admin/i);

      // Jump to Full Studio button navigates to access-control
      fireEvent.click(screen.getByTestId('dashboard-open-access-studio-btn'));
      expect(onNavigate).toHaveBeenCalledWith('access-control');
    });

    it('hides Admin Access Observatory for HR_STAFF users on Dashboard', async () => {
      renderWithAuth(
        hrUser,
        <DashboardView
          onNavigate={vi.fn()}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Total Employees')).toBeInTheDocument();
      });
      expect(screen.queryByTestId('admin-access-observatory')).not.toBeInTheDocument();
    });
  });

  describe('3. Full Access Control Studio (<AccessControlView />)', () => {
    it('supports creating users, tuning granular permissions, approving pending signups, and issuing invitations', async () => {
      renderWithAuth(adminUser, <AccessControlView />);

      await waitFor(() => {
        expect(screen.getByTestId('access-user-row-bayu@citadel.ng')).toBeInTheDocument();
      });

      // Edit existing normal employee (Bayu) -> elevate to Manager & grant view_audit_logs
      fireEvent.click(screen.getByTestId('edit-access-btn-bayu@citadel.ng'));
      expect(screen.getByTestId('user-access-editor-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('role-ladder-rung-MANAGER'));
      fireEvent.click(screen.getByTestId('manager-subrole-DEPARTMENT_HEAD'));

      // Switch to Granular Permissions tab and grant View Audit Trail
      fireEvent.click(screen.getByTestId('editor-tab-permissions'));
      fireEvent.click(screen.getByTestId('perm-toggle-view_audit_logs'));
      fireEvent.click(screen.getByTestId('save-user-access-btn'));

      await waitFor(() => {
        expect(screen.queryByTestId('user-access-editor-modal')).not.toBeInTheDocument();
      });
      const bayuRow = screen.getByTestId('access-user-row-bayu@citadel.ng');
      expect(bayuRow).toHaveTextContent(/Department Head/i);
      expect(bayuRow).toHaveTextContent(/\+1/);

      // Switch to Role Blueprints tab
      fireEvent.click(screen.getByTestId('access-tab-blueprints'));
      expect(screen.getByText('Cross-Tier Permission Matrix')).toBeInTheDocument();

      // Switch to Pending Approvals & Invitations tab
      fireEvent.click(screen.getByTestId('access-tab-approvals'));
      await waitFor(() => {
        expect(
          screen.getByTestId('pending-registration-k.adeyinka@external-partner.org')
        ).toBeInTheDocument();
      });

      // Approve pending registration
      fireEvent.click(screen.getByTestId('approve-pending-k.adeyinka@external-partner.org'));
      await waitFor(() => {
        expect(
          screen.queryByTestId('pending-registration-k.adeyinka@external-partner.org')
        ).not.toBeInTheDocument();
      });

      // Generate single-use invitation link
      fireEvent.change(screen.getByTestId('invite-email-input'), {
        target: { value: 'new.manager@citadel.ng' },
      });
      fireEvent.change(screen.getByTestId('invite-role-select'), {
        target: { value: 'MANAGER' },
      });
      fireEvent.click(screen.getByTestId('create-invitation-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('latest-invitation-banner')).toBeInTheDocument();
      });
      expect(screen.getByTestId('latest-invitation-banner')).toHaveTextContent(
        /new\.manager@citadel\.ng/i
      );
    });
  });

  describe('4. Remaining Undone UI Fix: OnboardingView Probation Decision Modal', () => {
    it('opens Day-90 Probation Decision modal for HR/Admin and confirms employment', async () => {
      renderWithAuth(adminUser, <OnboardingView />);

      // Open the first onboarding journey detail view from roster
      const journeyRow = await screen.findByText('Samuel');
      fireEvent.click(journeyRow);

      const probationBtn = await screen.findByTestId('open-probation-decision-btn');
      fireEvent.click(probationBtn);

      expect(screen.getByTestId('probation-decision-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('probation-option-CONFIRM'));
      fireEvent.change(screen.getByTestId('probation-notes-input'), {
        target: { value: 'Passed 90-day evaluation across all ICT milestones.' },
      });
      fireEvent.click(screen.getByTestId('submit-probation-decision-btn'));

      await waitFor(() => {
        expect(screen.queryByTestId('probation-decision-modal')).not.toBeInTheDocument();
      });
      expect(screen.getByTestId('journey-probation-status-pill')).toHaveTextContent(/confirmed/i);
    });
  });
});
