/**
 * Centralized Role-Based Access Control (RBAC) Module
 * Citadel People Hub
 */

import {
  User,
  UserRole,
  RolePermissions,
  AssignableUserRole,
  CustomPermissionOverrides,
  PermissionCatalogItem,
  RoleBlueprint,
} from '../types';
import { NavModule } from '../components/layout/Sidebar';

export type CanonicalRole = 'ADMIN' | 'HR_STAFF' | 'MANAGER' | 'EMPLOYEE' | 'VIEWER';

export type PermissionAction =
  | 'manage_employees'
  | 'view_all_employees'
  | 'view_sensitive_data'
  | 'manage_settings'
  | 'manage_integrations'
  | 'view_audit_logs'
  | 'manage_access_control'
  | 'approve_leave'
  | 'apply_leave'
  | 'manage_recruitment'
  | 'manage_onboarding'
  | 'manage_offboarding'
  | 'manage_performance'
  | 'manage_documents'
  | 'export_reports'
  | 'create_task'
  | 'edit_task'
  | 'delete_task'
  | 'clock_in_out'
  | 'manage_payroll'
  | 'view_payroll';

export const ASSIGNABLE_ROLES: AssignableUserRole[] = [
  'VIEWER',
  'EMPLOYEE',
  'MANAGER',
  'DEPARTMENT_HEAD',
  'BUSINESS_HEAD',
  'HR_STAFF',
  'ADMIN',
];

export const PERMISSION_CATALOG: PermissionCatalogItem[] = [
  { key: 'view_all_employees', label: 'View All Employees', description: 'Browse organization-wide staff profiles across entities and departments.', category: 'Workforce & Directory', riskLevel: 'standard' },
  { key: 'manage_employees', label: 'Manage Employees', description: 'Create, edit, and maintain employee master records and hierarchy.', category: 'Workforce & Directory', riskLevel: 'elevated' },
  { key: 'view_sensitive_data', label: 'View Sensitive PII', description: 'Inspect confidential compensation, bank details, BVN, and pension fields.', category: 'Workforce & Directory', riskLevel: 'critical' },
  { key: 'manage_documents', label: 'Manage Documents', description: 'Upload, replace, and archive HR policies and personnel files.', category: 'Workforce & Directory', riskLevel: 'elevated' },
  { key: 'apply_leave', label: 'Apply for Leave', description: 'Submit personal leave applications and view personal leave balances.', category: 'Leave & Attendance', riskLevel: 'standard' },
  { key: 'approve_leave', label: 'Approve Leave Requests', description: 'Review, approve, or reject leave requests within reporting scope.', category: 'Leave & Attendance', riskLevel: 'elevated' },
  { key: 'clock_in_out', label: 'Clock In / Out', description: 'Record attendance punches and submit weekly timesheets.', category: 'Leave & Attendance', riskLevel: 'standard' },
  { key: 'create_task', label: 'Create Project Tasks', description: 'Create and assign operational tasks in Projects (Trellis).', category: 'Projects & Collaboration', riskLevel: 'standard' },
  { key: 'edit_task', label: 'Edit Project Tasks', description: 'Update task statuses, checklists, and schedules.', category: 'Projects & Collaboration', riskLevel: 'standard' },
  { key: 'delete_task', label: 'Delete Project Tasks', description: 'Remove project tasks from workspace boards.', category: 'Projects & Collaboration', riskLevel: 'elevated' },
  { key: 'view_payroll', label: 'View Payroll & Payslips', description: 'Access personal payslips and permitted payroll summaries.', category: 'Payroll & Finance', riskLevel: 'standard' },
  { key: 'manage_payroll', label: 'Manage Payroll Runs', description: 'Generate pay runs, salary templates, loans, and statutory tax schedules.', category: 'Payroll & Finance', riskLevel: 'critical' },
  { key: 'manage_recruitment', label: 'Manage Recruitment', description: 'Oversee requisitions, job vacancies, candidates, and interview panels.', category: 'Talent & Performance', riskLevel: 'elevated' },
  { key: 'manage_onboarding', label: 'Manage Onboarding', description: 'Run new-hire induction journeys and Day-90 probation decisions.', category: 'Talent & Performance', riskLevel: 'elevated' },
  { key: 'manage_offboarding', label: 'Manage Offboarding', description: 'Endorse exits, verify notice periods, and clear separations.', category: 'Talent & Performance', riskLevel: 'elevated' },
  { key: 'manage_performance', label: 'Manage Performance', description: 'Configure KPIs and evaluate appraisal cycles.', category: 'Talent & Performance', riskLevel: 'elevated' },
  { key: 'export_reports', label: 'Export Reports', description: 'Generate and export workforce, leave, and attendance reports.', category: 'Talent & Performance', riskLevel: 'standard' },
  { key: 'manage_settings', label: 'Organization Settings', description: 'Configure Citadel entities, departments, and HRM policy defaults.', category: 'System & Governance', riskLevel: 'critical' },
  { key: 'manage_integrations', label: 'Manage Integrations', description: 'Configure webhooks, SMTP connectors, and identity links.', category: 'System & Governance', riskLevel: 'critical' },
  { key: 'view_audit_logs', label: 'View Audit Trail', description: 'Inspect immutable security, payroll, and governance audit logs.', category: 'System & Governance', riskLevel: 'critical' },
  { key: 'manage_access_control', label: 'Manage Users & Access', description: 'Add workspace users, assign role tiers, and tune user permissions.', category: 'System & Governance', riskLevel: 'critical' },
];

