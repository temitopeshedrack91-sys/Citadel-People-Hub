import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit2,
  KeyRound,
  Layers,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';
import {
  AccessControlMetadata,
  AssignableUserRole,
  CreateManagedUserPayload,
  ManagedUserAccount,
  PendingRegistrationRecord,
  UpdateManagedUserPayload,
  WorkspaceInvitationRecord,
} from '../../types';
import { accessControlRepository, auditRepository } from '../../services';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { useOrganizationCatalog } from '../../hooks/useOrganizationCatalog';
import { filterDepartmentsByEntity } from '../../utils/orgMatcher';
import {
  PERMISSION_CATALOG,
  ROLE_BLUEPRINTS,
  getDefaultPermissionsForRole,
  getEffectiveModulesForRoleAndPermissions,
  normalizeRole,
} from '../../utils/rbac';
import { UserAccessEditorModal } from '../access/UserAccessEditorModal';

type StudioTab = 'users' | 'blueprints' | 'approvals';
type TierFilterKey = 'ALL' | 'VIEWER' | 'EMPLOYEE' | 'MANAGER' | 'HR_STAFF' | 'ADMIN';
type StatusFilterKey = 'all' | 'active' | 'inactive' | 'custom';

interface TierCardSpec {
  key: Exclude<TierFilterKey, 'ALL'>;
  level: string;
  title: string;
  subtitle: string;
  barColor: string;
}

const TIER_CARDS: TierCardSpec[] = [
  {
    key: 'VIEWER',
    level: 'L0',
    title: 'Read-Only Viewer',
    subtitle: 'Auditors & observers',
    barColor: '#94A3B8',
  },
  {
    key: 'EMPLOYEE',
    level: 'L1',
    title: 'Normal Employee',
    subtitle: 'Self-service staff',
    barColor: '#64748B',
  },
  {
    key: 'MANAGER',
    level: 'L2',
    title: 'Manager & Heads',
    subtitle: 'Line, Dept & Entity leads',
    barColor: '#2563EB',
  },
  {
    key: 'HR_STAFF',
    level: 'L3',
    title: 'HR / PCCM Staff',
    subtitle: 'People & payroll ops',
    barColor: '#174EA6',
  },
  {
    key: 'ADMIN',
    level: 'L4',
    title: 'System Admin',
    subtitle: 'Full platform access',
    barColor: '#0B1F3A',
  },
];

function formatRoleLabel(role: string): string {
  switch (role.toUpperCase()) {
    case 'ADMIN':
    case 'SYSTEM_ADMIN':
    case 'SUPER_ADMIN':
      return 'System Admin';
    case 'HR_STAFF':
    case 'PCCM_SUPER_ADMIN':
      return 'HR / PCCM Staff';
    case 'BUSINESS_HEAD':
      return 'Business Head';
    case 'DEPARTMENT_HEAD':
      return 'Department Head';
    case 'MANAGER':
      return 'Line Manager';
    case 'VIEWER':
    case 'AUDITOR':
      return 'Viewer (Read-Only)';
    default:
      return 'Normal Employee';
  }
}

function getTierBadgeStyle(canonical: string): string {
  switch (canonical) {
    case 'ADMIN':
      return 'bg-[#0B1F3A] text-white border-[#0B1F3A]';
    case 'HR_STAFF':
      return 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]';
    case 'MANAGER':
      return 'bg-slate-100 text-slate-800 border-slate-300';
    case 'VIEWER':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-white text-slate-700 border-slate-200';
  }
}

