import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  ArrowUpRight,
  KeyRound,
  Plus,
  Search,
  ShieldCheck,
  Sliders,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  AssignableUserRole,
  CreateManagedUserPayload,
  ManagedUserAccount,
  PendingRegistrationRecord,
  UpdateManagedUserPayload,
} from '../../../types';
import { accessControlRepository, auditRepository } from '../../../services';
import { useAuth } from '../../../context/AuthContext';
import { useRealtimeTable } from '../../../hooks/useRealtimeTable';
import { PERMISSION_CATALOG, normalizeRole } from '../../../utils/rbac';
import { NavModule } from '../../layout/Sidebar';
import { UserAccessEditorModal } from '../../access/UserAccessEditorModal';

interface AdminAccessObservatoryProps {
  onNavigate: (module: NavModule) => void;
  onToast?: (message: string) => void;
}

type ObservatoryTier = 'ALL' | 'EMPLOYEE' | 'MANAGER' | 'HR_STAFF' | 'ADMIN' | 'VIEWER';

const LADDER_STAGES: Array<{
  key: Exclude<ObservatoryTier, 'ALL' | 'VIEWER'>;
  level: string;
  label: string;
  shortDesc: string;
  presetRole: AssignableUserRole;
  depthPct: number;
  barColor: string;
}> = [
  {
    key: 'EMPLOYEE',
    level: 'L1',
    label: 'Normal Employee',
    shortDesc: 'Self-service, leave, payslips & tasks',
    presetRole: 'EMPLOYEE',
    depthPct: 28,
    barColor: '#64748B',
  },
  {
    key: 'MANAGER',
    level: 'L2',
    label: 'Manager & Heads',
    shortDesc: 'Stage 1 approvals, appraisals & team',
    presetRole: 'MANAGER',
    depthPct: 56,
    barColor: '#2563EB',
  },
  {
    key: 'HR_STAFF',
    level: 'L3',
    label: 'HR / PCCM Staff',
    shortDesc: 'All entities, payroll & Stage 2 HR',
    presetRole: 'HR_STAFF',
    depthPct: 80,
    barColor: '#174EA6',
  },
  {
    key: 'ADMIN',
    level: 'L4',
    label: 'Admin Full Access',
    shortDesc: 'Platform settings, audit & user RBAC',
    presetRole: 'ADMIN',
    depthPct: 100,
    barColor: '#0B1F3A',
  },
];