export const ALL_PERMISSION_KEYS: string[] = PERMISSION_CATALOG.map((p) => p.key);

export function getDefaultPermissionsForRole(role?: string | null): string[] {
  switch (normalizeRole(role)) {
    case 'ADMIN':
      return [...ALL_PERMISSION_KEYS];
    case 'HR_STAFF':
      return [
        'view_all_employees',
        'manage_employees',
        'view_sensitive_data',
        'manage_documents',
        'apply_leave',
        'approve_leave',
        'clock_in_out',
        'create_task',
        'edit_task',
        'delete_task',
        'view_payroll',
        'manage_payroll',
        'manage_recruitment',
        'manage_onboarding',
        'manage_offboarding',
        'manage_performance',
        'export_reports',
      ];
    case 'MANAGER':
      return [
        'apply_leave',
        'approve_leave',
        'clock_in_out',
        'create_task',
        'edit_task',
        'view_payroll',
        'manage_recruitment',
        'manage_offboarding',
        'manage_performance',
        'export_reports',
      ];
    case 'EMPLOYEE':
      return ['apply_leave', 'clock_in_out', 'create_task', 'edit_task', 'view_payroll'];
    case 'VIEWER':
      return ['view_all_employees', 'view_payroll', 'export_reports'];
    default:
      return [];
  }
}

export const ROLE_BLUEPRINTS: RoleBlueprint[] = [
  {
    role: 'VIEWER',
    canonicalRole: 'VIEWER',
    tierLevel: 0,
    title: 'Read-Only Auditor',
    shortLabel: 'Viewer',
    summary: 'Compliance inspection across directory, reports, and documents with zero write access.',
    scope: 'Read-Only Across Workspace',
    defaultPermissions: getDefaultPermissionsForRole('VIEWER'),
  },
  {
    role: 'EMPLOYEE',
    canonicalRole: 'EMPLOYEE',
    tierLevel: 1,
    title: 'Normal Employee',
    shortLabel: 'Employee',
    summary: 'Self-service access for personal leave, attendance check-in, payslips, claims, and projects.',
    scope: 'Self-Service & Own Department',
    defaultPermissions: getDefaultPermissionsForRole('EMPLOYEE'),
  },
  {
    role: 'MANAGER',
    canonicalRole: 'MANAGER',
    tierLevel: 2,
    title: 'Line Manager',
    shortLabel: 'Manager',
    summary: 'Direct report oversight, Stage 1 leave approvals, team performance appraisals, and recruitment.',
    scope: 'Direct Reports & Team Subtree',
    defaultPermissions: getDefaultPermissionsForRole('MANAGER'),
  },
  {
    role: 'DEPARTMENT_HEAD',
    canonicalRole: 'MANAGER',
    tierLevel: 2,
    title: 'Department Head (HOD)',
    shortLabel: 'Dept Head',
    summary: 'Full departmental roster oversight, Stage 1 leave approvals, and department operational reports.',
    scope: 'Assigned Department Scope',
    defaultPermissions: getDefaultPermissionsForRole('DEPARTMENT_HEAD'),
  },
  {
    role: 'BUSINESS_HEAD',
    canonicalRole: 'MANAGER',
    tierLevel: 2,
    title: 'Entity Business Head',
    shortLabel: 'Business Head',
    summary: 'Executive leadership across an entire Citadel entity (CGCC, CSOG, or Holdings).',
    scope: 'Assigned Entity Scope',
    defaultPermissions: getDefaultPermissionsForRole('BUSINESS_HEAD'),
  },
  {
    role: 'HR_STAFF',
    canonicalRole: 'HR_STAFF',
    tierLevel: 3,
    title: 'HR / PCCM Staff',
    shortLabel: 'HR Staff',
    summary: 'Cross-entity employee records, Stage 2 HR leave approval, payroll operations, onboarding, and talent.',
    scope: 'Organization-Wide HR Operations',
    defaultPermissions: getDefaultPermissionsForRole('HR_STAFF'),
  },
  {
    role: 'ADMIN',
    canonicalRole: 'ADMIN',
    tierLevel: 4,
    title: 'System Admin (Full Access)',
    shortLabel: 'Full Admin',
    summary: 'Unrestricted control across every HR module, organization architecture, integrations, audit trail, and user RBAC.',
    scope: 'Full Platform Sovereignty',
    defaultPermissions: getDefaultPermissionsForRole('ADMIN'),
  },
];