function getInitials(name: string): string {
  const parts = (name || '')
    .replace(/^(Dr\.|Mrs\.|Mr\.|Ms\.|Engr\.|Pastor|Prof\.)\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return (name || 'ST').slice(0, 2).toUpperCase();
}

export const AccessControlView: React.FC = () => {
  const { currentUser, currentRole, refreshUser } = useAuth();
  const { entities, departments } = useOrganizationCatalog();

  const [activeTab, setActiveTab] = useState<StudioTab>('users');
  const [users, setUsers] = useState<ManagedUserAccount[]>([]);
  const [metadata, setMetadata] = useState<AccessControlMetadata | null>(null);
  const [pendingRegistrations, setPendingRegistrations] = useState<PendingRegistrationRecord[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters
  const [tierFilter, setTierFilter] = useState<TierFilterKey>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Add / Edit User Modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('create');
  const [editingUser, setEditingUser] = useState<ManagedUserAccount | null>(null);
  const [editorDefaultRole, setEditorDefaultRole] = useState<AssignableUserRole>('EMPLOYEE');

  // Pending approval inline drafts
  const [approvalRoles, setApprovalRoles] = useState<Record<string, AssignableUserRole>>({});
  const [approvalEntities, setApprovalEntities] = useState<Record<string, string>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [busyPendingId, setBusyPendingId] = useState<string | null>(null);

  // Invitation form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<AssignableUserRole>('EMPLOYEE');
  const [inviteEntityId, setInviteEntityId] = useState('');
  const [inviteDeptId, setInviteDeptId] = useState('');
  const [inviteTitle, setInviteTitle] = useState('');
  const [inviteSaving, setInviteSaving] = useState(false);
  const [latestInvite, setLatestInvite] = useState<WorkspaceInvitationRecord | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Toast feedback
  const [toast, setToast] = useState<{ text: string; tone: 'success' | 'error' } | null>(null);

  const showToast = (text: string, tone: 'success' | 'error' = 'success') => {
    setToast({ text, tone });
    setTimeout(() => setToast(null), 4000);
  };

  const loadWorkspaceAccess = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [metaRes, usersRes, pendingRes, invitesRes] = await Promise.all([
        accessControlRepository.getMetadata(),
        accessControlRepository.getUsers(),
        accessControlRepository.getPendingRegistrations().catch(() => [] as PendingRegistrationRecord[]),
        accessControlRepository.getInvitations().catch(() => [] as WorkspaceInvitationRecord[]),
      ]);
      setMetadata(metaRes);
      setUsers(usersRes);
      setPendingRegistrations(pendingRes);
      setInvitations(invitesRes);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Access Control records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceAccess();
  }, [loadWorkspaceAccess]);

  useRealtimeTable('users', () => {
    void loadWorkspaceAccess();
  });

  useEffect(() => {
    if (entities.length > 0 && !inviteEntityId) {
      setInviteEntityId(String(entities[0].id));
    }
  }, [entities, inviteEntityId]);

  const inviteEntityDepartments = useMemo(
    () => (inviteEntityId ? filterDepartmentsByEntity(departments, inviteEntityId) : departments),
    [departments, inviteEntityId]
  );

  // Derived tier counts & active admin count for Last-Admin safety checks
  const activeAdminsCount = useMemo(
    () => users.filter((u) => u.isActive && normalizeRole(u.role) === 'ADMIN').length,
    [users]
  );

  const tierCounts = useMemo(() => {
    const counts = { VIEWER: 0, EMPLOYEE: 0, MANAGER: 0, HR_STAFF: 0, ADMIN: 0 };
    for (const u of users) {
      const canonical = normalizeRole(u.role) || 'EMPLOYEE';
      counts[canonical]++;
    }
    return counts;
  }, [users]);

  const customOverrideTotal = useMemo(
    () =>
      users.filter(
        (u) => (u.customPermissions?.grant?.length || 0) > 0 || (u.customPermissions?.revoke?.length || 0) > 0
      ).length,
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (tierFilter !== 'ALL' && (normalizeRole(u.role) || 'EMPLOYEE') !== tierFilter) {
        return false;
      }
      if (statusFilter === 'active' && !u.isActive) return false;
      if (statusFilter === 'inactive' && u.isActive) return false;
      if (
        statusFilter === 'custom' &&
        u.customPermissions.grant.length === 0 &&
        u.customPermissions.revoke.length === 0
      ) {
        return false;
      }
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.staffId || '').toLowerCase().includes(q) ||
        (u.jobTitle || '').toLowerCase().includes(q) ||
        (u.departmentName || '').toLowerCase().includes(q) ||
        (u.entityName || '').toLowerCase().includes(q)
      );
    });
  }, [users, tierFilter, statusFilter, searchQuery]);

  const openCreateModal = (rolePreset: AssignableUserRole = 'EMPLOYEE') => {
    setEditorMode('create');
    setEditingUser(null);
    setEditorDefaultRole(rolePreset);
    setEditorOpen(true);
  };

  const openEditModal = (user: ManagedUserAccount) => {
    setEditorMode('edit');
    setEditingUser(user);
    setEditorOpen(true);
  };

  const handleCreateUser = async (payload: CreateManagedUserPayload) => {
    const created = await accessControlRepository.createUser(payload);
    await auditRepository
      .logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Access Control',
        action: 'Created Workspace User',
        recordAffectedId: created.id,
        recordAffectedTitle: `${created.name} (${created.email})`,
        previousValue: 'None',
        newValue: `Role: ${created.role}`,
        severity: created.canonicalRole === 'ADMIN' || created.canonicalRole === 'HR_STAFF' ? 'Warning' : 'Info',
      })
      .catch(() => {});
    await loadWorkspaceAccess();
    showToast(`Created account for ${created.name} with ${formatRoleLabel(created.role)} access.`);
  };

  const handleUpdateUser = async (userId: string, payload: UpdateManagedUserPayload) => {
    const previous = users.find((u) => u.id === userId);
    const updated = await accessControlRepository.updateUser(userId, payload);
    await auditRepository
      .logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Access Control',
        action: 'Updated User Role & Permissions',
        recordAffectedId: updated.id,
        recordAffectedTitle: `${updated.name} (${updated.email})`,
        previousValue: previous ? `Role: ${previous.role}` : 'Previous',
        newValue: `Role: ${updated.role} (${updated.permissions.length} perms)`,
        severity: 'Warning',
      })
      .catch(() => {});
    await loadWorkspaceAccess();
    if (String(updated.email).toLowerCase() === String(currentUser.email).toLowerCase()) {
      await refreshUser();
    }
    showToast(`Updated access profile for ${updated.name} (${formatRoleLabel(updated.role)}).`);
  };

  const handleToggleUserStatus = async (user: ManagedUserAccount) => {
    const isLastAdmin = user.isActive && normalizeRole(user.role) === 'ADMIN' && activeAdminsCount <= 1;
    if (isLastAdmin) {
      showToast('Cannot suspend the last active System Administrator.', 'error');
      return;
    }
    try {
      const updated = await accessControlRepository.toggleUserStatus(user.id, !user.isActive);
      await loadWorkspaceAccess();
      showToast(
        updated.isActive
          ? `Reactivated workspace access for ${updated.name}.`
          : `Suspended access and revoked active sessions for ${updated.name}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update user status.', 'error');
    }
  };

  const handleApprovePending = async (reg: PendingRegistrationRecord) => {
    setBusyPendingId(reg.id);
    try {
      const role = approvalRoles[reg.id] || 'EMPLOYEE';
      const ent = approvalEntities[reg.id] || entities[0]?.id || undefined;
      const activated = await accessControlRepository.approvePendingRegistration(reg.id, {
        role,
        entityId: ent,
      });
      await loadWorkspaceAccess();
      showToast(`Approved ${reg.name} and activated ${formatRoleLabel(activated.role)} access.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to approve registration.', 'error');
    } finally {
      setBusyPendingId(null);
    }
  };

  const handleRejectPending = async (reg: PendingRegistrationRecord) => {
    const reason = (rejectReasons[reg.id] || '').trim() || 'Registration request declined by Administrator.';
    setBusyPendingId(reg.id);
    try {
      await accessControlRepository.rejectPendingRegistration(reg.id, reason);
      await loadWorkspaceAccess();
      showToast(`Declined pending registration for ${reg.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reject registration.', 'error');
    } finally {
      setBusyPendingId(null);
    }
  };

  const handleCreateInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviteSaving) return;
    setInviteSaving(true);
    try {
      const created = await accessControlRepository.createInvitation({
        email: inviteEmail.trim(),
        role: inviteRole,
        entityId: inviteEntityId || null,
        departmentId: inviteDeptId || null,
        jobTitle: inviteTitle.trim() || null,
        expiresInHours: 72,
      });
      setLatestInvite(created);
      setInviteEmail('');
      setInviteTitle('');
      await loadWorkspaceAccess();
      showToast(`Single-use ${formatRoleLabel(String(created.role))} invitation created for ${created.email}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create invitation.', 'error');
    } finally {
      setInviteSaving(false);
    }
  };

  const handleCopyInviteUrl = async () => {
    if (!latestInvite?.inviteUrl) return;
    try {
      await navigator.clipboard.writeText(latestInvite.inviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {}
  };

  const blueprints = metadata?.roles?.length ? metadata.roles : ROLE_BLUEPRINTS;
  const totalSeats = Math.max(1, users.length);

  return (
    <div className="space-y-6 pb-12" data-testid="access-control-view">
      {/* Live Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-lg flex items-center gap-2.5 text-xs font-medium border max-w-[calc(100vw-3rem)] ${
            toast.tone === 'error'
              ? 'bg-rose-950 text-white border-rose-800'
              : 'bg-[#0B1F3A] text-white border-slate-700'
          }`}
        >
          {toast.tone === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-blue-300 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* 1. Editorial Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200/80">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] mb-1.5">
            <span className="font-semibold uppercase tracking-[0.11em] text-[#174EA6]">
              System Administration · Role-Based Access Control
            </span>
          </div>
          <h1 className="font-editorial text-[30px] sm:text-[36px] font-normal text-slate-900 tracking-[-0.02em] leading-[1.1]">
            Access Control &amp; Privilege Studio
          </h1>
          <p className="text-xs text-slate-500 mt-1.5 max-w-2xl">
            Provision workspace accounts, elevate roles from Normal Employee to Manager, HR Staff, or Full System Admin, and fine-tune granular per-user capabilities.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('approvals')}
            data-testid="open-invitations-tab-btn"
            className="h-9 px-3.5 rounded-lg bg-white border border-slate-200 hover:border-slate-300 hover:bg-[#FAF9F6] text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <Mail className="w-3.5 h-3.5 text-[#174EA6]" />
            <span>Invite / Queue</span>
            {pendingRegistrations.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-800 font-mono text-[10px] font-bold">
                {pendingRegistrations.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => openCreateModal('EMPLOYEE')}
            data-testid="access-add-user-btn"
            className="h-9 px-4 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_2px_6px_rgba(11,31,58,0.18)] transition cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Add User</span>
          </button>
        </div>
      </header>

      {/* 2. Privilege Spectrum Overview Strip */}
      <section className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-editorial text-[18px] font-medium text-slate-900">
              Organization Privilege Spectrum
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any clearance rung below to filter accounts across the elevation ladder.
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
            <span className="px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-slate-200 text-slate-700 font-semibold">
              {users.length} accounts
            </span>
            <span className="px-2.5 py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#174EA6] font-semibold">
              {customOverrideTotal} custom tuned
            </span>
          </div>
        </div>

        {/* Proportional Clearance Distribution Bar */}
        <div
          className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden flex gap-0.5 p-0.5"
          role="img"
          aria-label="Workspace privilege distribution across tiers"
        >
          {TIER_CARDS.map((card) => {
            const count = tierCounts[card.key];
            if (count === 0) return null;
            const pct = (count / totalSeats) * 100;
            return (
              <div
                key={card.key}
                style={{ width: `${Math.max(pct, 5)}%`, backgroundColor: card.barColor }}
                title={`${card.title}: ${count} accounts`}
                className="h-full rounded-full transition-all duration-300"
              />
            );
          })}
        </div>

        {/* 5 Interactive Elevation Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {TIER_CARDS.map((card) => {
            const count = tierCounts[card.key];
            const isSelected = tierFilter === card.key;
            return (
              <button
                key={card.key}
                type="button"
                data-testid={`tier-filter-${card.key}`}
                onClick={() => {
                  setActiveTab('users');
                  setTierFilter((prev) => (prev === card.key ? 'ALL' : card.key));
                }}
                className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-[#0B1F3A] border-[#0B1F3A] text-white shadow-sm'
                    : 'bg-[#FAF9F6]/70 border-slate-200/90 text-slate-800 hover:border-[#174EA6]/45 hover:bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      isSelected ? 'bg-white/15 text-blue-200' : 'bg-white border border-slate-200 text-slate-500'
                    }`}
                  >
                    {card.level}
                  </span>
                  <span
                    className={`font-editorial text-[24px] leading-none tabular-nums ${
                      isSelected ? 'text-white' : 'text-slate-900'
                    }`}
                  >
                    {count}
                  </span>
                </div>
                <div className="mt-2.5 text-xs font-semibold leading-tight">{card.title}</div>
                <div
                  className={`text-[11px] mt-0.5 truncate ${
                    isSelected ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {card.subtitle}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Main Workspace Navigation Tabs */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'users'}
            data-testid="access-tab-users"
            onClick={() => setActiveTab('users')}
            className={`h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'users'
                ? 'bg-[#174EA6] text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Users &amp; Privileges ({users.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'blueprints'}
            data-testid="access-tab-blueprints"
            onClick={() => setActiveTab('blueprints')}
            className={`h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'blueprints'
                ? 'bg-[#174EA6] text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Role Blueprints &amp; Matrix</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'approvals'}
            data-testid="access-tab-approvals"
            onClick={() => setActiveTab('approvals')}
            className={`h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0 ${
              activeTab === 'approvals'
                ? 'bg-[#174EA6] text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            <span>Pending Approvals &amp; Invitations</span>
            {pendingRegistrations.length > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full font-mono text-[10px] font-bold ${
                  activeTab === 'approvals'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {pendingRegistrations.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={() => void loadWorkspaceAccess()}
          className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-300 text-xs font-medium text-slate-600 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Sync</span>
        </button>
      </div>

      {/* Error Recovery Banner */}
      {loadError && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-medium">{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadWorkspaceAccess()}
            className="h-8 px-3 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100/50 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: USERS & PRIVILEGES LEDGER                                  */}
      {/* ================================================================= */}
      {activeTab === 'users' && (
        <section className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] overflow-hidden">
          {/* Toolbar */}
          <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                data-testid="access-users-search"
                placeholder="Search by name, email, staff ID, department..."
                className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900 bg-[#FAF9F6]/60 focus:bg-white focus:border-[#174EA6]"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'all', label: 'All Status' },
                  { id: 'active', label: 'Active' },
                  { id: 'inactive', label: 'Suspended' },
                  { id: 'custom', label: 'Custom Overrides' },
                ] as Array<{ id: StatusFilterKey; label: string }>
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id)}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    statusFilter === pill.id
                      ? 'bg-[#0B1F3A] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80'
                  }`}
                >
                  {pill.label}
                </button>
              ))}

              {tierFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setTierFilter('ALL')}
                  className="h-8 px-2.5 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Tier: {tierFilter}</span>
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* Loading Skeleton */}
          {loading && users.length === 0 ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((row) => (
                <div key={row} className="h-14 rounded-xl bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-2">
              <div className="w-11 h-11 rounded-full bg-[#FAF9F6] border border-slate-200 text-slate-400 flex items-center justify-center mx-auto">
                <Users className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-slate-800">No workspace accounts match these filters</p>
              <p className="text-xs text-slate-500">
                Clear the active search/tier filters or add a new user directly.
              </p>
              <div className="pt-2 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setTierFilter('ALL');
                    setStatusFilter('all');
                  }}
                  className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Reset Filters
                </button>
                <button
                  type="button"
                  onClick={() => openCreateModal('EMPLOYEE')}
                  className="h-8 px-3 rounded-lg bg-[#174EA6] text-white text-xs font-semibold hover:bg-[#0B1F3A] cursor-pointer"
                >
                  + Add User
                </button>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto custom-scrollbar">
              <table className="w-full text-left text-xs min-w-[820px]">
                <thead className="bg-[#FAF9F6] border-b border-slate-200/80 uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">User &amp; Identity</th>
                    <th className="py-3 px-4">Role Tier</th>
                    <th className="py-3 px-4">Entity &amp; Department</th>
                    <th className="py-3 px-4">Capabilities</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUsers.map((user) => {
                    const permCount = user.permissions.length;
                    const permPct = Math.round((permCount / PERMISSION_CATALOG.length) * 100);
                    const grants = user.customPermissions?.grant?.length || 0;
                    const revokes = user.customPermissions?.revoke?.length || 0;
                    const isSelf =
                      String(user.email).toLowerCase() === String(currentUser.email).toLowerCase();

                    return (
                      <tr
                        key={user.id}
                        data-testid={`access-user-row-${user.email}`}
                        className="hover:bg-[#FAF9F6]/80 transition-colors"
                      >
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-9 h-9 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 border ${
                                user.canonicalRole === 'ADMIN'
                                  ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                                  : user.canonicalRole === 'HR_STAFF'
                                    ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {getInitials(user.name)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-semibold text-slate-900 truncate">
                                  {user.name}
                                </span>
                                {isSelf && (
                                  <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                    You
                                  </span>
                                )}
                                {user.staffId && (
                                  <span className="font-mono text-[10px] text-slate-500">
                                    {user.staffId}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                {user.email}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${getTierBadgeStyle(
                              user.canonicalRole
                            )}`}
                          >
                            {formatRoleLabel(user.role)}
                          </span>
                          <div className="text-[10px] text-slate-400 font-mono mt-1">
                            {user.role}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-medium text-slate-800 truncate max-w-[200px]">
                            {user.departmentName || 'General'}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[200px]">
                            {user.entityName || 'Citadel Group'} · {user.jobTitle || 'Staff'}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="w-36 space-y-1">
                            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                              <span className="font-semibold text-slate-800">
                                {permCount}/{PERMISSION_CATALOG.length}
                              </span>
                              {(grants > 0 || revokes > 0) && (
                                <span className="text-[10px] font-semibold text-[#174EA6]">
                                  {grants > 0 ? `+${grants}` : ''}
                                  {grants > 0 && revokes > 0 ? ' ' : ''}
                                  {revokes > 0 ? `−${revokes}` : ''}
                                </span>
                              )}
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[#174EA6]"
                                style={{ width: `${permPct}%` }}
                              />
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          {user.isActive ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Active
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                              Suspended
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`edit-access-btn-${user.email}`}
                              onClick={() => openEditModal(user)}
                              className="h-8 px-3 rounded-lg bg-[#EFF6FF] hover:bg-[#174EA6] text-[#174EA6] hover:text-white border border-[#BFDBFE] hover:border-[#174EA6] text-[11px] font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
                            >
                              <Sliders className="w-3 h-3" />
                              <span>Edit Access</span>
                            </button>

                            <button
                              type="button"
                              data-testid={`toggle-status-btn-${user.email}`}
                              onClick={() => void handleToggleUserStatus(user)}
                              title={user.isActive ? 'Suspend account' : 'Reactivate account'}
                              className={`h-8 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer ${
                                user.isActive
                                  ? 'bg-white border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200'
                                  : 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                              }`}
                            >
                              {user.isActive ? (
                                <>
                                  <UserX className="w-3 h-3" />
                                  <span className="hidden sm:inline">Suspend</span>
                                </>
                              ) : (
                                <>
                                  <UserCheck className="w-3 h-3" />
                                  <span className="hidden sm:inline">Activate</span>
                                </>
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ================================================================= */}
      {/* TAB 2: ROLE BLUEPRINTS & CAPABILITY MATRIX                        */}
      {/* ================================================================= */}
      {activeTab === 'blueprints' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {blueprints.map((bp) => {
              const roleUsersCount = users.filter(
                (u) => u.role.toUpperCase() === bp.role.toUpperCase()
              ).length;
              const unlockedModules = getEffectiveModulesForRoleAndPermissions(bp.role);
              return (
                <div
                  key={bp.role}
                  className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded-full border ${getTierBadgeStyle(
                          bp.canonicalRole
                        )}`}
                      >
                        L{bp.tierLevel} · {bp.role}
                      </span>
                      <span className="font-mono text-xs font-semibold text-slate-600 tabular-nums">
                        {roleUsersCount} {roleUsersCount === 1 ? 'user' : 'users'}
                      </span>
                    </div>

                    <div>
                      <h3 className="font-editorial text-[19px] font-medium text-slate-900">
                        {bp.title}
                      </h3>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">{bp.summary}</p>
                    </div>

                    <div className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-2 text-[11px]">
                      <div>
                        <span className="text-slate-400 block">Scope</span>
                        <span className="font-semibold text-slate-800">{bp.scope}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-400 block">Baseline Power</span>
                        <span className="font-mono font-semibold text-[#174EA6] tabular-nums">
                          {bp.defaultPermissions.length} perms · {unlockedModules.length} modules
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => openCreateModal(bp.role)}
                    className="h-9 w-full rounded-lg bg-[#FAF9F6] hover:bg-[#0B1F3A] text-[#0B1F3A] hover:text-white border border-slate-200 hover:border-[#0B1F3A] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add {bp.shortLabel} Account</span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Complete Capability Comparison Matrix */}
          <section className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h3 className="font-editorial text-[18px] font-medium text-slate-900">
                  Cross-Tier Permission Matrix
                </h3>
                <p className="text-xs text-slate-500">
                  Baseline capabilities inherited by each role tier before individual user overrides.
                </p>
              </div>
              <span className="font-mono text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-slate-200 text-slate-700">
                {PERMISSION_CATALOG.length} capabilities
              </span>
            </div>

            <div className="overflow-x-auto custom-scrollbar">
              <table className="w-full text-left text-xs min-w-[720px]">
                <thead className="bg-[#0B1F3A] text-white text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Capability</th>
                    <th className="py-3 px-3 text-center">Viewer</th>
                    <th className="py-3 px-3 text-center">Employee</th>
                    <th className="py-3 px-3 text-center">Manager / Head</th>
                    <th className="py-3 px-3 text-center">HR Staff</th>
                    <th className="py-3 px-3 text-center">Full Admin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {PERMISSION_CATALOG.map((perm) => {
                    const columns = ['VIEWER', 'EMPLOYEE', 'MANAGER', 'HR_STAFF', 'ADMIN'] as const;
                    return (
                      <tr key={perm.key} className="hover:bg-[#FAF9F6]/70">
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900">{perm.label}</div>
                          <div className="text-[11px] text-slate-500">{perm.category}</div>
                        </td>
                        {columns.map((col) => {
                          const hasPerm = getDefaultPermissionsForRole(col).includes(perm.key);
                          return (
                            <td key={col} className="py-2.5 px-3 text-center">
                              {hasPerm ? (
                                <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]">
                                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                </span>
                              ) : (
                                <span className="text-slate-300 font-mono">—</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: PENDING APPROVALS & WORKSPACE INVITATIONS                  */}
      {/* ================================================================= */}
      {activeTab === 'approvals' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Pending Self-Registration Approvals Queue */}
          <section className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h3 className="font-editorial text-[18px] font-medium text-slate-900">
                  Pending Workspace Registrations
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Review external or unverified signup requests before granting login access and provisioning an Employee record.
                </p>
              </div>
              <span className="font-mono text-xs font-semibold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 tabular-nums">
                {pendingRegistrations.length} waiting
              </span>
            </div>

            {pendingRegistrations.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <div className="w-10 h-10 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <p className="text-sm font-semibold text-slate-800">All registration requests reviewed</p>
                <p className="text-xs text-slate-500">
                  There are no pending external workspace signups awaiting verification.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendingRegistrations.map((reg) => {
                  const selectedRole = approvalRoles[reg.id] || 'EMPLOYEE';
                  const selectedEntity = approvalEntities[reg.id] || entities[0]?.id || '';
                  const isBusy = busyPendingId === reg.id;

                  return (
                    <div
                      key={reg.id}
                      data-testid={`pending-registration-${reg.email}`}
                      className="p-4 sm:p-5 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold text-slate-900 truncate">{reg.name}</h4>
                          <p className="text-xs text-slate-500 truncate">{reg.email}</p>
                        </div>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          {reg.requestedAt
                            ? new Date(reg.requestedAt).toLocaleDateString('en-GB', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })
                            : 'Pending'}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Assign Role on Approval
                          </label>
                          <select
                            value={selectedRole}
                            onChange={(e) =>
                              setApprovalRoles((prev) => ({
                                ...prev,
                                [reg.id]: e.target.value as AssignableUserRole,
                              }))
                            }
                            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-slate-800"
                          >
                            <option value="EMPLOYEE">Normal Employee</option>
                            <option value="VIEWER">Read-Only Viewer</option>
                            <option value="MANAGER">Line Manager</option>
                            <option value="DEPARTMENT_HEAD">Department Head</option>
                            <option value="BUSINESS_HEAD">Business Head</option>
                            <option value="HR_STAFF">HR / PCCM Staff</option>
                            <option value="ADMIN">System Admin</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Target Citadel Entity
                          </label>
                          <select
                            value={selectedEntity}
                            onChange={(e) =>
                              setApprovalEntities((prev) => ({
                                ...prev,
                                [reg.id]: e.target.value,
                              }))
                            }
                            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-slate-800"
                          >
                            {entities.map((ent) => (
                              <option key={ent.id} value={ent.id}>
                                {ent.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                        <input
                          type="text"
                          placeholder="Optional decline reason..."
                          value={rejectReasons[reg.id] || ''}
                          onChange={(e) =>
                            setRejectReasons((prev) => ({ ...prev, [reg.id]: e.target.value }))
                          }
                          className="flex-1 h-8 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-800 bg-[#FAF9F6]/70 focus:bg-white"
                        />
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`reject-pending-${reg.email}`}
                            onClick={() => void handleRejectPending(reg)}
                            className="h-8 px-3 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Decline
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`approve-pending-${reg.email}`}
                            onClick={() => void handleApprovePending(reg)}
                            className="h-8 px-3.5 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Approve &amp; Activate
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Single-Use Workspace Invitation Issuer */}
          <section className="lg:col-span-5 bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-4">
            <div className="pb-3 border-b border-slate-100">
              <h3 className="font-editorial text-[18px] font-medium text-slate-900">
                Issue Single-Use Invitation
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Generate a 72-hour invite link that pre-assigns the recipient’s role and department on signup.
              </p>
            </div>

            <form onSubmit={handleCreateInvitation} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Recipient Email <span className="text-rose-500">*</span>
                </label>
                <input
                  type="email"
                  required
                  data-testid="invite-email-input"
                  placeholder="new.hire@citadel.ng"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Assigned Role</label>
                  <select
                    data-testid="invite-role-select"
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as AssignableUserRole)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="EMPLOYEE">Normal Employee</option>
                    <option value="VIEWER">Read-Only Viewer</option>
                    <option value="MANAGER">Line Manager</option>
                    <option value="DEPARTMENT_HEAD">Department Head</option>
                    <option value="BUSINESS_HEAD">Business Head</option>
                    <option value="HR_STAFF">HR / PCCM Staff</option>
                    <option value="ADMIN">System Admin</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Job Title</label>
                  <input
                    type="text"
                    placeholder="e.g. Finance Officer"
                    value={inviteTitle}
                    onChange={(e) => setInviteTitle(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Entity</label>
                  <select
                    value={inviteEntityId}
                    onChange={(e) => setInviteEntityId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    {entities.map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        {ent.shortCode} · {ent.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department</label>
                  <select
                    value={inviteDeptId}
                    onChange={(e) => setInviteDeptId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    <option value="">Default Department</option>
                    {inviteEntityDepartments.map((dept) => (
                      <option key={dept.id} value={dept.id}>
                        {dept.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={inviteSaving}
                data-testid="create-invitation-btn"
                className="h-9 w-full rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{inviteSaving ? 'Issuing Link...' : 'Generate Invitation Link'}</span>
              </button>
            </form>

            {latestInvite?.inviteUrl && (
              <div
                data-testid="latest-invitation-banner"
                className="p-3.5 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0B1F3A]">
                    Invitation ready for {latestInvite.email}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyInviteUrl()}
                    className="h-7 px-2.5 rounded-md bg-white border border-[#BFDBFE] text-[#174EA6] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedInvite ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedInvite ? 'Copied' : 'Copy Link'}</span>
                  </button>
                </div>
                <p className="font-mono text-[11px] text-slate-700 break-all bg-white/80 p-2 rounded-lg border border-[#BFDBFE]/70">
                  {latestInvite.inviteUrl}
                </p>
              </div>
            )}

            {/* Recent Invitations List */}
            {invitations.length > 0 && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-[0.09em] text-slate-400">
                  Recent Invitations ({invitations.length})
                </span>
                <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto custom-scrollbar">
                  {invitations.slice(0, 8).map((inv) => (
                    <div key={inv.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-medium text-slate-800 block truncate">{inv.email}</span>
                        <span className="text-[10px] font-mono text-slate-500">{inv.role}</span>
                      </div>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${
                          inv.status === 'accepted'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : inv.status === 'expired'
                              ? 'bg-slate-100 text-slate-500 border-slate-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {inv.status || 'pending'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Shared Create / Edit User & Permission Modal */}
      {editorOpen && (
        <UserAccessEditorModal
          isOpen={editorOpen}
          mode={editorMode}
          initialUser={editingUser}
          defaultRole={editorDefaultRole}
          isLastActiveAdmin={
            Boolean(editingUser) &&
            editingUser!.isActive &&
            normalizeRole(editingUser!.role) === 'ADMIN' &&
            activeAdminsCount <= 1
          }
          onClose={() => setEditorOpen(false)}
          onSubmitCreate={handleCreateUser}
          onSubmitUpdate={handleUpdateUser}
        />
      )}
    </div>
  );
};

export default AccessControlView;