function getInitials(name: string): string {
  const parts = (name || '')
    .replace(/^(Dr\.|Mrs\.|Mr\.|Ms\.|Engr\.|Pastor|Prof\.)\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return (name || 'ST').slice(0, 2).toUpperCase();
}

function formatRolePill(role: string): string {
  switch (role.toUpperCase()) {
    case 'ADMIN':
    case 'SYSTEM_ADMIN':
    case 'SUPER_ADMIN':
      return 'Full Admin';
    case 'HR_STAFF':
    case 'PCCM_SUPER_ADMIN':
      return 'HR Staff';
    case 'BUSINESS_HEAD':
      return 'Business Head';
    case 'DEPARTMENT_HEAD':
      return 'Dept Head';
    case 'MANAGER':
      return 'Manager';
    case 'VIEWER':
    case 'AUDITOR':
      return 'Viewer';
    default:
      return 'Employee';
  }
}

export const AdminAccessObservatory: React.FC<AdminAccessObservatoryProps> = ({
  onNavigate,
  onToast,
}) => {
  const { currentUser, currentRole, refreshUser } = useAuth();
  const [users, setUsers] = useState<ManagedUserAccount[]>([]);
  const [pending, setPending] = useState<PendingRegistrationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedTier, setSelectedTier] = useState<ObservatoryTier>('ALL');
  const [search, setSearch] = useState('');

  // Modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('create');
  const [editingUser, setEditingUser] = useState<ManagedUserAccount | null>(null);
  const [defaultRole, setDefaultRole] = useState<AssignableUserRole>('EMPLOYEE');

  const loadData = useCallback(async () => {
    try {
      const [usersList, pendingList] = await Promise.all([
        accessControlRepository.getUsers(),
        accessControlRepository.getPendingRegistrations().catch(() => [] as PendingRegistrationRecord[]),
      ]);
      setUsers(usersList);
      setPending(pendingList);
    } catch (err) {
      console.error('Failed to load Admin Access Observatory:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeTable('users', () => {
    void loadData();
  });

  const tierCounts = useMemo(() => {
    const counts = { VIEWER: 0, EMPLOYEE: 0, MANAGER: 0, HR_STAFF: 0, ADMIN: 0 };
    for (const u of users) {
      const canonical = normalizeRole(u.role) || 'EMPLOYEE';
      counts[canonical]++;
    }
    return counts;
  }, [users]);

  const activeAdminsCount = useMemo(
    () => users.filter((u) => u.isActive && normalizeRole(u.role) === 'ADMIN').length,
    [users]
  );

  const customTunedCount = useMemo(
    () =>
      users.filter(
        (u) =>
          (u.customPermissions?.grant?.length || 0) > 0 ||
          (u.customPermissions?.revoke?.length || 0) > 0
      ).length,
    [users]
  );

  const visibleRoster = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users
      .filter((u) => {
        if (selectedTier !== 'ALL' && (normalizeRole(u.role) || 'EMPLOYEE') !== selectedTier) {
          return false;
        }
        if (!q) return true;
        return (
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          (u.staffId || '').toLowerCase().includes(q) ||
          (u.departmentName || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 6);
  }, [users, selectedTier, search]);

  const openAddUser = (preset: AssignableUserRole = 'EMPLOYEE') => {
    setEditorMode('create');
    setEditingUser(null);
    setDefaultRole(preset);
    setEditorOpen(true);
  };

  const openEditUser = (user: ManagedUserAccount) => {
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
        action: 'Created Workspace User (Dashboard)',
        recordAffectedId: created.id,
        recordAffectedTitle: `${created.name} (${created.email})`,
        previousValue: 'None',
        newValue: `Role: ${created.role}`,
        severity: created.canonicalRole === 'ADMIN' || created.canonicalRole === 'HR_STAFF' ? 'Warning' : 'Info',
      })
      .catch(() => {});
    await loadData();
    onToast?.(`Provisioned ${created.name} as ${formatRolePill(created.role)}.`);
  };

  const handleUpdateUser = async (userId: string, payload: UpdateManagedUserPayload) => {
    const updated = await accessControlRepository.updateUser(userId, payload);
    await auditRepository
      .logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Access Control',
        action: 'Updated User Role & Permissions (Dashboard)',
        recordAffectedId: updated.id,
        recordAffectedTitle: `${updated.name} (${updated.email})`,
        previousValue: editingUser ? `Role: ${editingUser.role}` : 'Updated',
        newValue: `Role: ${updated.role} (${updated.permissions.length} perms)`,
        severity: 'Warning',
      })
      .catch(() => {});
    await loadData();
    if (String(updated.email).toLowerCase() === String(currentUser.email).toLowerCase()) {
      await refreshUser();
    }
    onToast?.(`Saved ${formatRolePill(updated.role)} clearance for ${updated.name}.`);
  };

  const totalSeats = Math.max(1, users.length);

  return (
    <>
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        aria-labelledby="heading-access-observatory"
        data-testid="admin-access-observatory"
        className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_12px_rgba(11,31,58,0.05)] overflow-hidden"
      >
        {/* Top Architectural Masthead Bar */}
        <div className="bg-[#0B1F3A] text-white px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5 text-blue-200" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="heading-access-observatory"
                  className="text-[18px] font-semibold text-white leading-tight tracking-[-0.015em]"
                >
                  Role &amp; Permission Observatory
                </h2>
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/12 border border-white/20 text-blue-100 tabular-nums">
                  {users.length} seats · {customTunedCount} tuned
                </span>
                {pending.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('access-control')}
                    className="font-mono text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/40 text-amber-100 hover:bg-amber-400/30 transition cursor-pointer"
                  >
                    {pending.length} pending approval
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                Elevate clearance from Normal Employee to Manager, HR Staff, or Full Admin — or provision new users directly.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              data-testid="dashboard-add-user-access-btn"
              onClick={() => openAddUser('EMPLOYEE')}
              className="h-9 px-3.5 rounded-lg bg-[#174EA6] hover:bg-blue-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 border border-blue-400/30 shadow-xs transition cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add User</span>
            </button>

            <button
              type="button"
              data-testid="dashboard-open-access-studio-btn"
              onClick={() => onNavigate('access-control')}
              className="h-9 px-3.5 rounded-lg bg-white/10 hover:bg-white/18 text-white text-xs font-semibold inline-flex items-center gap-1.5 border border-white/15 transition cursor-pointer"
            >
              <span>Full Studio</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Main 12-Col Interactive Split Body */}
        <div className="p-5 grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* LEFT: 4-Rung Elevation Spectrum Ladder (5 cols) */}
          <div className="xl:col-span-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400">
                Privilege Elevation Spectrum
              </span>
              {tierCounts.VIEWER > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedTier((prev) => (prev === 'VIEWER' ? 'ALL' : 'VIEWER'))}
                  className={`text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full border transition cursor-pointer ${
                    selectedTier === 'VIEWER'
                      ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                      : 'bg-[#FAF9F6] text-slate-600 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  L0 Viewers: {tierCounts.VIEWER}
                </button>
              )}
            </div>

            {/* Proportional Spectrum Strip */}
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden flex gap-0.5 p-0.5">
              {LADDER_STAGES.map((stage) => {
                const count = tierCounts[stage.key];
                if (count === 0) return null;
                return (
                  <div
                    key={stage.key}
                    style={{
                      width: `${Math.max((count / totalSeats) * 100, 6)}%`,
                      backgroundColor: stage.barColor,
                    }}
                    className="h-full rounded-full transition-all duration-300"
                    title={`${stage.label}: ${count}`}
                  />
                );
              })}
            </div>

            {/* Stepped Interactive Ladder Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {LADDER_STAGES.map((stage) => {
                const count = tierCounts[stage.key];
                const isSelected = selectedTier === stage.key;
                return (
                  <div
                    key={stage.key}
                    className={`rounded-xl border p-3 transition-all flex flex-col justify-between gap-2.5 ${
                      isSelected
                        ? 'bg-[#EFF6FF] border-[#174EA6] shadow-2xs'
                        : 'bg-[#FAF9F6]/80 border-slate-200/90 hover:border-slate-300 hover:bg-white'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`observatory-tier-${stage.key}`}
                      onClick={() =>
                        setSelectedTier((prev) => (prev === stage.key ? 'ALL' : stage.key))
                      }
                      className="text-left w-full cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                            isSelected
                              ? 'bg-[#174EA6] text-white'
                              : 'bg-white text-slate-600 border border-slate-200'
                          }`}
                        >
                          {stage.level}
                        </span>
                        <span className="text-[22px] font-bold leading-none text-slate-900 tabular-nums">
                          {count}
                        </span>
                      </div>
                      <div className="mt-2 text-xs font-semibold text-slate-900">{stage.label}</div>
                      <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                        {stage.shortDesc}
                      </p>
                    </button>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                      <div className="flex-1 h-1 rounded-full bg-slate-200/80 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${stage.depthPct}%`, backgroundColor: stage.barColor }}
                        />
                      </div>
                      <button
                        type="button"
                        data-testid={`observatory-quick-add-${stage.key}`}
                        onClick={() => openAddUser(stage.presetRole)}
                        title={`Add new ${stage.label}`}
                        className="text-[10px] font-semibold text-[#174EA6] hover:text-[#0B1F3A] inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* RIGHT: Live Quick-Edit User Clearance Roster (7 cols) */}
          <div className="xl:col-span-7 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  data-testid="observatory-search-input"
                  placeholder="Filter staff to elevate role or tune permissions..."
                  className="w-full h-8 pl-8 pr-3 rounded-lg border border-slate-200 bg-[#FAF9F6]/70 focus:bg-white text-xs text-slate-900 focus:border-[#174EA6]"
                />
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {selectedTier !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setSelectedTier('ALL')}
                    className="h-8 px-2.5 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] text-[11px] font-semibold cursor-pointer"
                  >
                    Showing {selectedTier} · Clear
                  </button>
                )}
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {visibleRoster.length} of {users.length}
                </span>
              </div>
            </div>

            {loading ? (
              <div className="space-y-2">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-12 rounded-xl bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : visibleRoster.length === 0 ? (
              <div className="p-8 rounded-xl border border-slate-200/80 bg-[#FAF9F6] text-center space-y-1.5">
                <p className="text-xs font-semibold text-slate-800">
                  No users found in this clearance filter
                </p>
                <p className="text-[11px] text-slate-500">
                  Add a user into this tier or reset the filter to inspect all accounts.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200/90 overflow-hidden bg-white">
                {visibleRoster.map((u) => {
                  const grants = u.customPermissions?.grant?.length || 0;
                  const revokes = u.customPermissions?.revoke?.length || 0;
                  return (
                    <div
                      key={u.id}
                      data-testid={`observatory-user-row-${u.email}`}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAF9F6]/90 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-semibold shrink-0 border ${
                            u.canonicalRole === 'ADMIN'
                              ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                              : u.canonicalRole === 'HR_STAFF'
                                ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                                : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {getInitials(u.name)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {u.name}
                            </span>
                            {!u.isActive && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-rose-50 text-rose-700 border border-rose-200">
                                Suspended
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {u.email} · {u.departmentName || 'Citadel'}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <div className="hidden sm:flex flex-col items-end">
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                              u.canonicalRole === 'ADMIN'
                                ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                                : u.canonicalRole === 'HR_STAFF'
                                  ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                                  : u.canonicalRole === 'MANAGER'
                                    ? 'bg-slate-100 text-slate-800 border-slate-300'
                                    : 'bg-white text-slate-600 border-slate-200'
                            }`}
                          >
                            {formatRolePill(u.role)}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400 mt-0.5 tabular-nums">
                            {u.permissions.length}/{PERMISSION_CATALOG.length}
                            {(grants > 0 || revokes > 0) && (
                              <span className="text-[#174EA6] font-semibold ml-1">
                                ({grants > 0 ? `+${grants}` : ''}
                                {grants > 0 && revokes > 0 ? '/' : ''}
                                {revokes > 0 ? `−${revokes}` : ''})
                              </span>
                            )}
                          </span>
                        </div>

                        <button
                          type="button"
                          data-testid={`observatory-edit-btn-${u.email}`}
                          onClick={() => openEditUser(u)}
                          className="h-7 px-2.5 rounded-lg bg-white hover:bg-[#0B1F3A] text-[#0B1F3A] hover:text-white border border-slate-200 hover:border-[#0B1F3A] text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <Sliders className="w-3 h-3" />
                          <span>Edit Access</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between pt-0.5 text-[11px]">
              <span className="text-slate-500">
                Changes sync immediately with Citadel RBAC &amp; Audit Trail.
              </span>
              <button
                type="button"
                onClick={() => onNavigate('access-control')}
                className="font-semibold text-[#174EA6] hover:text-[#0B1F3A] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Manage all {users.length} accounts &amp; matrix</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      </motion.section>

      {editorOpen && (
        <UserAccessEditorModal
          isOpen={editorOpen}
          mode={editorMode}
          initialUser={editingUser}
          defaultRole={defaultRole}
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
    </>
  );
};

export default AdminAccessObservatory;
