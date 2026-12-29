import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  AssignableUserRole,
  CreateManagedUserPayload,
  CustomPermissionOverrides,
  ManagedUserAccount,
  PermissionCatalogItem,
  UpdateManagedUserPayload,
} from '../../types';
import {
  PERMISSION_CATALOG,
  getDefaultPermissionsForRole,
  getEffectiveModulesForRoleAndPermissions,
  getEffectivePermissionsForRoleAndOverrides,
  normalizeCustomPermissions,
  normalizeRole,
} from '../../utils/rbac';
import { useOrganizationCatalog } from '../../hooks/useOrganizationCatalog';
import { filterDepartmentsByEntity, findMatchingEntity } from '../../utils/orgMatcher';

interface UserAccessEditorModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  initialUser?: ManagedUserAccount | null;
  defaultRole?: AssignableUserRole;
  isLastActiveAdmin?: boolean;
  onClose: () => void;
  onSubmitCreate: (payload: CreateManagedUserPayload) => Promise<void>;
  onSubmitUpdate: (userId: string, payload: UpdateManagedUserPayload) => Promise<void>;
}

interface LadderRung {
  key: 'VIEWER' | 'EMPLOYEE' | 'MANAGER' | 'HR_STAFF' | 'ADMIN';
  level: string;
  label: string;
  tagline: string;
  defaultRole: AssignableUserRole;
  roles: AssignableUserRole[];
  scopeLabel: string;
  clearancePct: number;
}

const ELEVATION_LADDER: LadderRung[] = [
  {
    key: 'VIEWER',
    level: 'L0',
    label: 'Viewer',
    tagline: 'Read-only auditor',
    defaultRole: 'VIEWER',
    roles: ['VIEWER'],
    scopeLabel: 'Read-only workspace inspection',
    clearancePct: 16,
  },
  {
    key: 'EMPLOYEE',
    level: 'L1',
    label: 'Employee',
    tagline: 'Normal staff self-service',
    defaultRole: 'EMPLOYEE',
    roles: ['EMPLOYEE'],
    scopeLabel: 'Personal profile, leave, attendance & payslips',
    clearancePct: 35,
  },
  {
    key: 'MANAGER',
    level: 'L2',
    label: 'Manager / Head',
    tagline: 'Team, Dept or Entity lead',
    defaultRole: 'MANAGER',
    roles: ['MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD'],
    scopeLabel: 'Stage 1 approvals, appraisals & team roster',
    clearancePct: 60,
  },
  {
    key: 'HR_STAFF',
    level: 'L3',
    label: 'HR / PCCM',
    tagline: 'Workforce & payroll ops',
    defaultRole: 'HR_STAFF',
    roles: ['HR_STAFF'],
    scopeLabel: 'All entities, Stage 2 HR approvals & payroll runs',
    clearancePct: 82,
  },
  {
    key: 'ADMIN',
    level: 'L4',
    label: 'Full Admin',
    tagline: 'Unrestricted sovereignty',
    defaultRole: 'ADMIN',
    roles: ['ADMIN'],
    scopeLabel: 'Complete platform, settings, audit logs & RBAC',
    clearancePct: 100,
  },
];

const MANAGER_SUB_ROLES: Array<{ role: AssignableUserRole; label: string; scope: string }> = [
  { role: 'MANAGER', label: 'Line Manager', scope: 'Direct reports subtree' },
  { role: 'DEPARTMENT_HEAD', label: 'Department Head', scope: 'Entire department roster' },
  { role: 'BUSINESS_HEAD', label: 'Business Head', scope: 'Entire Citadel entity' },
];

const MODULE_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  employees: 'Employees',
  directory: 'Directory',
  leave: 'Leave',
  attendance: 'Attendance',
  projects: 'Projects',
  payroll: 'Payroll',
  claims: 'Claims',
  calendar: 'Calendar',
  'team-notes': 'Team Notes',
  recruitment: 'Recruitment',
  onboarding: 'Onboarding',
  offboarding: 'Offboarding',
  performance: 'Performance',
  documents: 'Documents',
  reports: 'Reports',
  notifications: 'Notifications',
  integrations: 'Integrations',
  'ai-assistant': 'Assistant',
  governance: 'Governance',
  'access-control': 'Access Control',
  settings: 'Settings',
  'audit-logs': 'Audit Trail',
};