export function normalizeCustomPermissions(
  raw?: CustomPermissionOverrides | null,
  role?: string | null
): CustomPermissionOverrides {
  const validSet = new Set(ALL_PERMISSION_KEYS);
  const grantRaw = Array.isArray(raw?.grant) ? raw!.grant : [];
  const revokeRaw = Array.isArray(raw?.revoke) ? raw!.revoke : [];

  let grant = Array.from(new Set(grantRaw.map((v) => String(v).trim()).filter((k) => validSet.has(k))));
  let revoke = Array.from(
    new Set(revokeRaw.map((v) => String(v).trim()).filter((k) => validSet.has(k) && !grant.includes(k)))
  );

  if (role) {
    const defaults = new Set(getDefaultPermissionsForRole(role));
    grant = grant.filter((k) => !defaults.has(k));
    revoke = revoke.filter((k) => defaults.has(k));
    if (normalizeRole(role) === 'ADMIN') {
      revoke = revoke.filter((k) => k !== 'manage_access_control');
    }
  }

  return { grant, revoke };
}

export function getEffectivePermissionsForRoleAndOverrides(
  role?: string | null,
  customPermissions?: CustomPermissionOverrides | null
): string[] {
  const defaults = getDefaultPermissionsForRole(role);
  const overrides = normalizeCustomPermissions(customPermissions, role);
  const revokeSet = new Set(overrides.revoke);
  return Array.from(new Set([...defaults, ...overrides.grant])).filter((k) => !revokeSet.has(k));
}

export function getEffectivePermissionsForUser(user?: User | null): string[] {
  if (!user) return [];
  return getEffectivePermissionsForRoleAndOverrides(user.role, user.customPermissions);
}

export function normalizeRole(role?: string | null): CanonicalRole | null {
  if (!role || typeof role !== 'string') return null;
  const upper = role.trim().toUpperCase();

  switch (upper) {
    case 'ADMIN':
    case 'SYSTEM_ADMIN':
    case 'SYSADMIN':
    case 'SUPER_ADMIN':
      return 'ADMIN';

    case 'HR_STAFF':
    case 'HR':
    case 'HR_MANAGER':
    case 'PCCM_SUPER_ADMIN':
      return 'HR_STAFF';

    case 'MANAGER':
    case 'BUSINESS_HEAD':
    case 'DEPARTMENT_HEAD':
      return 'MANAGER';

    case 'EMPLOYEE':
    case 'STAFF':
    case 'USER':
      return 'EMPLOYEE';

    case 'VIEWER':
    case 'AUDITOR':
    case 'READONLY':
    case 'GUEST':
      return 'VIEWER';

    default:
      return null;
  }
}

export function isHrOrAdminUser(user?: User | null): boolean {
  const canonical = normalizeRole(user?.role);
  return canonical === 'ADMIN' || canonical === 'HR_STAFF';
}

export function isBusinessHeadUser(user?: User | null): boolean {
  if (!user || isHrOrAdminUser(user)) return false;
  return (user.role || '').trim().toUpperCase() === 'BUSINESS_HEAD';
}

export function isDepartmentHeadUser(user?: User | null): boolean {
  if (!user || isHrOrAdminUser(user)) return false;
  return (user.role || '').trim().toUpperCase() === 'DEPARTMENT_HEAD';
}

export function isManagerUser(user?: User | null): boolean {
  if (!user || isHrOrAdminUser(user)) return false;
  if (normalizeRole(user.role) === 'MANAGER') return true;
  if (user.effectiveRole === 'MANAGER') return true;
  return Boolean(user.isSupervisor) || (user.directReportsCount ?? 0) > 0;
}

export const ROLE_MODULE_PERMISSIONS: Record<CanonicalRole, NavModule[]> = {
  ADMIN: [
    'dashboard',
    'employees',
    'directory',
    'leave',
    'attendance',
    'projects',
    'payroll',
    'claims',
    'calendar',
    'team-notes',
    'recruitment',
    'onboarding',
    'offboarding',
    'performance',
    'documents',
    'reports',
    'notifications',
    'integrations',
    'ai-assistant',
    'governance',
    'access-control',
    'settings',
    'audit-logs',
  ],

  HR_STAFF: [
    'dashboard',
    'employees',
    'directory',
    'leave',
    'attendance',
    'projects',
    'payroll',
    'claims',
    'calendar',
    'team-notes',
    'recruitment',
    'onboarding',
    'offboarding',
    'performance',
    'documents',
    'reports',
    'notifications',
    'ai-assistant',
    'governance',
  ],

  // Business Heads & Department Heads/Managers see scoped staff, recruitment, onboarding, payroll self-service, team approvals, reports, performance, offboarding, & calendar
  MANAGER: [
    'dashboard',
    'employees',
    'directory',
    'leave',
    'attendance',
    'projects',
    'payroll',
    'claims',
    'calendar',
    'team-notes',
    'recruitment',
    'onboarding',
    'offboarding',
    'performance',
    'documents',
    'reports',
    'notifications',
    'ai-assistant',
    'governance',
  ],

  EMPLOYEE: [
    'dashboard',
    'attendance',
    'leave',
    'projects',
    'payroll',
    'claims',
    'performance',
    'calendar',
    'team-notes',
    'directory',
    'documents',
    'notifications',
    'ai-assistant',
    'governance',
  ],

  VIEWER: [
    'dashboard',
    'directory',
    'calendar',
    'team-notes',
    'documents',
    'reports',
    'payroll',
    'notifications',
    'ai-assistant',
    'governance',
  ],
};

