/**
 * User Roles & Authentication Types
 * Citadel People Hub
 */

export type UserRole =
  | 'ADMIN'              // System Administrator (full access to all modules and system settings)
  | 'HR_STAFF'           // HR Staff / Manager (cross-department HR access, no system settings)
  | 'MANAGER'            // Line Manager / Direct Supervisor (team-scoped approvals & team calendar)
  | 'EMPLOYEE'           // Self-service employee (own profile, balance, history; plus manager actions if direct reports exist)
  | 'VIEWER'             // Read-only auditor / viewer (view access, zero mutations)
  | 'PCCM_SUPER_ADMIN'   // Legacy: People, Culture & Change Manager (Super Admin - primary HR admin)
  | 'BUSINESS_HEAD'      // Legacy: Entity-scoped manager
  | 'DEPARTMENT_HEAD'    // Legacy: Department/Team-scoped manager
  | 'SYSTEM_ADMIN';      // Legacy: Technical administration (maps to Admin)

export type AssignableUserRole =
  | 'VIEWER'
  | 'EMPLOYEE'
  | 'MANAGER'
  | 'DEPARTMENT_HEAD'
  | 'BUSINESS_HEAD'
  | 'HR_STAFF'
  | 'ADMIN';

export interface CustomPermissionOverrides {
  grant: string[];
  revoke: string[];
}

export interface User {
  id: string;
  userId?: string;
  employeeId?: string;
  staffId: string;
  name: string;
  email: string;
  phone?: string;
  location?: string;
  bio?: string;
  role: UserRole;
  effectiveRole?: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'VIEWER';
  isSupervisor?: boolean;
  directReportsCount?: number;
  managerId?: string;
  managerName?: string;
  entityId: string;
  entityName: string;
  departmentId: string;
  departmentName: string;
  jobTitle: string;
  avatarUrl?: string;
  isActive?: boolean;
  registrationStatus?: 'active' | 'pending_approval' | 'rejected';
  permissions: string[];
  customPermissions?: CustomPermissionOverrides;
}

export interface RolePermissions {
  canManageEmployees: boolean;
  canViewAllEmployees: boolean;
  canViewSensitiveData: boolean;
  canManageEntitiesAndDepts: boolean;
  canApproveLeave: boolean;
  canManageLeavePolicies: boolean;
  canViewAuditLogs: boolean;
  canManageOnboarding: boolean;
  canManagePerformance: boolean;
  canManageDocuments: boolean;
  canConfigureIntegrations: boolean;
  canExportReports: boolean;
  canManageSettings: boolean;
  canManagePayroll?: boolean;
  canViewPayroll?: boolean;
  canManageAccessControl?: boolean;
  isReadOnly: boolean;
}

export interface PermissionCatalogItem {
  key: string;
  label: string;
  description: string;
  category:
    | 'Workforce & Directory'
    | 'Leave & Attendance'
    | 'Projects & Collaboration'
    | 'Payroll & Finance'
    | 'Talent & Performance'
    | 'System & Governance';
  riskLevel: 'standard' | 'elevated' | 'critical';
}

export interface RoleBlueprint {
  role: AssignableUserRole;
  canonicalRole: 'VIEWER' | 'EMPLOYEE' | 'MANAGER' | 'HR_STAFF' | 'ADMIN';
  tierLevel: number;
  title: string;
  shortLabel: string;
  summary: string;
  scope: string;
  defaultPermissions: string[];
}

export interface ManagedUserAccount {
  id: string;
  userId: string;
  employeeId?: string | null;
  staffId: string;
  name: string;
  email: string;
  role: UserRole;
  canonicalRole: 'VIEWER' | 'EMPLOYEE' | 'MANAGER' | 'HR_STAFF' | 'ADMIN';
  entityId: string;
  entityName: string;
  departmentId: string;
  departmentName: string;
  jobTitle: string;
  avatarUrl?: string;
  isActive: boolean;
  registrationStatus: 'active' | 'pending_approval' | 'rejected';
  permissions: string[];
  customPermissions: CustomPermissionOverrides;
  activeSessionsCount?: number;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface AccessControlSummary {
  totalUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  pendingApprovals: number;
  customOverridesCount: number;
  tierCounts: {
    VIEWER: number;
    EMPLOYEE: number;
    MANAGER: number;
    HR_STAFF: number;
    ADMIN: number;
  };
}

export interface AccessControlMetadata {
  roles: RoleBlueprint[];
  permissions: PermissionCatalogItem[];
  summary: AccessControlSummary;
}

export interface CreateManagedUserPayload {
  name: string;
  email: string;
  password: string;
  role: AssignableUserRole;
  entityId?: string | null;
  departmentId?: string | null;
  jobTitle?: string | null;
  staffId?: string | null;
  isActive?: boolean;
  provisionEmployee?: boolean;
  sendWelcomeEmail?: boolean;
  customPermissions?: CustomPermissionOverrides;
}

export interface UpdateManagedUserPayload {
  name?: string;
  email?: string;
  role?: AssignableUserRole;
  entityId?: string | null;
  departmentId?: string | null;
  jobTitle?: string | null;
  isActive?: boolean;
  password?: string;
  customPermissions?: CustomPermissionOverrides;
}

export interface PendingRegistrationRecord {
  id: string;
  name: string;
  email: string;
  registrationStatus: 'pending_approval' | 'active' | 'rejected';
  requestedAt?: string | null;
}

export interface WorkspaceInvitationRecord {
  id: string;
  email: string;
  entityId?: string | null;
  departmentId?: string | null;
  role: AssignableUserRole | string;
  jobTitle?: string | null;
  status?: 'pending' | 'accepted' | 'expired';
  inviteToken?: string;
  inviteUrl?: string;
  expiresAt?: string | null;
  acceptedAt?: string | null;
  createdAt?: string | null;
}