function toAssignableRole(role?: string | null): AssignableUserRole {
  const upper = (role || '').trim().toUpperCase();
  if (
    upper === 'VIEWER' ||
    upper === 'EMPLOYEE' ||
    upper === 'MANAGER' ||
    upper === 'DEPARTMENT_HEAD' ||
    upper === 'BUSINESS_HEAD' ||
    upper === 'HR_STAFF' ||
    upper === 'ADMIN'
  ) {
    return upper;
  }
  const canonical = normalizeRole(role);
  return canonical || 'EMPLOYEE';
}

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%';
  const pick = (chars: string) => chars[Math.floor(Math.random() * chars.length)];
  const parts = [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(symbols),
    pick(lower),
    pick(digits),
    pick(upper),
    pick(lower),
  ];
  return `Citadel-${parts.join('')}`;
}

export const UserAccessEditorModal: React.FC<UserAccessEditorModalProps> = ({
  isOpen,
  mode,
  initialUser,
  defaultRole = 'EMPLOYEE',
  isLastActiveAdmin = false,
  onClose,
  onSubmitCreate,
  onSubmitUpdate,
}) => {
  const { entities, departments } = useOrganizationCatalog();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [role, setRole] = useState<AssignableUserRole>(defaultRole);
  const [entityId, setEntityId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [provisionEmployee, setProvisionEmployee] = useState(true);
  const [sendWelcomeEmail, setSendWelcomeEmail] = useState(false);
  const [customOverrides, setCustomOverrides] = useState<CustomPermissionOverrides>({
    grant: [],
    revoke: [],
  });
  const [activeEditorTab, setActiveEditorTab] = useState<'role_ladder' | 'permissions'>('role_ladder');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Hydrate form state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setFormError(null);
    setShowPassword(false);
    setCopiedPassword(false);
    setActiveEditorTab('role_ladder');

    if (mode === 'edit' && initialUser) {
      const assigned = toAssignableRole(initialUser.role);
      setName(initialUser.name || '');
      setEmail(initialUser.email || '');
      setJobTitle(initialUser.jobTitle || '');
      setRole(assigned);
      const matchedEntity = findMatchingEntity(entities, initialUser.entityId);
      setEntityId(matchedEntity ? String(matchedEntity.id) : initialUser.entityId || entities[0]?.id || '');
      setDepartmentId(initialUser.departmentId ? String(initialUser.departmentId) : '');
      setPassword('');
      setIsActive(initialUser.isActive ?? true);
      setProvisionEmployee(false);
      setSendWelcomeEmail(false);
      setCustomOverrides(normalizeCustomPermissions(initialUser.customPermissions, assigned));
    } else {
      setName('');
      setEmail('');
      setJobTitle('');
      setRole(defaultRole);
      const defaultEnt = entities[0]?.id ? String(entities[0].id) : '';
      setEntityId(defaultEnt);
      const defaultDepts = defaultEnt ? filterDepartmentsByEntity(departments, defaultEnt) : departments;
      setDepartmentId(defaultDepts[0]?.id ? String(defaultDepts[0].id) : '');
      setPassword('');
      setIsActive(true);
      setProvisionEmployee(true);
      setSendWelcomeEmail(false);
      setCustomOverrides({ grant: [], revoke: [] });
    }
  }, [isOpen, mode, initialUser, defaultRole, entities, departments]);

  // Keep department valid when entity changes
  const entityDepartments = useMemo(
    () => (entityId ? filterDepartmentsByEntity(departments, entityId) : departments),
    [departments, entityId]
  );

  useEffect(() => {
    if (!isOpen || !entityId) return;
    if (
      departmentId &&
      entityDepartments.length > 0 &&
      !entityDepartments.some((d) => String(d.id) === String(departmentId))
    ) {
      setDepartmentId(String(entityDepartments[0].id));
    }
  }, [entityId, entityDepartments, departmentId, isOpen]);

  const activeRung = useMemo(() => {
    const canonical = normalizeRole(role) || 'EMPLOYEE';
    return ELEVATION_LADDER.find((r) => r.key === canonical) || ELEVATION_LADDER[1];
  }, [role]);

  const roleDefaultSet = useMemo(() => new Set(getDefaultPermissionsForRole(role)), [role]);

  const normalizedOverrides = useMemo(
    () => normalizeCustomPermissions(customOverrides, role),
    [customOverrides, role]
  );

  const effectivePermissions = useMemo(
    () => getEffectivePermissionsForRoleAndOverrides(role, normalizedOverrides),
    [role, normalizedOverrides]
  );

  const effectivePermissionSet = useMemo(() => new Set(effectivePermissions), [effectivePermissions]);

  const effectiveModules = useMemo(
    () => getEffectiveModulesForRoleAndPermissions(role, normalizedOverrides),
    [role, normalizedOverrides]
  );

  const groupedPermissions = useMemo(() => {
    const groups = new Map<string, PermissionCatalogItem[]>();
    for (const item of PERMISSION_CATALOG) {
      const list = groups.get(item.category) || [];
      list.push(item);
      groups.set(item.category, list);
    }
    return Array.from(groups.entries());
  }, []);

  const handleSelectRole = (nextRole: AssignableUserRole) => {
    setRole(nextRole);
    setCustomOverrides((prev) => normalizeCustomPermissions(prev, nextRole));
  };

  const handleTogglePermission = (permKey: string) => {
    if (normalizeRole(role) === 'ADMIN' && permKey === 'manage_access_control') {
      return;
    }

    const isDefault = roleDefaultSet.has(permKey);
    const isCurrentlyEffective = effectivePermissionSet.has(permKey);

    setCustomOverrides((prev) => {
      const nextGrant = new Set(prev.grant);
      const nextRevoke = new Set(prev.revoke);

      if (isCurrentlyEffective) {
        // Turn OFF
        nextGrant.delete(permKey);
        if (isDefault) {
          nextRevoke.add(permKey);
        }
      } else {
        // Turn ON
        nextRevoke.delete(permKey);
        if (!isDefault) {
          nextGrant.add(permKey);
        }
      }

      return normalizeCustomPermissions(
        { grant: Array.from(nextGrant), revoke: Array.from(nextRevoke) },
        role
      );
    });
  };

  const handleGeneratePassword = () => {
    const generated = generateStrongPassword();
    setPassword(generated);
    setShowPassword(true);
    setCopiedPassword(false);
  };

  const handleCopyPassword = async () => {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
    } catch {}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setFormError(null);

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (cleanName.length < 2) {
      setFormError('Please enter the user’s full name (at least 2 characters).');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Please enter a valid corporate email address.');
      return;
    }
    if (mode === 'create') {
      if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        setFormError('Initial password must be at least 8 characters and include at least one letter and one number.');
        return;
      }
    } else if (password.length > 0) {
      if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        setFormError('New password must be at least 8 characters and include at least one letter and one number.');
        return;
      }
    }

    if (mode === 'edit' && isLastActiveAdmin && (normalizeRole(role) !== 'ADMIN' || !isActive)) {
      setFormError('Cannot demote or suspend the last active System Administrator. Assign another Admin first.');
      return;
    }

    setIsSaving(true);
    try {
      if (mode === 'create') {
        await onSubmitCreate({
          name: cleanName,
          email: cleanEmail,
          password,
          role,
          entityId: entityId || null,
          departmentId: departmentId || null,
          jobTitle: jobTitle.trim() || null,
          isActive,
          provisionEmployee,
          sendWelcomeEmail,
          customPermissions: normalizedOverrides,
        });
      } else if (initialUser) {
        await onSubmitUpdate(initialUser.id, {
          name: cleanName,
          email: cleanEmail,
          role,
          entityId: entityId || null,
          departmentId: departmentId || null,
          jobTitle: jobTitle.trim() || null,
          isActive,
          ...(password ? { password } : {}),
          customPermissions: normalizedOverrides,
        });
      }
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save user access profile.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const overridesCount = normalizedOverrides.grant.length + normalizedOverrides.revoke.length;

  return (
    <div
      data-testid="user-access-editor-modal"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'create' ? 'Add New Workspace User' : `Edit Access for ${initialUser?.name || 'User'}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
    >
      <div className="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Authoritative Deep Oxford Navy Header */}
        <div className="bg-[#0B1F3A] text-white px-5 sm:px-6 py-4 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              {mode === 'create' ? (
                <UserPlus className="w-5 h-5 text-blue-200" />
              ) : (
                <KeyRound className="w-5 h-5 text-blue-200" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[18px] font-semibold text-white leading-tight tracking-[-0.015em] truncate">
                  {mode === 'create' ? 'Provision New User & Clearance' : `Edit Access · ${initialUser?.name}`}
                </h2>
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/12 border border-white/20 text-blue-100">
                  {activeRung.level} · {activeRung.label}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5 truncate">
                {mode === 'create'
                  ? 'Assign a role from Normal Employee to HR, Manager, or Full System Admin and fine-tune permissions.'
                  : `${initialUser?.email} · ${effectivePermissions.length} of ${PERMISSION_CATALOG.length} active capabilities`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Access Editor"
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Interactive Sub-Navigation Bar */}
        <div className="px-5 sm:px-6 py-2.5 bg-[#FAF9F6] border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1.5" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeEditorTab === 'role_ladder'}
              data-testid="editor-tab-role-ladder"
              onClick={() => setActiveEditorTab('role_ladder')}
              className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeEditorTab === 'role_ladder'
                  ? 'bg-[#0B1F3A] text-white shadow-2xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Identity &amp; Role Elevation</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeEditorTab === 'permissions'}
              data-testid="editor-tab-permissions"
              onClick={() => setActiveEditorTab('permissions')}
              className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeEditorTab === 'permissions'
                  ? 'bg-[#0B1F3A] text-white shadow-2xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Granular Permissions</span>
              <span
                className={`font-mono text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                  activeEditorTab === 'permissions'
                    ? 'bg-white/15 text-blue-100'
                    : overridesCount > 0
                      ? 'bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]'
                      : 'bg-slate-100 text-slate-600'
                }`}
              >
                {effectivePermissions.length}/{PERMISSION_CATALOG.length}
              </span>
            </button>
          </div>

          {/* Live Clearance Meter Pill */}
          <div className="flex items-center gap-2.5 text-[11px]">
            {overridesCount > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] font-mono font-semibold">
                {normalizedOverrides.grant.length > 0 && `+${normalizedOverrides.grant.length}`}
                {normalizedOverrides.grant.length > 0 && normalizedOverrides.revoke.length > 0 && ' / '}
                {normalizedOverrides.revoke.length > 0 && `−${normalizedOverrides.revoke.length}`}
                <span className="font-sans font-medium ml-0.5">overrides</span>
              </span>
            )}
            <span className="text-slate-500 font-mono tabular-nums">
              {effectiveModules.length} modules unlocked
            </span>
          </div>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto custom-scrollbar">
          <div className="p-5 sm:p-6 space-y-5">
            {formError && (
              <div
                role="alert"
                data-testid="user-access-form-error"
                className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            {activeEditorTab === 'role_ladder' ? (
              <>
                {/* 1. Interactive 5-Step Privilege Elevation Ladder */}
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-[0.09em] text-slate-500">
                        Role Elevation Ladder
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Select clearance level from Read-Only Viewer or Normal Employee up to Full Admin.
                      </p>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-[#174EA6] tabular-nums">
                      Clearance Depth: {activeRung.clearancePct}%
                    </span>
                  </div>

                  {/* Clearance Spectrum Bar */}
                  <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#174EA6] transition-all duration-300"
                      style={{ width: `${activeRung.clearancePct}%` }}
                    />
                  </div>

                  {/* 5 Interactive Rung Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {ELEVATION_LADDER.map((rung) => {
                      const isSelected = activeRung.key === rung.key;
                      const disabledByLastAdmin =
                        mode === 'edit' && isLastActiveAdmin && rung.key !== 'ADMIN';
                      return (
                        <button
                          key={rung.key}
                          type="button"
                          disabled={disabledByLastAdmin}
                          data-testid={`role-ladder-rung-${rung.key}`}
                          onClick={() => handleSelectRole(rung.defaultRole)}
                          className={`relative p-3 rounded-xl border text-left transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                            isSelected
                              ? 'bg-[#0B1F3A] border-[#0B1F3A] text-white shadow-[0_6px_18px_-8px_rgba(11,31,58,0.45)]'
                              : 'bg-white border-slate-200 text-slate-800 hover:border-[#174EA6]/50 hover:bg-[#FAF9F6]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                isSelected
                                  ? 'bg-white/15 text-blue-200'
                                  : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {rung.level}
                            </span>
                            {isSelected && (
                              <span className="w-4 h-4 rounded-full bg-[#174EA6] text-white flex items-center justify-center">
                                <Check className="w-2.5 h-2.5 stroke-[3]" />
                              </span>
                            )}
                          </div>
                          <div className="mt-2 font-semibold text-xs leading-snug">
                            {rung.label}
                          </div>
                          <div
                            className={`text-[10px] mt-0.5 leading-snug ${
                              isSelected ? 'text-slate-300' : 'text-slate-500'
                            }`}
                          >
                            {rung.tagline}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Sub-Scope Selector when Manager / Head Tier is active */}
                  {activeRung.key === 'MANAGER' && (
                    <div className="p-3.5 rounded-xl bg-[#EFF6FF]/65 border border-[#BFDBFE] space-y-2">
                      <div className="text-[11px] font-semibold text-[#0B1F3A] flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-[#174EA6]" />
                        <span>Choose Leadership Scope for Manager Tier</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {MANAGER_SUB_ROLES.map((sub) => {
                          const isSubActive = role === sub.role;
                          return (
                            <button
                              key={sub.role}
                              type="button"
                              data-testid={`manager-subrole-${sub.role}`}
                              onClick={() => handleSelectRole(sub.role)}
                              className={`p-2.5 rounded-lg border text-left transition cursor-pointer ${
                                isSubActive
                                  ? 'bg-[#174EA6] text-white border-[#174EA6]'
                                  : 'bg-white text-slate-700 border-slate-200 hover:border-[#174EA6]/50'
                              }`}
                            >
                              <div className="text-xs font-semibold">{sub.label}</div>
                              <div
                                className={`text-[10px] mt-0.5 ${
                                  isSubActive ? 'text-blue-100' : 'text-slate-500'
                                }`}
                              >
                                {sub.scope}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Active Clearance Summary + Module Preview */}
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-slate-200/90 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800">
                        Effective Workspace Modules ({effectiveModules.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveEditorTab('permissions')}
                        className="text-[11px] font-semibold text-[#174EA6] hover:text-[#0B1F3A] hover:underline cursor-pointer"
                      >
                        Fine-tune individual permissions →
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {effectiveModules.map((mod) => (
                        <span
                          key={mod}
                          className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-white text-slate-700 border border-slate-200/90"
                        >
                          {MODULE_LABELS[mod] || mod}
                        </span>
                      ))}
                    </div>
                  </div>
                </section>

                {/* 2. Identity & Organizational Placement */}
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 border-t border-slate-100">
                  <div>
                    <label
                      htmlFor="access-user-name"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Full Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="access-user-name"
                      data-testid="access-user-name-input"
                      type="text"
                      required
                      placeholder="e.g. Mrs. Folake Adeyemi"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white focus:border-[#174EA6]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="access-user-email"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Work Email <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="access-user-email"
                      data-testid="access-user-email-input"
                      type="email"
                      required
                      placeholder="folake.adeyemi@citadel.ng"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white focus:border-[#174EA6]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="access-user-entity"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Citadel Entity
                    </label>
                    <select
                      id="access-user-entity"
                      data-testid="access-user-entity-select"
                      value={entityId}
                      onChange={(e) => setEntityId(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white focus:border-[#174EA6]"
                    >
                      {entities.length === 0 ? (
                        <option value="">Default Organization</option>
                      ) : (
                        entities.map((ent) => (
                          <option key={ent.id} value={ent.id}>
                            {ent.name} ({ent.shortCode})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="access-user-department"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Department
                    </label>
                    <select
                      id="access-user-department"
                      data-testid="access-user-department-select"
                      value={departmentId}
                      onChange={(e) => setDepartmentId(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white focus:border-[#174EA6]"
                    >
                      <option value="">Unassigned / Cross-Department</option>
                      {entityDepartments.map((dept) => (
                        <option key={dept.id} value={dept.id}>
                          {dept.name} ({dept.code})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="access-user-title"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Job Title
                    </label>
                    <input
                      id="access-user-title"
                      data-testid="access-user-title-input"
                      type="text"
                      placeholder="e.g. HR Operations Partner"
                      value={jobTitle}
                      onChange={(e) => setJobTitle(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white focus:border-[#174EA6]"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="access-user-password"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        {mode === 'create' ? (
                          <>
                            Initial Password <span className="text-rose-500">*</span>
                          </>
                        ) : (
                          'Reset Password (Optional)'
                        )}
                      </label>
                      <button
                        type="button"
                        onClick={handleGeneratePassword}
                        className="text-[11px] font-semibold text-[#174EA6] hover:text-[#0B1F3A] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Generate</span>
                      </button>
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="access-user-password"
                        data-testid="access-user-password-input"
                        type={showPassword ? 'text' : 'password'}
                        required={mode === 'create'}
                        placeholder={
                          mode === 'create'
                            ? 'Min 8 chars, letters & numbers'
                            : 'Leave blank to keep existing password'
                        }
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full h-9 pl-3 pr-16 rounded-lg border border-slate-300 text-xs text-slate-900 font-mono bg-white focus:border-[#174EA6]"
                      />
                      <div className="absolute right-1.5 flex items-center gap-0.5">
                        {password && (
                          <button
                            type="button"
                            onClick={() => void handleCopyPassword()}
                            title="Copy password"
                            aria-label="Copy password"
                            className="p-1.5 rounded text-slate-400 hover:text-[#174EA6] cursor-pointer"
                          >
                            {copiedPassword ? (
                              <Check className="w-3.5 h-3.5 text-[#174EA6]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          title={showPassword ? 'Hide password' : 'Show password'}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="p-1.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>

                {/* 3. Account Status & Provisioning Controls */}
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <label
                    className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                      isActive
                        ? 'bg-[#EFF6FF]/70 border-blue-200/80'
                        : 'bg-rose-50/60 border-rose-200/80'
                    } ${mode === 'edit' && isLastActiveAdmin ? 'opacity-65 cursor-not-allowed' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={isActive}
                      disabled={mode === 'edit' && isLastActiveAdmin}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                    />
                    <div className="text-xs">
                      <span className="font-semibold text-slate-900 block">
                        Account Active &amp; Sign-In Enabled
                      </span>
                      <span className="text-[11px] text-slate-600 block mt-0.5">
                        {mode === 'edit' && isLastActiveAdmin
                          ? 'Protected: this is the last active System Admin account.'
                          : 'Unchecking immediately revokes active sessions and blocks sign-in.'}
                      </span>
                    </div>
                  </label>

                  {mode === 'create' ? (
                    <div className="space-y-2">
                      <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-[#FAF9F6] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={provisionEmployee}
                          onChange={(e) => setProvisionEmployee(e.target.checked)}
                          className="mt-0.5 rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                        />
                        <div className="text-xs">
                          <span className="font-semibold text-slate-900 block">
                            Link or Provision Employee Dossier
                          </span>
                          <span className="text-[11px] text-slate-500 block mt-0.5">
                            Automatically creates a Staff ID and default leave balances if not yet in HRIS.
                          </span>
                        </div>
                      </label>

                      <label className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-slate-200 bg-white cursor-pointer text-xs">
                        <input
                          type="checkbox"
                          checked={sendWelcomeEmail}
                          onChange={(e) => setSendWelcomeEmail(e.target.checked)}
                          className="rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                        />
                        <span className="font-medium text-slate-700">
                          Send onboarding welcome email via SendByte SMTP
                        </span>
                      </label>
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl border border-slate-200 bg-[#FAF9F6] text-xs flex items-start gap-2.5">
                      <Lock className="w-4 h-4 text-[#174EA6] shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold text-slate-900 block">
                          Audit Trail &amp; Session Integrity
                        </span>
                        <span className="text-[11px] text-slate-500 block mt-0.5">
                          Role elevations, permission overrides, and status toggles are permanently recorded in the Citadel Audit Trail.
                        </span>
                      </div>
                    </div>
                  )}
                </section>
              </>
            ) : (
              /* GRANULAR PERMISSIONS WORKBENCH TAB */
              <section className="space-y-4">
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <Sliders className="w-3.5 h-3.5 text-[#174EA6]" />
                      <span>
                        Fine-Tune Permissions over {activeRung.label} ({role}) Baseline
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Toggle any individual capability to grant elevated access or restrict sensitive modules for this specific account.
                    </p>
                  </div>

                  {overridesCount > 0 && (
                    <button
                      type="button"
                      data-testid="reset-permission-overrides-btn"
                      onClick={() => setCustomOverrides({ grant: [], revoke: [] })}
                      className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-300 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset to Role Defaults</span>
                    </button>
                  )}
                </div>

                <div className="space-y-4">
                  {groupedPermissions.map(([category, items]) => (
                    <div
                      key={category}
                      className="rounded-xl border border-slate-200/90 overflow-hidden bg-white"
                    >
                      <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-200/80 flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-600">
                          {category}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {items.filter((i) => effectivePermissionSet.has(i.key)).length}/{items.length} enabled
                        </span>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {items.map((perm) => {
                          const enabled = effectivePermissionSet.has(perm.key);
                          const isDefault = roleDefaultSet.has(perm.key);
                          const isCustomGrant = normalizedOverrides.grant.includes(perm.key);
                          const isCustomRevoke = normalizedOverrides.revoke.includes(perm.key);
                          const isLocked =
                            normalizeRole(role) === 'ADMIN' && perm.key === 'manage_access_control';

                          return (
                            <div
                              key={perm.key}
                              className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#FAF9F6]/70 transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-semibold text-slate-900">
                                    {perm.label}
                                  </span>
                                  {perm.riskLevel === 'critical' && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                      Sensitive
                                    </span>
                                  )}
                                  {isCustomGrant && (
                                    <span className="text-[10px] font-mono font-semibold px-1.5 py-0.2 rounded bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]">
                                      + Granted
                                    </span>
                                  )}
                                  {isCustomRevoke && (
                                    <span className="text-[10px] font-mono font-semibold px-1.5 py-0.2 rounded bg-rose-50 text-rose-700 border border-rose-200">
                                      − Revoked
                                    </span>
                                  )}
                                  {!isCustomGrant && !isCustomRevoke && isDefault && (
                                    <span className="text-[10px] font-medium px-1.5 py-0.2 rounded bg-slate-100 text-slate-500">
                                      Role Default
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {perm.description}
                                </p>
                              </div>

                              <button
                                type="button"
                                role="switch"
                                aria-checked={enabled}
                                aria-label={`Toggle ${perm.label}`}
                                data-testid={`perm-toggle-${perm.key}`}
                                disabled={isLocked}
                                onClick={() => handleTogglePermission(perm.key)}
                                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                  enabled ? 'bg-[#174EA6]' : 'bg-slate-200'
                                }`}
                              >
                                <span
                                  className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-xs transform transition-transform ${
                                    enabled ? 'translate-x-4' : 'translate-x-0'
                                  }`}
                                />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="px-5 sm:px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="text-[11px] text-slate-500 flex items-center gap-2">
              <Shield className="w-3.5 h-3.5 text-[#174EA6]" />
              <span>
                Saving assigns <strong className="text-slate-800">{role}</strong> with{' '}
                <strong className="font-mono text-slate-800">{effectivePermissions.length}</strong> active capabilities.
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={onClose}
                className="h-9 px-4 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                data-testid="save-user-access-btn"
                className="h-9 px-5 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition cursor-pointer disabled:opacity-60"
              >
                {isSaving ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{mode === 'create' ? 'Create User & Grant Access' : 'Save Access Changes'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default UserAccessEditorModal;