const PERMISSION_UNLOCKS_MODULES: Partial<Record<PermissionAction, NavModule[]>> = {
  manage_access_control: ['access-control'],
  manage_settings: ['settings'],
  manage_integrations: ['integrations'],
  view_audit_logs: ['audit-logs'],
  manage_employees: ['employees'],
  view_all_employees: ['employees'],
  manage_recruitment: ['recruitment'],
  manage_onboarding: ['onboarding'],
  manage_offboarding: ['offboarding'],
  manage_performance: ['performance'],
  export_reports: ['reports'],
  manage_payroll: ['payroll'],
  view_payroll: ['payroll'],
};

const MODULE_GUARD_PERMISSIONS: Partial<Record<NavModule, PermissionAction[]>> = {
  'access-control': ['manage_access_control'],
  settings: ['manage_settings'],
  integrations: ['manage_integrations'],
  'audit-logs': ['view_audit_logs'],
  recruitment: ['manage_recruitment'],
  onboarding: ['manage_onboarding'],
  offboarding: ['manage_offboarding'],
  reports: ['export_reports'],
};

export function getEffectiveModulesForRoleAndPermissions(
  role?: string | null,
  customPermissions?: CustomPermissionOverrides | null
): NavModule[] {
  const canonical = normalizeRole(role);
  if (!canonical) return [];

  const overrides = normalizeCustomPermissions(customPermissions, role);
  const modules = new Set<NavModule>(ROLE_MODULE_PERMISSIONS[canonical]);

  for (const perm of overrides.grant) {
    const unlocked = PERMISSION_UNLOCKS_MODULES[perm as PermissionAction];
    if (unlocked) {
      unlocked.forEach((m) => modules.add(m));
    }
  }

  if (overrides.revoke.length > 0) {
    const effectiveSet = new Set(getEffectivePermissionsForRoleAndOverrides(role, overrides));
    for (const [mod, guards] of Object.entries(MODULE_GUARD_PERMISSIONS) as Array<[NavModule, PermissionAction[]]>) {
      if (guards.every((g) => !effectiveSet.has(g))) {
        modules.delete(mod);
      }
    }
  }

  return Array.from(modules);
}

export function canAccessModule(
  userOrRole: User | UserRole | string | null | undefined,
  module: NavModule
): boolean {
  if (!userOrRole) return false;
  const roleStr = typeof userOrRole === 'string' ? userOrRole : userOrRole.role;
  const canonical = normalizeRole(roleStr);
  if (!canonical) return false;

  const customPermissions =
    typeof userOrRole === 'object' ? userOrRole.customPermissions : undefined;
  if (
    customPermissions &&
    ((customPermissions.grant && customPermissions.grant.length > 0) ||
      (customPermissions.revoke && customPermissions.revoke.length > 0))
  ) {
    return getEffectiveModulesForRoleAndPermissions(roleStr, customPermissions).includes(module);
  }

  return ROLE_MODULE_PERMISSIONS[canonical].includes(module);
}

export interface RouteAccessResult {
  allowed: boolean;
  status: 200 | 401 | 403;
  error?: string;
  reason?: string;
  canonicalRole?: CanonicalRole;
}

export function checkRouteAccess(
  user: User | null | undefined,
  module: NavModule
): RouteAccessResult {
  if (!user) {
    return {
      allowed: false,
      status: 401,
      error: 'Unauthenticated',
      reason: 'Authentication required. Please sign in to access Citadel People Hub.',
    };
  }

  const canonical = normalizeRole(user.role);
  if (!canonical) {
    return {
      allowed: false,
      status: 403,
      error: 'Forbidden',
      reason: `User '${user.name}' has unrecognized role '${user.role}'. Access denied.`,
    };
  }

  const allowed = canAccessModule(user, module);
  if (!allowed) {
    let reason = `Your role (${canonical}) does not have permission to access '${module}'.`;
    if (canonical === 'HR_STAFF' && ['settings', 'integrations', 'audit-logs', 'access-control'].includes(module)) {
      reason = `System-level module '${module}' is restricted to Admin personnel only. HR Staff access is prohibited.`;
    } else if (canonical === 'MANAGER') {
      reason = `Leadership access is scoped to your entity or reporting team. '${module}' requires HR or Admin privileges.`;
    } else if (canonical === 'EMPLOYEE') {
      reason = `Employee access is restricted to self-service and department views. '${module}' requires elevated privileges.`;
    } else if (canonical === 'VIEWER') {
      reason = `Viewer access is read-only. Access to management module '${module}' is forbidden.`;
    }

    return {
      allowed: false,
      status: 403,
      error: 'Forbidden',
      reason,
      canonicalRole: canonical,
    };
  }

  return {
    allowed: true,
    status: 200,
    canonicalRole: canonical,
  };
}

export function getRolePermissions(role?: string | null): RolePermissions {
  const canonical = normalizeRole(role);

  switch (canonical) {
    case 'ADMIN':
      return {
        canManageEmployees: true,
        canViewAllEmployees: true,
        canViewSensitiveData: true,
        canManageEntitiesAndDepts: true,
        canApproveLeave: true,
        canManageLeavePolicies: true,
        canViewAuditLogs: true,
        canManageOnboarding: true,
        canManagePerformance: true,
        canManageDocuments: true,
        canConfigureIntegrations: true,
        canExportReports: true,
        canManageSettings: true,
        canManagePayroll: true,
        canViewPayroll: true,
        canManageAccessControl: true,
        isReadOnly: false,
      };

    case 'HR_STAFF':
      return {
        canManageEmployees: true,
        canViewAllEmployees: true,
        canViewSensitiveData: true,
        canManageEntitiesAndDepts: false,
        canApproveLeave: true,
        canManageLeavePolicies: true,
        canViewAuditLogs: false,
        canManageOnboarding: true,
        canManagePerformance: true,
        canManageDocuments: true,
        canConfigureIntegrations: false,
        canExportReports: true,
        canManageSettings: false,
        canManagePayroll: true,
        canViewPayroll: true,
        isReadOnly: false,
      };

    case 'MANAGER':
      return {
        canManageEmployees: false,
        canViewAllEmployees: false,
        canViewSensitiveData: false,
        canManageEntitiesAndDepts: false,
        canApproveLeave: true,
        canManageLeavePolicies: false,
        canViewAuditLogs: false,
        canManageOnboarding: false,
        canManagePerformance: true,
        canManageDocuments: false,
        canConfigureIntegrations: false,
        canExportReports: true,
        canManageSettings: false,
        canManagePayroll: false,
        canViewPayroll: true,
        isReadOnly: false,
      };

    case 'EMPLOYEE':
      return {
        canManageEmployees: false,
        canViewAllEmployees: false,
        canViewSensitiveData: false,
        canManageEntitiesAndDepts: false,
        canApproveLeave: false,
        canManageLeavePolicies: false,
        canViewAuditLogs: false,
        canManageOnboarding: false,
        canManagePerformance: false,
        canManageDocuments: false,
        canConfigureIntegrations: false,
        canExportReports: false,
        canManageSettings: false,
        canManagePayroll: false,
        canViewPayroll: true,
        isReadOnly: false,
      };

    case 'VIEWER':
      return {
        canManageEmployees: false,
        canViewAllEmployees: true,
        canViewSensitiveData: false,
        canManageEntitiesAndDepts: false,
        canApproveLeave: false,
        canManageLeavePolicies: false,
        canViewAuditLogs: false,
        canManageOnboarding: false,
        canManagePerformance: false,
        canManageDocuments: false,
        canConfigureIntegrations: false,
        canExportReports: true,
        canManageSettings: false,
        canManagePayroll: false,
        canViewPayroll: true,
        isReadOnly: true,
      };

    default:
      return {
        canManageEmployees: false,
        canViewAllEmployees: false,
        canViewSensitiveData: false,
        canManageEntitiesAndDepts: false,
        canApproveLeave: false,
        canManageLeavePolicies: false,
        canViewAuditLogs: false,
        canManageOnboarding: false,
        canManagePerformance: false,
        canManageDocuments: false,
        canConfigureIntegrations: false,
        canExportReports: false,
        canManageSettings: false,
        canManagePayroll: false,
        canViewPayroll: false,
        canManageAccessControl: false,
        isReadOnly: true,
      };
  }
}

export function getRolePermissionsForUser(user?: User | null): RolePermissions {
  if (!user) return getRolePermissions(null);
  const base = getRolePermissions(user.role);
  const overrides = normalizeCustomPermissions(user.customPermissions, user.role);
  if (overrides.grant.length === 0 && overrides.revoke.length === 0) {
    return base;
  }

  const effective = new Set(getEffectivePermissionsForRoleAndOverrides(user.role, overrides));
  return {
    canManageEmployees: effective.has('manage_employees'),
    canViewAllEmployees: effective.has('view_all_employees') || effective.has('manage_employees'),
    canViewSensitiveData: effective.has('view_sensitive_data'),
    canManageEntitiesAndDepts: effective.has('manage_settings'),
    canApproveLeave: effective.has('approve_leave'),
    canManageLeavePolicies: effective.has('manage_employees') || effective.has('manage_settings'),
    canViewAuditLogs: effective.has('view_audit_logs'),
    canManageOnboarding: effective.has('manage_onboarding'),
    canManagePerformance: effective.has('manage_performance'),
    canManageDocuments: effective.has('manage_documents'),
    canConfigureIntegrations: effective.has('manage_integrations'),
    canExportReports: effective.has('export_reports'),
    canManageSettings: effective.has('manage_settings'),
    canManagePayroll: effective.has('manage_payroll'),
    canViewPayroll: effective.has('view_payroll') || effective.has('manage_payroll'),
    canManageAccessControl: effective.has('manage_access_control'),
    isReadOnly: base.isReadOnly && overrides.grant.length === 0,
  };
}

export function canPerformAction(
  user: User | null | undefined,
  action: PermissionAction,
  context?: {
    targetDepartmentName?: string;
    targetDepartmentId?: string;
    targetEmployeeId?: string;
  }
): { allowed: boolean; status: 200 | 401 | 403; reason?: string } {
  if (!user) {
    return { allowed: false, status: 401, reason: 'Unauthenticated. Sign in required.' };
  }

  const canonical = normalizeRole(user.role);
  if (!canonical) {
    return { allowed: false, status: 403, reason: 'Forbidden. Unknown role.' };
  }

  const overrides = normalizeCustomPermissions(user.customPermissions, user.role);
  if (overrides.revoke.includes(action)) {
    return {
      allowed: false,
      status: 403,
      reason: `Permission '${action}' has been explicitly revoked for this account.`,
    };
  }
  if (overrides.grant.includes(action)) {
    return { allowed: true, status: 200 };
  }

  const perms = getRolePermissions(canonical);

  if (perms.isReadOnly && !['view_all_employees', 'export_reports'].includes(action)) {
    return {
      allowed: false,
      status: 403,
      reason: 'Viewer role is strictly read-only. Action denied.',
    };
  }

  if (canonical === 'ADMIN') {
    return { allowed: true, status: 200 };
  }

  if (canonical === 'HR_STAFF') {
    if (['manage_settings', 'manage_integrations', 'view_audit_logs', 'manage_access_control'].includes(action)) {
      return {
        allowed: false,
        status: 403,
        reason: 'HR Staff cannot perform system-level administration or access technical audit trails.',
      };
    }
    return { allowed: true, status: 200 };
  }

  if (canonical === 'MANAGER') {
    if (
      [
        'approve_leave',
        'apply_leave',
        'clock_in_out',
        'create_task',
        'edit_task',
        'manage_performance',
        'manage_offboarding',
        'export_reports',
      ].includes(action)
    ) {
      return { allowed: true, status: 200 };
    }
    return {
      allowed: false,
      status: 403,
      reason: `Managers cannot perform HR or system administration action '${action}'.`,
    };
  }

  if (canonical === 'EMPLOYEE') {
    if (
      [
        'manage_employees',
        'view_all_employees',
        'view_sensitive_data',
        'manage_settings',
        'manage_integrations',
        'view_audit_logs',
        'manage_access_control',
        'approve_leave',
        'manage_recruitment',
        'manage_onboarding',
        'manage_offboarding',
        'manage_performance',
        'manage_documents',
        'export_reports',
        'manage_payroll',
      ].includes(action)
    ) {
      return {
        allowed: false,
        status: 403,
        reason: `Employees do not have permission to perform '${action}'.`,
      };
    }

    if (context?.targetDepartmentName || context?.targetDepartmentId) {
      const userDept = user.departmentName || user.departmentId;
      const targetDept = context.targetDepartmentName || context.targetDepartmentId;
      if (userDept && targetDept && !isDepartmentMatch(userDept, targetDept)) {
        return {
          allowed: false,
          status: 403,
          reason: `Department scoping violation: Employee in '${userDept}' cannot access '${targetDept}'.`,
        };
      }
    }

    if (['apply_leave', 'clock_in_out', 'create_task', 'edit_task'].includes(action)) {
      return { allowed: true, status: 200 };
    }
  }

  return { allowed: true, status: 200 };
}

export function isDepartmentMatch(deptA?: string, deptB?: string): boolean {
  if (!deptA || !deptB) return false;
  const cleanA = deptA.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  const cleanB = deptB.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  return cleanA === cleanB || cleanA.includes(cleanB) || cleanB.includes(cleanA);
}

export function isEntityMatchForUser(
  user: Pick<User, 'entityId' | 'entityName'> | null | undefined,
  record: { entityId?: string; entityName?: string } | null | undefined
): boolean {
  if (!user || !record) return false;
  const uId = (user.entityId || '').trim().toLowerCase();
  const rId = (record.entityId || '').trim().toLowerCase();
  if (uId && rId && (uId === rId || uId.includes(rId) || rId.includes(uId))) {
    return true;
  }
  const uName = (user.entityName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const rName = (record.entityName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (uName && rName && (uName === rName || uName.includes(rName) || rName.includes(uName))) {
    return true;
  }
  return false;
}

export function filterEmployeesForUser<
  T extends {
    entityId?: string;
    entityName?: string;
    departmentName?: string;
    departmentId?: string;
    id?: string;
    staffId?: string;
    managerId?: string;
    managerName?: string;
  }
>(user: User | null | undefined, employees: T[]): T[] {
  if (!user) return [];
  const canonical = normalizeRole(user.role);

  if (canonical === 'ADMIN' || canonical === 'HR_STAFF' || canonical === 'VIEWER') {
    return employees;
  }

  const userDept = user.departmentName || user.departmentId || '';
  const userNameLower = (user.name || '').toLowerCase();
  const userStaffId = (user.staffId || '').toLowerCase();
  const userId = (user.id || '').toLowerCase();
  const userEmpId = (user.employeeId || '').toLowerCase();
  const isBizHead = isBusinessHeadUser(user);

  return employees.filter((e) => {
    const mId = (e.managerId || '').toLowerCase();
    const mName = (e.managerName || '').toLowerCase();
    const isDirectReport =
      Boolean(userStaffId && mId && mId === userStaffId) ||
      Boolean(userId && mId && mId === userId) ||
      Boolean(userEmpId && mId && mId === userEmpId) ||
      Boolean(userNameLower && mName && (mName.includes(userNameLower) || userNameLower.includes(mName)));

    if (isDirectReport) return true;

    if (
      String(e.id) === String(user.id) ||
      (userEmpId && String(e.id).toLowerCase() === userEmpId) ||
      (userStaffId && e.staffId && e.staffId.toLowerCase() === userStaffId)
    ) {
      return true;
    }

    if (isBizHead) {
      return isEntityMatchForUser(user, e);
    }

    if (canonical === 'MANAGER') {
      if (userDept) {
        const empDept = e.departmentName || e.departmentId || '';
        return isDepartmentMatch(userDept, empDept);
      }
      return false;
    }

    if (userDept) {
      const empDept = e.departmentName || e.departmentId || '';
      return isDepartmentMatch(userDept, empDept);
    }

    return false;
  });
}

export function filterLeaveRequestsForUser<
  T extends {
    entityId?: string;
    entityName?: string;
    department?: string;
    departmentName?: string;
    employeeId?: string;
    staffId?: string;
    employeeStaffId?: string;
    managerId?: string;
    managerName?: string;
  }
>(user: User | null | undefined, requests: T[]): T[] {
  if (!user) return [];
  const canonical = normalizeRole(user.role);

  if (canonical === 'ADMIN' || canonical === 'HR_STAFF') {
    return requests;
  }

  const userDept = user.departmentName || user.departmentId || '';
  const userNameLower = (user.name || '').toLowerCase();
  const userStaffId = (user.staffId || '').toLowerCase();
  const userId = (user.id || '').toLowerCase();
  const userEmpId = (user.employeeId || '').toLowerCase();
  const isBizHead = isBusinessHeadUser(user);

  return requests.filter((r) => {
    if (String(r.employeeId) === String(user.id)) return true;
    if (userEmpId && String(r.employeeId) === userEmpId) return true;
    if (userStaffId && r.staffId && r.staffId.toLowerCase() === userStaffId) return true;
    if (userStaffId && r.employeeStaffId && r.employeeStaffId.toLowerCase() === userStaffId) return true;

    const mId = (r.managerId || '').toLowerCase();
    const mName = (r.managerName || '').toLowerCase();
    if (
      (userStaffId && mId && mId === userStaffId) ||
      (userId && mId && mId === userId) ||
      (userEmpId && mId && mId === userEmpId) ||
      (userNameLower && mName && (mName.includes(userNameLower) || userNameLower.includes(mName)))
    ) {
      return true;
    }

    if (isBizHead) {
      return isEntityMatchForUser(user, r);
    }

    const reqDept = r.department || r.departmentName;
    if (userDept && reqDept && isDepartmentMatch(userDept, reqDept)) {
      return true;
    }

    return false;
  });
}

export function filterAttendanceForUser<
  T extends {
    entityId?: string;
    entityName?: string;
    department?: string;
    departmentName?: string;
    employeeId?: string;
    staffId?: string;
    employeeStaffId?: string;
    managerId?: string;
    managerName?: string;
  }
>(user: User | null | undefined, records: T[]): T[] {
  if (!user) return [];
  const canonical = normalizeRole(user.role);

  if (canonical === 'ADMIN' || canonical === 'HR_STAFF' || canonical === 'VIEWER') {
    return records;
  }

  const userStaffId = (user.staffId || '').toLowerCase();
  const userEmpId = (user.employeeId || '').toLowerCase();
  const userId = (user.id || '').toLowerCase();
  const userDept = user.departmentName || user.departmentId || '';
  const userNameLower = (user.name || '').toLowerCase();
  const isBizHead = isBusinessHeadUser(user);

  return records.filter((rec) => {
    const recEmpId = String(rec.employeeId || '').toLowerCase();
    const recStaffId = (rec.staffId || rec.employeeStaffId || '').toLowerCase();
    const isSelfRecord =
      (userId && recEmpId === userId) ||
      (userEmpId && recEmpId === userEmpId) ||
      (userStaffId && recStaffId === userStaffId);

    if (isSelfRecord) return true;

    if (isBizHead) {
      return isEntityMatchForUser(user, rec);
    }

    if (canonical === 'MANAGER' || isManagerUser(user)) {
      const mId = (rec.managerId || '').toLowerCase();
      const mName = (rec.managerName || '').toLowerCase();
      if (
        (userStaffId && mId && mId === userStaffId) ||
        (userId && mId && mId === userId) ||
        (userEmpId && mId && mId === userEmpId) ||
        (userNameLower && mName && (mName.includes(userNameLower) || userNameLower.includes(mName)))
      ) {
        return true;
      }
      const recDept = rec.department || rec.departmentName || '';
      if (userDept && recDept && isDepartmentMatch(userDept, recDept)) {
        return true;
      }
      return false;
    }

    return false;
  });
}

export function maskSensitiveEmployeeData<
  T extends {
    salary?: string | number;
    bankAccountNumber?: string;
    bankName?: string;
    bvn?: string;
    nationalId?: string;
    bankPayroll?: Record<string, any>;
    pensionHmo?: Record<string, any>;
    dateOfBirth?: string;
    address?: string;
    nextOfKin?: Record<string, any>;
    [key: string]: any;
  }
>(user: User | null | undefined, employee: T): T {
  const perms = getRolePermissionsForUser(user);

  if (perms.canViewSensitiveData) {
    return employee;
  }

  return {
    ...employee,
    salary: undefined,
    salaryFormatted: '[Confidential - PCCM Access Only]',
    bankAccountNumber: employee.bankAccountNumber ? '••••••••' : undefined,
    bankName: employee.bankName ? '••••••••' : undefined,
    bvn: employee.bvn ? '•••••••••••' : undefined,
    nationalId: employee.nationalId ? '•••••••••••' : undefined,
    bankPayroll: employee.bankPayroll
      ? {
          ...employee.bankPayroll,
          bankName: employee.bankPayroll.bankName ? '••••••••' : '',
          accountNumber: employee.bankPayroll.accountNumber ? '••••••••' : '',
          bvn: employee.bankPayroll.bvn ? '•••••••••••' : '',
          basicSalary: undefined,
        }
      : undefined,
    pensionHmo: employee.pensionHmo
      ? {
          ...employee.pensionHmo,
          pfaName: employee.pensionHmo.pfaName ? '••••••••' : '',
          rsaPin: employee.pensionHmo.rsaPin ? '••••••••' : '',
          hmoIdNumber: employee.pensionHmo.hmoIdNumber ? '••••••••' : '',
        }
      : undefined,
    dateOfBirth: employee.dateOfBirth ? '••••-••-••' : undefined,
    address: employee.address ? '[Restricted]' : undefined,
    nextOfKin: employee.nextOfKin ? undefined : undefined,
  };
}

export function authorizeApiRequest(
  user: User | null | undefined,
  options: {
    action?: PermissionAction;
    module?: NavModule;
    targetDepartmentName?: string;
    targetDepartmentId?: string;
    targetEmployeeId?: string;
  }
): { success: boolean; status: number; error?: string } {
  if (!user) {
    return {
      success: false,
      status: 401,
      error: 'Unauthorized: Authentication credentials required.',
    };
  }

  const canonical = normalizeRole(user.role);
  if (!canonical) {
    return {
      success: false,
      status: 403,
      error: `Forbidden: Unknown user role '${user.role}'.`,
    };
  }

  if (options.module) {
    const routeCheck = checkRouteAccess(user, options.module);
    if (!routeCheck.allowed) {
      return {
        success: false,
        status: routeCheck.status,
        error: routeCheck.reason || 'Forbidden: Module access denied.',
      };
    }
  }

  if (options.action) {
    const actionCheck = canPerformAction(user, options.action, {
      targetDepartmentName: options.targetDepartmentName,
      targetDepartmentId: options.targetDepartmentId,
      targetEmployeeId: options.targetEmployeeId,
    });

    if (!actionCheck.allowed) {
      return {
        success: false,
        status: actionCheck.status,
        error: actionCheck.reason || 'Forbidden: Action not allowed for current role.',
      };
    }
  }

  return { success: true, status: 200 };
}
