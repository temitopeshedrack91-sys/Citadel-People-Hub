import React, { useState, useEffect, useMemo } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  Building2,
  Cake,
  Calendar,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  KeyRound,
  MessageSquare,
  Paperclip,
  Plus,
  ShieldCheck,
  StickyNote,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { isBusinessHeadUser, isHrOrAdminUser, isManagerUser, normalizeRole } from '../../utils/rbac';
import { NavModule } from '../layout/Sidebar';
import {
  employeeRepository,
  leaveRepository,
  attendanceRepository,
  organizationRepository,
} from '../../services';
import {
  Employee,
  LeaveRequest,
  AttendanceRecord,
  CitadelEntity,
  LeaveBalanceRecord,
} from '../../types';
import { StatusPill } from '../common/StatusPill';
import { ProgressRing } from '../common/ProgressRing';
import { ScheduleCalendar } from '../common/ScheduleCalendar';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { EmployeeDashboard } from './dashboard/EmployeeDashboard';
import { DepartmentHeadDashboard } from './dashboard/DepartmentHeadDashboard';
import { BusinessHeadDashboard } from './dashboard/BusinessHeadDashboard';
import { AdminAccessObservatory } from './dashboard/AdminAccessObservatory';
import {
  buildNoteAvatars,
  createTeamNote,
  fetchTeamNotes,
  loadTeamNotes,
  type TeamNoteItem as TeamNote,
} from '../../services/teamNotesStore';

interface DashboardViewProps {
  onNavigate: (module: NavModule) => void;
  onOpenLeaveModal: () => void;
  onOpenAddEmployee: () => void;
}

const ENTITY_BAR_COLORS = ['#0B1F3A', '#174EA6', '#64748B'];
const EXECUTIVE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const formatEntityLabel = (ent: CitadelEntity): string => {
  const name = (ent.name || '').trim();
  const code = (ent.shortCode || '').trim();
  if (!code) return name;
  if (name.toLowerCase().includes(`(${code.toLowerCase()})`)) return name;
  return `${name} (${code})`;
};

// Restrained Neutral Monogram Avatar (Classic Institutional Style)
const MonogramAvatar: React.FC<{
  initials: string;
  name: string;
  sizeClass?: string;
  tone?: 'neutral' | 'accent';
}> = ({ initials, name, sizeClass = 'w-7 h-7 text-[10px]', tone = 'neutral' }) => (
  <div
    title={name}
    className={`${sizeClass} rounded-full flex items-center justify-center font-semibold select-none shrink-0 ring-2 ring-white border ${tone === 'accent'
      ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
      : 'bg-slate-100 text-slate-700 border-slate-200'
      }`}
  >
    {initials}
  </div>
);

export const DashboardView: React.FC<DashboardViewProps> = ({
  onNavigate,
  onOpenLeaveModal,
  onOpenAddEmployee,
}) => {
  const { currentUser, isAuthenticated } = useAuth();
  const hasActiveStaffIdentity = isAuthenticated || Boolean(currentUser?.staffId);

  if (hasActiveStaffIdentity && isBusinessHeadUser(currentUser)) {
    return <BusinessHeadDashboard onNavigate={onNavigate} onOpenLeaveModal={onOpenLeaveModal} />;
  }

  if (hasActiveStaffIdentity && isManagerUser(currentUser)) {
    return <DepartmentHeadDashboard onNavigate={onNavigate} onOpenLeaveModal={onOpenLeaveModal} />;
  }

  if (hasActiveStaffIdentity && !isHrOrAdminUser(currentUser)) {
    return <EmployeeDashboard onNavigate={onNavigate} onOpenLeaveModal={onOpenLeaveModal} />;
  }

  return (
    <HrAdminDashboardContent
      onNavigate={onNavigate}
      onOpenLeaveModal={onOpenLeaveModal}
      onOpenAddEmployee={onOpenAddEmployee}
    />
  );
};

const HrAdminDashboardContent: React.FC<DashboardViewProps> = ({
  onNavigate,
  onOpenLeaveModal,
  onOpenAddEmployee,
}) => {
  const { currentUser, selectedEntityFilter } = useAuth();

  // Repository live data
  const [liveEmployees, setLiveEmployees] = useState<Employee[]>([]);
  const [liveEntities, setLiveEntities] = useState<CitadelEntity[]>([]);
  const [liveLeaves, setLiveLeaves] = useState<LeaveRequest[]>([]);
  const [liveBalances, setLiveBalances] = useState<LeaveBalanceRecord[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceRecord[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);

  // Interactive UI states
  const [isQuickActionsOpen, setIsQuickActionsOpen] = useState(false);
  const [isAddNoteModalOpen, setIsAddNoteModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Resolved actions, birthdays & weekly chart state
  const [resolvedActions, setResolvedActions] = useState<Record<string, boolean>>({});
  const [wishedBirthday, setWishedBirthday] = useState<Record<string, boolean>>({});
  const [activeAttendanceDay, setActiveAttendanceDay] = useState<'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri'>('Wed');

  // New Note Form State
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteCategory, setNewNoteCategory] = useState<'Incoming' | 'Ongoing' | 'In Progress'>('Incoming');
  const [newNoteDesc, setNewNoteDesc] = useState('');
  const [newNoteCollab, setNewNoteCollab] = useState('Sussan Afuwape, Blessing Okafor');
  const [noteFormError, setNoteFormError] = useState<string | null>(null);
  const [isSavingNote, setIsSavingNote] = useState(false);

  // Shared persistent Team Notes synchronized with TeamNotesView & /team-notes API
  const [teamNotes, setTeamNotes] = useState<TeamNote[]>(() => loadTeamNotes());

  const refreshTeamNotes = React.useCallback(async () => {
    try {
      const latest = await fetchTeamNotes();
      setTeamNotes(latest);
    } catch (err) {
      console.error('Failed to load team notes:', err);
    }
  }, []);

  useEffect(() => {
    void refreshTeamNotes();
    const syncNotes = () => {
      void refreshTeamNotes();
    };
    window.addEventListener('citadel:team-notes-updated', syncNotes);
    return () => window.removeEventListener('citadel:team-notes-updated', syncNotes);
  }, [refreshTeamNotes]);

  useRealtimeTable('team_notes', () => {
    void refreshTeamNotes();
  });

  // Load repositories & subscribe to realtime updates
  const loadDashboardData = React.useCallback(async () => {
    try {
      const [emp, ents, lvs, bals, att] = await Promise.all([
        employeeRepository.getAll({
          entityId: selectedEntityFilter === 'all' ? undefined : selectedEntityFilter,
        }),
        organizationRepository.getEntities().catch(() => [] as CitadelEntity[]),
        leaveRepository.getAll(),
        leaveRepository.getBalances().catch(() => [] as LeaveBalanceRecord[]),
        attendanceRepository.getRecentLogs().catch(() => [] as AttendanceRecord[]),
      ]);
      setLiveEmployees(emp);
      setLiveEntities(ents);
      setLiveLeaves(lvs);
      setLiveBalances(bals);
      setAttendanceLogs(att);
      setHasLoadedOnce(true);
    } catch (err) {
      console.error('Failed to load dashboard data:', err);
    }
  }, [selectedEntityFilter]);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  useRealtimeTable('employees', () => {
    void loadDashboardData();
  });

  useRealtimeTable('leave_requests', () => {
    void loadDashboardData();
  });

  useRealtimeTable('leave_balances', () => {
    void loadDashboardData();
  });

  // Dynamic Greeting
  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good Morning';
    if (hour < 17) return 'Good Afternoon';
    return 'Good Evening';
  }, []);

  const greetingName = useMemo(() => {
    if (!currentUser?.name) return 'Team';
    const parts = currentUser.name.trim().split(/\s+/);
    const titles = [
      'Dr.',
      'Dr',
      'Prof.',
      'Prof',
      'Pastor',
      'Rev.',
      'Rev',
      'Mr.',
      'Mr',
      'Mrs.',
      'Mrs',
      'Ms.',
      'Ms',
      'Engr.',
      'Engr',
    ];
    if (titles.includes(parts[0]) && parts.length > 1) {
      return `${parts[0]} ${parts[1]}`;
    }
    return parts[0] || 'Team';
  }, [currentUser?.name]);

  // Summary Metrics
  const totalEmployeesDisplay = liveEmployees.length > 0 ? liveEmployees.length : 0;
  const activeStaffDisplay = liveEmployees.filter(
    (e) => e.status === 'Active' || e.status === 'Confirmed' || e.status === 'Probation'
  ).length;
  const attendanceRateDisplay = useMemo(() => {
    if (attendanceLogs.length === 0) {
      return activeStaffDisplay > 0 ? '100%' : '—';
    }
    const presentOrLate = attendanceLogs.filter(
      (r) => r.status === 'Present' || r.status === 'Late'
    ).length;
    const pct = Math.min(100, Math.round((presentOrLate / attendanceLogs.length) * 1000) / 10);
    return `${pct}%`;
  }, [attendanceLogs, activeStaffDisplay]);

  const attendanceLateCount = useMemo(
    () => attendanceLogs.filter((r) => r.status === 'Late').length,
    [attendanceLogs]
  );

  const newHiresCount = useMemo(
    () => liveEmployees.filter((e) => e.status === 'Probation').length,
    [liveEmployees]
  );

  // Active Projects
  const activeProjects = [
    {
      id: 'proj-1',
      title: 'HRIS Biometric & Payroll Integration',
      subtitle: 'Define and manage secure connections for payroll and ZKTeco biometrics.',
      dueDate: 'Mon, Feb 4',
      priority: 'High' as const,
      progress: 74,
      commentsCount: 4,
      attachmentsCount: 2,
      assignees: [
        { initials: 'FO', name: 'Engr. Femi Olatunji' },
        { initials: 'SA', name: 'Mrs. Sussan Afuwape' },
        { initials: 'CO', name: 'Dr. Chinedu Okeke' },
      ],
    },
    {
      id: 'proj-2',
      title: 'UI System Planning',
      subtitle: 'Create structured UI patterns for consistent institutional accessibility.',
      dueDate: 'Tue, Feb 6',
      priority: 'Medium' as const,
      progress: 52,
      commentsCount: 6,
      attachmentsCount: 3,
      assignees: [
        { initials: 'BO', name: 'Blessing Okafor' },
        { initials: 'BA', name: 'Dr. Bukola Adeleke' },
      ],
    },
    {
      id: 'proj-3',
      title: 'Visual Style Guide',
      subtitle: 'Define typographic and hairline standards for Citadel People Hub.',
      dueDate: 'Sat, Feb 9',
      priority: 'High' as const,
      progress: 86,
      commentsCount: 5,
      attachmentsCount: 4,
      assignees: [
        { initials: 'SA', name: 'Mrs. Sussan Afuwape' },
        { initials: 'FO', name: 'Engr. Femi Olatunji' },
        { initials: 'BO', name: 'Blessing Okafor' },
      ],
    },
  ];

  // Live Team Presence
  const { onLeavePresence, activeTeamPresence } = useMemo(() => {
    const getInitials = (name: string) => {
      const parts = name
        .replace(/^(Dr\.|Mrs\.|Mr\.|Ms\.|Engr\.|Pastor|Prof\.)\s+/i, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      return parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : name.slice(0, 2).toUpperCase();
    };

    const approvedLeaves = liveLeaves.filter((l) => l.status === 'Approved');
    const onLeaveIds = new Set(approvedLeaves.map((l) => String(l.employeeId)));

    const onLeaveList = approvedLeaves.slice(0, 2).map((lv) => ({
      name: lv.employeeName,
      role: lv.relievingStaffName
        ? `Coverage: ${lv.relievingStaffName}`
        : `${lv.leaveType} · ${lv.startDate} to ${lv.endDate}`,
      status: 'On Leave',
      initials: getInitials(lv.employeeName),
    }));

    if (onLeaveList.length === 0) {
      liveEmployees
        .filter((e) => e.status === 'On Leave')
        .slice(0, 2)
        .forEach((emp) => {
          onLeaveIds.add(String(emp.id));
          onLeaveList.push({
            name: emp.fullName,
            role: emp.departmentName || emp.jobTitle || 'CGCC',
            status: 'On Leave',
            initials: getInitials(emp.fullName),
          });
        });
    }

    const activeRoster = liveEmployees
      .filter((e) => !onLeaveIds.has(String(e.id)))
      .slice(0, 4)
      .map((emp) => {
        const log = attendanceLogs.find(
          (r) => String(r.employeeId) === String(emp.id) || r.employeeStaffId === emp.staffId
        );
        return {
          name: emp.fullName,
          role: emp.departmentName || emp.jobTitle || 'Citadel Staff',
          status: log ? log.status : emp.status,
          initials: getInitials(emp.fullName),
        };
      });

    return { onLeavePresence: onLeaveList, activeTeamPresence: activeRoster };
  }, [liveEmployees, liveLeaves, attendanceLogs]);

  // Fallback Pending Governance Actions
  const pendingActions = [
    {
      id: 'act-1',
      title: 'Blessing Okafor — Casual Leave (2 Days)',
      subtitle: 'CGCC · People, Culture & Change Department',
      priority: 'High',
      module: 'leave' as NavModule,
    },
    {
      id: 'act-2',
      title: 'Review Staff Dossier: Michael Babatunde',
      subtitle: 'Citadel Holdings · Retail Store Assistant',
      priority: 'High',
      module: 'employees' as NavModule,
    },
    {
      id: 'act-3',
      title: 'Verify NYSC Discharge Certificate: Kelechi Eze',
      subtitle: 'CGCC · Media & Protocol Wing',
      priority: 'Medium',
      module: 'documents' as NavModule,
    },
  ];

  // Upcoming Birthdays
  const upcomingBirthdays = [
    {
      id: 'b-1',
      name: 'Blessing Okafor',
      dept: 'People, Culture & Change',
      date: 'Sep 28',
      milestone: '31st Birthday',
      initials: 'BO',
    },
    {
      id: 'b-2',
      name: 'Chef Kolawole Briggs',
      dept: 'Cafe & Culinary Services',
      date: 'Oct 04',
      milestone: '36th Birthday',
      initials: 'KB',
    },
    {
      id: 'b-3',
      name: 'Engr. Femi Olatunji',
      dept: 'ICT & Infrastructure',
      date: 'Nov 20',
      milestone: '39th Birthday',
      initials: 'FO',
    },
  ];

  const weeklyAttendanceData: Array<{
    day: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri';
    rate: number;
    isToday: boolean;
  }> = [
      { day: 'Mon', rate: 92, isToday: false },
      { day: 'Tue', rate: 96, isToday: false },
      { day: 'Wed', rate: 94, isToday: true },
      { day: 'Thu', rate: 91, isToday: false },
      { day: 'Fri', rate: 89, isToday: false },
    ];

  const selectedAttendancePoint =
    weeklyAttendanceData.find((d) => d.day === activeAttendanceDay) || weeklyAttendanceData[2];

  const weeklyAttendanceAvg = useMemo(() => {
    const sum = weeklyAttendanceData.reduce((acc, d) => acc + d.rate, 0);
    return (sum / weeklyAttendanceData.length).toFixed(1);
  }, []);

  const formattedBriefDate = useMemo(
    () =>
      new Date().toLocaleDateString('en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    []
  );

  // Entity Distribution Rows
  const entityDistribution = useMemo(() => {
    if (liveEntities.length > 0 && liveEmployees.length > 0) {
      return liveEntities.map((ent, idx) => {
        const count = liveEmployees.filter(
          (e) =>
            String(e.entityId) === String(ent.id) ||
            (e.entityName && e.entityName.includes(ent.shortCode))
        ).length;
        const pct = Math.round((count / liveEmployees.length) * 1000) / 10;
        return {
          id: String(ent.id),
          label: formatEntityLabel(ent),
          shortCode: ent.shortCode,
          count,
          pct,
          color: ENTITY_BAR_COLORS[idx % ENTITY_BAR_COLORS.length],
        };
      });
    }
    return [
      {
        id: 'ent-cgcc',
        label: 'Citadel Global Community Church (CGCC)',
        shortCode: 'CGCC',
        count: totalEmployeesDisplay,
        pct: totalEmployeesDisplay > 0 ? 100 : 0,
        color: ENTITY_BAR_COLORS[0],
      },
      {
        id: 'ent-holdings',
        label: 'Citadel Holdings',
        shortCode: 'Holdings',
        count: 0,
        pct: 0,
        color: ENTITY_BAR_COLORS[1],
      },
      {
        id: 'ent-csog',
        label: 'Citadel School of Government (CSOG)',
        shortCode: 'CSOG',
        count: 0,
        pct: 0,
        color: ENTITY_BAR_COLORS[2],
      },
    ];
  }, [liveEntities, liveEmployees, totalEmployeesDisplay]);

  // Stage 2 HR Approvals Queue
  const hrApprovalQueue = useMemo(
    () =>
      liveLeaves.filter(
        (l) =>
          l.approvalStage === 'HR' &&
          (l.status === 'Pending Review' || l.status === 'Submitted')
      ),
    [liveLeaves]
  );

  const stage1ManagerPendingCount = useMemo(
    () =>
      liveLeaves.filter(
        (l) =>
          (l.approvalStage === 'MANAGER' || l.approvalStage === 'LINE_MANAGER') &&
          l.status === 'Submitted'
      ).length,
    [liveLeaves]
  );

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleResolveAction = (id: string, title: string) => {
    setResolvedActions((prev) => ({ ...prev, [id]: true }));
    showToast(`Action "${title}" marked as resolved.`);
  };

  const handleSendWish = (id: string, name: string) => {
    setWishedBirthday((prev) => ({ ...prev, [id]: true }));
    showToast(`Birthday greeting sent to ${name}.`);
  };

  const handleExportReport = () => {
    showToast('Workforce Executive Summary Report exported successfully (PDF/CSV).');
  };

  const handleAddNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingNote) return;
    setNoteFormError(null);

    if (currentUser.role === 'VIEWER') {
      setNoteFormError('Read-only accounts cannot publish team notes.');
      return;
    }
    if (!newNoteTitle.trim()) {
      setNoteFormError('Please enter a note title.');
      return;
    }

    setIsSavingNote(true);
    try {
      const created = await createTeamNote({
        title: newNoteTitle.trim(),
        category: newNoteCategory,
        description: newNoteDesc.trim() || 'Operational task update.',
        collaborators: newNoteCollab.trim()
          ? `Collaborate with ${newNoteCollab.trim()}`
          : `Posted by ${currentUser.name}`,
        avatars: buildNoteAvatars(currentUser.name, newNoteCollab),
      });

      setTeamNotes((prev) => [created, ...prev.filter((n) => n.id !== created.id)]);
      setIsAddNoteModalOpen(false);
      setNewNoteTitle('');
      setNewNoteDesc('');
      setNoteFormError(null);
      showToast('Team note published.');
    } catch (err: any) {
      const msg = err?.message || 'Unable to publish team note.';
      setNoteFormError(msg);
      showToast(msg);
    } finally {
      setIsSavingNote(false);
    }
  };

  return (
    <ErrorBoundary fallbackTitle="Dashboard Unavailable">
      <div
        className="space-y-6 pb-12 font-sans antialiased text-slate-900"
        data-testid="dashboard-view"
      >
        {/* Accessible Toast Notification */}
        {toastMessage && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-lg flex items-center gap-2.5 text-xs font-medium border border-slate-700 max-w-[calc(100vw-3rem)]"
          >
            <CheckCircle2 className="w-4 h-4 text-blue-300 shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* ================================================================ */}
        {/* 1. EXECUTIVE EDITORIAL MASTHEAD                                  */}
        {/* ================================================================ */}
        <motion.header
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: EXECUTIVE_EASE }}
          className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#D4D4D4]"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5 text-xs mb-2">
              <span className="font-bold uppercase tracking-[0.11em] text-[#174EA6]">
                People, Culture &amp; Change · Workforce Overview
              </span>
              <span className="text-[#94A3B8] hidden sm:inline" aria-hidden="true">|</span>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-white border border-[#D4D4D4] font-mono text-xs font-semibold text-[#0F172A] shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
                {formattedBriefDate}
              </span>
            </div>
            <h1 className="font-editorial text-[32px] sm:text-[38px] font-normal text-[#0F172A] tracking-[-0.02em] leading-[1.08]">
              {greeting}, {greetingName}
            </h1>
            <p className="text-[13px] font-semibold text-[#1E293B] mt-2 tracking-[0.005em]">
              Citadel Global Community Church, Citadel Holdings &amp; Citadel School of Government
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap self-start sm:self-auto shrink-0">
            <button
              type="button"
              onClick={handleExportReport}
              data-testid="export-report-btn"
              className="h-9 px-3.5 rounded-lg bg-white border border-slate-200/90 hover:border-slate-300 hover:bg-[#FAF9F6] text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>Export Report</span>
            </button>

            <button
              type="button"
              onClick={() => setIsQuickActionsOpen(true)}
              data-testid="quick-actions-btn"
              className="h-9 px-4 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_2px_6px_rgba(11,31,58,0.18)] transition-all cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>Quick Actions</span>
            </button>
          </div>
        </motion.header>

        {/* ================================================================ */}
        {/* 2. BESPOKE EXECUTIVE KPI SUITE (1 SIGNATURE NAVY + 3 TELEMETRY)  */}
        {/* ================================================================ */}
        <section
          aria-label="Key Workforce Metrics"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
        >
          {/* Card 1: Total Employees — Signature Deep Oxford Navy Anchor Card */}
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.36, delay: 0.03, ease: EXECUTIVE_EASE }}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.99 }}
            data-testid="stat-total-employees"
            onClick={() => onNavigate('employees')}
            className="relative overflow-hidden bg-[#0B1F3A] text-white rounded-2xl border border-[#142F54] shadow-[0_8px_24px_-12px_rgba(11,31,58,0.45)] p-5 text-left flex flex-col justify-between transition-shadow hover:shadow-[0_14px_30px_-12px_rgba(11,31,58,0.55)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6] focus-visible:ring-offset-2"
          >
            {/* Subtle Architectural Meridian Watermark */}
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute -right-4 -top-4 w-28 h-28 text-white opacity-[0.07]"
              viewBox="0 0 120 120"
              fill="none"
            >
              <circle cx="80" cy="40" r="46" stroke="currentColor" strokeWidth="1" />
              <circle cx="80" cy="40" r="28" stroke="currentColor" strokeWidth="1" />
              <line x1="20" y1="40" x2="120" y2="40" stroke="currentColor" strokeWidth="0.75" />
              <line x1="80" y1="0" x2="80" y2="100" stroke="currentColor" strokeWidth="0.75" />
            </svg>

            <div className="relative flex items-center justify-between gap-3">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-300">
                Total Employees
              </span>
              <div className="w-8 h-8 rounded-lg bg-white/10 border border-white/15 text-white flex items-center justify-center shrink-0">
                <Users className="w-3.5 h-3.5" />
              </div>
            </div>

            <div className="relative mt-4 flex items-baseline gap-2.5">
              <span className="text-[40px] font-editorial font-normal text-white tracking-[-0.02em] leading-none tabular-nums">
                {totalEmployeesDisplay}
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-400/20 text-blue-100 border border-blue-300/30 tabular-nums">
                +20%
              </span>
            </div>

            <div className="relative mt-4 pt-3 border-t border-white/12 flex items-center justify-between text-[11px] text-slate-300">
              <span className="truncate">
                This month ·{' '}
                <strong className="font-semibold text-white">
                  {entityDistribution[0]?.shortCode || 'CGCC'} {entityDistribution[0]?.count ?? totalEmployeesDisplay}
                </strong>
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-white group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0" />
            </div>
          </motion.button>

          {/* Card 2: Today Attendance — Precision Telemetry with Live 5-Day SVG Sparkline */}
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.36, delay: 0.07, ease: EXECUTIVE_EASE }}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.99 }}
            data-testid="stat-attendance"
            onClick={() => onNavigate('attendance')}
            className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 text-left flex flex-col justify-between transition-all hover:border-[#174EA6]/40 hover:shadow-[0_10px_24px_-12px_rgba(15,23,42,0.12)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6] focus-visible:ring-offset-2"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                Today Attendance
              </span>
              <div className="w-8 h-8 rounded-lg bg-[#FAF9F6] border border-slate-200/80 text-slate-600 group-hover:bg-[#EFF6FF] group-hover:border-[#BFDBFE] group-hover:text-[#174EA6] flex items-center justify-center transition-colors shrink-0">
                <Clock className="w-3.5 h-3.5" />
              </div>
            </div>

            <div className="mt-3.5 flex items-end justify-between gap-2">
              <div>
                <span className="text-[38px] font-editorial font-normal text-slate-900 tracking-[-0.02em] leading-none tabular-nums block">
                  {attendanceRateDisplay}
                </span>
                <span
                  className={`mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-semibold ${
                    attendanceLateCount > 0 ? 'text-amber-700' : 'text-[#174EA6]'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${attendanceLateCount > 0 ? 'bg-amber-500' : 'bg-[#174EA6]'
                      }`}
                  />
                  {attendanceLateCount > 0 ? `${attendanceLateCount} late` : 'On time'}
                </span>
              </div>

              {/* Micro Weekday Punctuality Sparkline (Mon-Fri: 92, 96, 94, 91, 89) */}
              <svg
                aria-hidden="true"
                viewBox="0 0 88 34"
                className="w-20 h-9 shrink-0 overflow-visible"
              >
                <defs>
                  <linearGradient id="attSparkFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#174EA6" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#174EA6" stopOpacity="0.0" />
                  </linearGradient>
                </defs>
                <path
                  d="M 4 20 L 24 8 L 44 14 L 64 22 L 84 28 L 84 34 L 4 34 Z"
                  fill="url(#attSparkFill)"
                />
                <path
                  d="M 4 20 L 24 8 L 44 14 L 64 22 L 84 28"
                  fill="none"
                  stroke="#174EA6"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="44" cy="14" r="3" fill="#FFFFFF" stroke="#174EA6" strokeWidth="2" />
              </svg>
            </div>

            <div className="mt-3.5 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
              <span>
                {attendanceLogs.length} biometric {attendanceLogs.length === 1 ? 'log' : 'logs'}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#174EA6] group-hover:translate-x-0.5 transition-all" />
            </div>
          </motion.button>

          {/* Card 3: On Leave Today — Live Presence Monogram Snapshot */}
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.36, delay: 0.11, ease: EXECUTIVE_EASE }}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.99 }}
            data-testid="stat-active-staff"
            onClick={() => onNavigate('directory')}
            className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 text-left flex flex-col justify-between transition-all hover:border-[#174EA6]/40 hover:shadow-[0_10px_24px_-12px_rgba(15,23,42,0.12)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6] focus-visible:ring-offset-2"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                On Leave Today
              </span>
              <div className="w-8 h-8 rounded-lg bg-[#FAF9F6] border border-slate-200/80 text-slate-600 group-hover:bg-[#EFF6FF] group-hover:border-[#BFDBFE] group-hover:text-[#174EA6] flex items-center justify-center transition-colors shrink-0">
                <UserCheck className="w-3.5 h-3.5" />
              </div>
            </div>

            <div className="mt-4 flex items-end justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <span className="text-[40px] font-editorial font-normal text-slate-900 tracking-[-0.02em] leading-none tabular-nums">
                  {onLeavePresence.length}
                </span>
                <span className="text-xs font-medium text-slate-400">
                  {onLeavePresence.length === 0 ? 'all present' : 'staff away'}
                </span>
              </div>

              {onLeavePresence.length > 0 && (
                <div className="flex -space-x-1.5 pb-1">
                  {onLeavePresence.slice(0, 3).map((mem, i) => (
                    <div
                      key={i}
                      title={`${mem.name} — On Leave`}
                      className="w-7 h-7 rounded-full bg-amber-50 text-amber-800 border border-amber-200/90 ring-2 ring-white text-[10px] font-semibold flex items-center justify-center"
                    >
                      {mem.initials}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] tabular-nums">
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <span className="font-semibold text-[#174EA6] whitespace-nowrap">
                  {activeStaffDisplay} Active Staff
                </span>
                <span className="text-slate-300">·</span>
                <span className="text-slate-500 whitespace-nowrap">
                  {newHiresCount} New Hires
                </span>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#174EA6] group-hover:translate-x-0.5 transition-all shrink-0" />
            </div>
          </motion.button>

          {/* Card 4: Active Projects — Portfolio Velocity Bars */}
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.36, delay: 0.15, ease: EXECUTIVE_EASE }}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.99 }}
            data-testid="stat-active-projects"
            onClick={() => onNavigate('projects')}
            className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 text-left flex flex-col justify-between transition-all hover:border-[#174EA6]/40 hover:shadow-[0_10px_24px_-12px_rgba(15,23,42,0.12)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6] focus-visible:ring-offset-2"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                Active Projects
              </span>
              <div className="w-8 h-8 rounded-lg bg-[#FAF9F6] border border-slate-200/80 text-slate-600 group-hover:bg-[#EFF6FF] group-hover:border-[#BFDBFE] group-hover:text-[#174EA6] flex items-center justify-center transition-colors shrink-0">
                <Briefcase className="w-3.5 h-3.5" />
              </div>
            </div>

            <div className="mt-4 flex items-end justify-between gap-3">
              <div className="flex items-baseline gap-2">
                <span className="text-[40px] font-editorial font-normal text-slate-900 tracking-[-0.02em] leading-none tabular-nums">
                  {activeProjects.length}
                </span>
                <span className="text-xs font-medium text-slate-400">in delivery</span>
              </div>

              {/* Mini Portfolio Progress Strips */}
              <div className="w-20 space-y-1.5 pb-1" aria-hidden="true">
                {activeProjects.map((p) => (
                  <div key={p.id} className="h-1 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        p.priority === 'High' ? 'bg-[#174EA6]' : 'bg-slate-400'
                      }`}
                      style={{ width: `${p.progress}%` }}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] font-semibold text-[#174EA6]">
              <span>View portfolio</span>
              <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </div>
          </motion.button>
        </section>

        {/* ================================================================ */}
        {/* 2B. ADMIN ROLE & PERMISSION OBSERVATORY (SYSTEM ADMIN ONLY)      */}
        {/* ================================================================ */}
        {normalizeRole(currentUser?.role) === 'ADMIN' && (
          <AdminAccessObservatory onNavigate={onNavigate} onToast={showToast} />
        )}

        {/* ================================================================ */}
        {/* 3. ASYMMETRIC 12-COLUMN EXECUTIVE WORKSPACE (8 MAIN / 4 RAIL)    */}
        {/* ================================================================ */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* ============================================================== */}
          {/* LEFT OPERATIONAL CANVAS (8 OF 12 COLS)                         */}
          {/* ============================================================== */}
          <div className="lg:col-span-8 space-y-5">
            {/* Active Projects Portfolio */}
            <section aria-labelledby="heading-active-projects" className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2
                    id="heading-active-projects"
                    className="font-editorial text-[19px] font-medium text-slate-900 tracking-[-0.01em]"
                  >
                    Active Projects
                  </h2>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    ({activeProjects.length})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('projects')}
                  data-testid="projects-view-all"
                  className="text-xs font-medium text-slate-500 hover:text-[#174EA6] inline-flex items-center gap-0.5 transition-colors cursor-pointer"
                >
                  <span>View all</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {activeProjects.map((proj, idx) => (
                  <motion.div
                    key={proj.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.32, delay: 0.08 + idx * 0.04, ease: EXECUTIVE_EASE }}
                    whileHover={{ y: -2 }}
                    data-testid={`project-card-${proj.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => onNavigate('projects')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onNavigate('projects');
                      }
                    }}
                    className="relative overflow-hidden bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-4.5 flex flex-col justify-between transition-all hover:border-[#174EA6]/40 hover:shadow-[0_10px_24px_-14px_rgba(15,23,42,0.14)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6]/40 select-none"
                  >
                    {/* Subtle Top Priority Architectural Hairline */}
                    <span
                      aria-hidden="true"
                      className={`absolute inset-x-0 top-0 h-[2px] ${
                        proj.priority === 'High' ? 'bg-[#174EA6]' : 'bg-slate-300'
                      }`}
                    />

                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13px] font-semibold text-slate-900 group-hover:text-[#174EA6] transition-colors leading-snug">
                          {proj.title}
                        </h3>
                        <ArrowUpRight
                          className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#174EA6] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      </div>
                      <p className="text-xs text-slate-500 mt-1.5 leading-relaxed line-clamp-2">
                        {proj.subtitle}
                      </p>

                      {/* Refined Completion Progress Track */}
                      <div className="mt-3.5 space-y-1">
                        <div className="flex items-center justify-between text-[10px] font-medium text-slate-400">
                          <span>Progress</span>
                          <span className="font-mono font-semibold text-slate-700 tabular-nums">
                            {proj.progress}%
                          </span>
                        </div>
                        <div className="h-1 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${
                              proj.priority === 'High' ? 'bg-[#174EA6]' : 'bg-slate-500'
                            }`}
                            style={{ width: `${proj.progress}%` }}
                          />
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between text-[11px] font-medium">
                        <div className="flex items-center gap-1.5 text-slate-500 font-mono">
                          <Calendar className="w-3 h-3 text-slate-400" />
                          <span>{proj.dueDate}</span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                            proj.priority === 'High'
                              ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${proj.priority === 'High' ? 'bg-[#174EA6]' : 'bg-slate-400'
                              }`}
                          />
                          {proj.priority}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                      <div className="flex -space-x-1.5 overflow-hidden">
                        {proj.assignees.map((asgn, i) => (
                          <MonogramAvatar
                            key={i}
                            initials={asgn.initials}
                            name={asgn.name}
                            sizeClass="w-6 h-6 text-[9px]"
                          />
                        ))}
                      </div>

                      <div className="flex items-center gap-2.5 text-[11px] text-slate-400 font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <span>{proj.commentsCount}</span>
                          <MessageSquare className="w-3 h-3" />
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span>{proj.attachmentsCount}</span>
                          <Paperclip className="w-3 h-3" />
                        </span>
                      </div>
                    </div>
                  </motion.div>
                ))}
              </div>
            </section>

            {/* Team Presence Tracker & Team Notes */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Team Presence Tracker */}
              <section
                aria-labelledby="heading-team-presence"
                data-testid="team-presence-card"
                className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-4"
              >
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <h2
                    id="heading-team-presence"
                    className="font-editorial text-[18px] font-medium text-slate-900 tracking-[-0.01em]"
                  >
                    Team Presence Tracker
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('attendance')}
                    className="text-xs font-medium text-slate-500 hover:text-[#174EA6] transition-colors cursor-pointer"
                  >
                    View all
                  </button>
                </div>

                <div className="space-y-4">
                  {/* On Leave */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-[0.1em]">
                        On Leave ({onLeavePresence.length})
                      </span>
                    </div>
                    {onLeavePresence.length > 0 ? (
                      <div className="divide-y divide-slate-100 border-t border-slate-100">
                        {onLeavePresence.map((mem, idx) => (
                          <div key={idx} className="flex items-center justify-between gap-2 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <MonogramAvatar
                                initials={mem.initials}
                                name={mem.name}
                                sizeClass="w-7 h-7 text-[10px]"
                              />
                              <div className="min-w-0">
                                <h3 className="text-xs font-semibold text-slate-900 truncate">
                                  {mem.name}
                                </h3>
                                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                  {mem.role}
                                </p>
                              </div>
                            </div>
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200 shrink-0">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                              On Leave
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 py-2 border-t border-slate-100">
                        No staff currently on approved leave.
                      </p>
                    )}
                  </div>

                  {/* Active Roster */}
                  <div>
                    <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-[0.1em] block mb-2">
                      Active Roster ({activeTeamPresence.length})
                    </span>
                    <div className="divide-y divide-slate-100 border-t border-slate-100">
                      {activeTeamPresence.map((mem, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between gap-2 py-2.5 hover:bg-[#FAF9F6] px-2 -mx-2 rounded-lg transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <MonogramAvatar
                              initials={mem.initials}
                              name={mem.name}
                              tone={idx === 0 ? 'accent' : 'neutral'}
                              sizeClass="w-7 h-7 text-[10px]"
                            />
                            <div className="min-w-0">
                              <h3 className="text-xs font-semibold text-slate-900 leading-none truncate">
                                {mem.name}
                              </h3>
                              <p className="text-[11px] text-slate-500 mt-1 truncate">
                                {mem.role}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border shrink-0 ${mem.status === 'Late'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                              }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${mem.status === 'Late' ? 'bg-amber-500' : 'bg-[#174EA6]'
                                }`}
                            />
                            {mem.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </section>

              {/* Team Notes — Editorial Memo Folio */}
              <section
                aria-labelledby="heading-team-notes"
                data-testid="team-notes-card"
                className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex flex-col justify-between"
              >
                <div className="flex flex-col flex-1">
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <h2
                      id="heading-team-notes"
                      className="font-editorial text-[18px] font-medium text-slate-900 tracking-[-0.01em]"
                    >
                      Team Notes
                    </h2>
                    <button
                      type="button"
                      onClick={() => setIsAddNoteModalOpen(true)}
                      data-testid="add-note-btn"
                      className="text-xs font-semibold text-[#174EA6] hover:text-[#0B1F3A] inline-flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Note</span>
                    </button>
                  </div>

                  {teamNotes.length === 0 ? (
                    <div className="mt-4 flex-1 editorial-folio-paper rounded-xl border border-slate-200/80 p-6 flex flex-col items-center justify-center text-center space-y-2.5">
                      <div className="w-10 h-10 rounded-full bg-white border border-slate-200/90 shadow-2xs text-[#0B1F3A] flex items-center justify-center">
                        <StickyNote className="w-4 h-4 text-[#174EA6]" />
                      </div>
                      <div className="space-y-1 max-w-[230px]">
                        <p className="font-editorial text-[15px] font-medium text-slate-900">
                          No operational notes yet
                        </p>
                        <p className="text-[11px] text-slate-500 leading-relaxed">
                          Share HR handover items or unit reminders with the leadership team.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setIsAddNoteModalOpen(true)}
                        className="mt-1 h-8 px-3.5 rounded-lg bg-white hover:bg-[#0B1F3A] text-slate-800 hover:text-white border border-slate-200 hover:border-[#0B1F3A] text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                      >
                        Create first note
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {teamNotes.slice(0, 4).map((note) => (
                        <div key={note.id} className="py-3.5 first:pt-3 last:pb-0 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold text-slate-900">{note.title}</h3>
                            <StatusPill
                              status={
                                note.category === 'Incoming'
                                  ? 'incoming'
                                  : note.category === 'Ongoing'
                                    ? 'ongoing'
                                    : 'in-progress'
                              }
                              label={note.category}
                              size="sm"
                            />
                          </div>
                          <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                            {note.description}
                          </p>
                          <div className="flex items-center gap-2 pt-0.5 text-xs">
                            <div className="flex -space-x-1.5 overflow-hidden">
                              {note.avatars.map((av, i) => (
                                <MonogramAvatar
                                  key={i}
                                  initials={av.initials}
                                  name={av.name}
                                  sizeClass="w-5 h-5 text-[9px]"
                                />
                              ))}
                            </div>
                            <span className="font-medium text-slate-500 text-[11px] truncate">
                              {note.collaborators}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Biometric Attendance Weekly Trends — Animated Precision Column Chart */}
            <section
              aria-labelledby="heading-weekly-attendance"
              className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h2
                    id="heading-weekly-attendance"
                    className="font-editorial text-[18px] font-medium text-slate-900 flex items-center gap-2"
                  >
                    <span className="w-6 h-6 rounded-md bg-[#EFF6FF] border border-[#BFDBFE]/80 text-[#174EA6] flex items-center justify-center shrink-0">
                      <Activity className="w-3.5 h-3.5" />
                    </span>
                    <span>Biometric Attendance Weekly Trends</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Weekday punctuality rate across Citadel units against the 90% institutional target.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate('attendance')}
                  className="text-xs font-medium text-slate-500 hover:text-[#174EA6] inline-flex items-center gap-0.5 transition-colors cursor-pointer self-start sm:self-auto"
                >
                  <span>Details</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Precision Chart Frame with Horizontal Target Guides */}
              <div className="relative pt-2">
                <div
                  className="pointer-events-none absolute inset-x-0 top-7 bottom-12 flex flex-col justify-between"
                  aria-hidden="true"
                >
                  {[
                    { label: '100%', highlight: false },
                    { label: '90% SLA', highlight: true },
                    { label: '80%', highlight: false },
                  ].map((line) => (
                    <div key={line.label} className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-mono w-12 text-right shrink-0 ${line.highlight ? 'text-[#174EA6] font-semibold' : 'text-slate-400'
                          }`}
                      >
                        {line.label}
                      </span>
                      <div
                        className={`flex-1 border-t border-dashed ${
                          line.highlight ? 'border-[#93C5FD]' : 'border-slate-200/80'
                        }`}
                      />
                    </div>
                  ))}
                </div>

                {/* Interactive 5-Weekday Animated Columns */}
                <div className="grid grid-cols-5 gap-2 sm:gap-3 pl-14 pr-1">
                  {weeklyAttendanceData.map((d, idx) => {
                    const isSelected = activeAttendanceDay === d.day;
                    const scaledHeight = Math.max(20, Math.min(100, ((d.rate - 75) / 25) * 100));
                    return (
                      <button
                        type="button"
                        key={d.day}
                        onClick={() => setActiveAttendanceDay(d.day)}
                        aria-pressed={isSelected}
                        className={`relative z-10 flex flex-col items-center p-2 rounded-xl transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6] ${
                          isSelected
                            ? 'bg-[#EFF6FF]/65 ring-1 ring-[#BFDBFE]'
                            : 'hover:bg-[#FAF9F6]'
                        }`}
                      >
                        <span
                          className={`text-xs font-mono font-semibold mb-2 tabular-nums ${
                            d.isToday ? 'text-[#0B1F3A]' : 'text-slate-700'
                          }`}
                        >
                          {d.rate}%
                        </span>

                        <div className="w-9 sm:w-11 h-28 flex items-end justify-center">
                          <motion.div
                            initial={{ height: 0 }}
                            animate={{ height: `${scaledHeight}%` }}
                            transition={{
                              duration: 0.48,
                              delay: 0.06 * idx,
                              ease: EXECUTIVE_EASE,
                            }}
                            className={`w-full rounded-t-lg transition-colors ${
                              d.isToday
                                ? 'bg-[#0B1F3A] shadow-[0_2px_8px_rgba(11,31,58,0.22)]'
                                : isSelected
                                  ? 'bg-[#174EA6]'
                                  : 'bg-slate-300/90 hover:bg-slate-400'
                            }`}
                          />
                        </div>

                        <div className="mt-2.5 text-center leading-tight">
                          <span
                            className={`text-xs block ${
                              d.isToday
                                ? 'font-bold text-[#0B1F3A]'
                                : 'font-medium text-slate-600'
                            }`}
                          >
                            {d.day}
                          </span>
                          <span
                            className={`block mt-0.5 text-[10px] font-semibold ${d.isToday ? 'text-[#174EA6]' : 'text-transparent select-none'
                              }`}
                          >
                            Today
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Selected Weekday Telemetry Micro-Bar */}
              <div
                data-testid="attendance-day-summary"
                className="rounded-xl bg-[#FAF9F6] border border-slate-200/80 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2 text-slate-700">
                  <span className="font-semibold text-slate-900">
                    {selectedAttendancePoint.day}
                    {selectedAttendancePoint.isToday ? ' (Today)' : ''}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono font-semibold text-[#174EA6] tabular-nums">
                    {selectedAttendancePoint.rate}% punctual
                  </span>
                  <span className="text-slate-300 hidden sm:inline">·</span>
                  <span className="text-[11px] text-slate-500 hidden sm:inline tabular-nums">
                    5-day avg {weeklyAttendanceAvg}%
                  </span>
                </div>
                <span
                  className={`text-[11px] font-semibold tabular-nums ${selectedAttendancePoint.rate >= 90 ? 'text-[#174EA6]' : 'text-amber-700'
                    }`}
                >
                  {selectedAttendancePoint.rate >= 90
                    ? `+${selectedAttendancePoint.rate - 90}% above 90% target`
                    : `${selectedAttendancePoint.rate - 90}% below 90% target`}
                </span>
              </div>
            </section>

            {/* Citadel Workforce Distribution */}
            <section
              aria-labelledby="heading-workforce-distribution"
              className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h2
                    id="heading-workforce-distribution"
                    className="font-editorial text-[18px] font-medium text-slate-900 flex items-center gap-2"
                  >
                    <span className="w-6 h-6 rounded-md bg-[#EFF6FF] border border-[#BFDBFE]/80 text-[#174EA6] flex items-center justify-center shrink-0">
                      <Building2 className="w-3.5 h-3.5" />
                    </span>
                    <span>Citadel Workforce Distribution</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Headcount share across CGCC, Citadel Holdings, and Citadel School of Government.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono font-semibold px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-slate-200/80 text-slate-700 tabular-nums">
                    {totalEmployeesDisplay} staff
                  </span>
                  <button
                    type="button"
                    onClick={handleExportReport}
                    className="text-xs font-medium text-[#174EA6] hover:text-[#0B1F3A] inline-flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Report</span>
                  </button>
                </div>
              </div>

              {/* Stacked Proportional Bar */}
              <div
                className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden flex gap-0.5 p-0.5"
                role="img"
                aria-label="Entity headcount distribution bar"
              >
                {entityDistribution.map((ent) =>
                  ent.count > 0 ? (
                    <motion.div
                      key={ent.id}
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.max(ent.pct, 4)}%` }}
                      transition={{ duration: 0.55, ease: EXECUTIVE_EASE }}
                      style={{ backgroundColor: ent.color }}
                      title={`${ent.label}: ${ent.count} staff (${ent.pct}%)`}
                      className="h-full rounded-full"
                    />
                  ) : null
                )}
              </div>

              {/* Clean 3-Entity Ledger Rows */}
              <div className="divide-y divide-slate-100">
                {entityDistribution.map((ent) => (
                  <div key={ent.id} className="py-3 first:pt-1 last:pb-0 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold uppercase tracking-wider border shrink-0"
                          style={
                            ent.count > 0
                              ? {
                                  backgroundColor: '#EFF6FF',
                                  color: '#0B1F3A',
                                  borderColor: '#BFDBFE',
                                }
                              : {
                                  backgroundColor: '#F8FAFC',
                                  color: '#94A3B8',
                                  borderColor: '#E2E8F0',
                                }
                          }
                        >
                          {ent.shortCode}
                        </span>
                        <span
                          className={`font-medium truncate ${ent.count > 0 ? 'text-slate-900' : 'text-slate-500'
                            }`}
                        >
                          {ent.label}
                        </span>
                      </div>
                      <span
                        className={`font-mono font-semibold tabular-nums shrink-0 ${ent.count > 0 ? 'text-slate-900' : 'text-slate-400'
                          }`}
                      >
                        {ent.count} Staff ({ent.pct}%)
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{ width: `${ent.pct}%`, backgroundColor: ent.color }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* ============================================================== */}
          {/* RIGHT PERSONAL & GOVERNANCE RAIL (4 OF 12 COLS)                */}
          {/* ============================================================== */}
          <div className="lg:col-span-4 space-y-5">
            {/* Stage 2 HR Approvals — Visual Two-Stage Governance Pipeline */}
            <section
              aria-labelledby="heading-hr-approvals"
              className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-3.5"
            >
              {hasLoadedOnce && (liveLeaves.length > 0 || liveEmployees.length > 0) ? (
                <>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <h2
                      id="heading-hr-approvals"
                      className="font-editorial text-[18px] font-medium text-slate-900 flex items-center gap-2"
                    >
                      <span className="w-6 h-6 rounded-md bg-[#EFF6FF] border border-[#BFDBFE]/80 text-[#174EA6] flex items-center justify-center shrink-0">
                        <ShieldCheck className="w-3.5 h-3.5" />
                      </span>
                      <span>Stage 2 HR Approvals</span>
                    </h2>
                    <span
                      className={`text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-full tabular-nums border ${
                        hrApprovalQueue.length > 0
                          ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                          : 'bg-[#FAF9F6] text-slate-500 border-slate-200'
                      }`}
                    >
                      {hrApprovalQueue.length} ready
                    </span>
                  </div>

                  {/* Two-Stage Sign-Off Visual Track */}
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-xl bg-[#FAF9F6] border border-slate-200/80 p-3 text-[11px]">
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400 block">
                        Stage 1 · Manager
                      </span>
                      <span
                        className={`font-semibold tabular-nums mt-0.5 block ${
                          stage1ManagerPendingCount > 0 ? 'text-amber-700' : 'text-slate-600'
                        }`}
                      >
                        {stage1ManagerPendingCount} in review
                      </span>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-300 shrink-0" aria-hidden="true" />
                    <div className="text-right">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400 block">
                        Stage 2 · HR Final
                      </span>
                      <span
                        className={`font-semibold tabular-nums mt-0.5 block ${
                          hrApprovalQueue.length > 0 ? 'text-[#174EA6]' : 'text-slate-600'
                        }`}
                      >
                        {hrApprovalQueue.length} ready
                      </span>
                    </div>
                  </div>

                  {hrApprovalQueue.length > 0 ? (
                    <div className="divide-y divide-slate-100">
                      {hrApprovalQueue.slice(0, 4).map((lv) => (
                        <div
                          key={lv.id}
                          className="py-3 first:pt-1 last:pb-0 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900 block truncate">
                              {lv.employeeName} — {lv.leaveType}
                            </span>
                            <span className="text-[11px] text-slate-500 block truncate mt-0.5">
                              {lv.startDate} → {lv.endDate} ({lv.totalDays}d) · Mgr:{' '}
                              {lv.managerActorName || lv.managerName || 'Cleared'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await leaveRepository.updateStatus(
                                    lv.id,
                                    'Rejected',
                                    currentUser.name,
                                    'Rejected at Stage 2 by HR.'
                                  );
                                  await loadDashboardData();
                                  showToast(`Rejected leave request for ${lv.employeeName}.`);
                                } catch (err: any) {
                                  showToast(err?.message || 'Unable to reject leave request.');
                                }
                              }}
                              className="h-7 px-2.5 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer transition-colors"
                            >
                              Reject
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await leaveRepository.updateStatus(
                                    lv.id,
                                    'Approved',
                                    currentUser.name,
                                    'Final HR approval confirmed.'
                                  );
                                  await loadDashboardData();
                                  showToast(`Final HR approval granted for ${lv.employeeName}.`);
                                } catch (err: any) {
                                  showToast(err?.message || 'Unable to approve leave request.');
                                }
                              }}
                              className="h-7 px-2.5 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white text-[11px] font-semibold cursor-pointer transition-colors"
                            >
                              Approve
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-slate-50/70 border border-slate-200/70 px-3.5 py-3 space-y-2">
                      <p className="text-xs font-medium text-slate-700">
                        No requests currently awaiting HR final approval.
                      </p>
                      {stage1ManagerPendingCount > 0 && (
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70 text-[11px]">
                          <span className="text-amber-800 font-medium">
                            {stage1ManagerPendingCount} request
                            {stage1ManagerPendingCount === 1 ? '' : 's'} awaiting Stage 1 manager review
                          </span>
                          <button
                            type="button"
                            onClick={() => onNavigate('leave')}
                            className="text-[#174EA6] font-semibold hover:underline shrink-0 cursor-pointer"
                          >
                            View
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <h2
                      id="heading-hr-approvals"
                      className="font-editorial text-[18px] font-medium text-slate-900 flex items-center gap-2"
                    >
                      <span className="w-6 h-6 rounded-md bg-[#EFF6FF] border border-[#BFDBFE]/80 text-[#174EA6] flex items-center justify-center shrink-0">
                        <ShieldCheck className="w-3.5 h-3.5" />
                      </span>
                      <span>Stage 2 HR Approvals</span>
                    </h2>
                    <span className="text-xs font-mono font-semibold text-[#174EA6] tabular-nums">
                      {pendingActions.filter((a) => !resolvedActions[a.id]).length} ready
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {pendingActions.map((act) => {
                      const isResolved = resolvedActions[act.id];
                      return (
                        <div
                          key={act.id}
                          className={`py-3 first:pt-1 last:pb-0 flex items-center justify-between gap-2.5 text-xs ${isResolved ? 'opacity-45 line-through' : ''
                            }`}
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900 block truncate">
                              {act.title}
                            </span>
                            <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                              {act.subtitle}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleResolveAction(act.id, act.title)}
                            disabled={isResolved}
                            className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer shrink-0 ${
                              isResolved
                                ? 'bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]'
                                : 'bg-[#0B1F3A] text-white hover:bg-[#174EA6]'
                            }`}
                          >
                            {isResolved ? 'Resolved' : 'Approve'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </section>

            {/* Personal Leave Balance Card — Horological Gauge */}
            <section
              aria-labelledby="heading-leave-balance"
              data-testid="leave-balance-card"
              className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-4"
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <h2
                  id="heading-leave-balance"
                  className="font-editorial text-[18px] font-medium text-slate-900 flex items-center gap-2"
                >
                  <span className="w-6 h-6 rounded-md bg-[#EFF6FF] border border-[#BFDBFE]/80 text-[#174EA6] flex items-center justify-center shrink-0">
                    <FileText className="w-3.5 h-3.5" />
                  </span>
                  <span>Personal Leave Balance</span>
                </h2>
                <button
                  type="button"
                  onClick={onOpenLeaveModal}
                  className="text-xs font-semibold text-[#174EA6] hover:text-[#0B1F3A] hover:underline cursor-pointer"
                >
                  Apply
                </button>
              </div>

              <div className="py-1 flex flex-col items-center justify-center">
                {(() => {
                  const actorId = String(currentUser.employeeId || currentUser.id || '');
                  const matchingBalances = liveBalances.filter(
                    (b) =>
                      (actorId && String(b.employee_id) === actorId) ||
                      (currentUser.staffId && b.employee?.staff_id === currentUser.staffId)
                  );
                  const ownBal =
                    matchingBalances.find((b) =>
                      (b.category?.name || '').toLowerCase().includes('annual')
                    ) || matchingBalances[0];
                  const total = ownBal ? Number(ownBal.total_days) : 24;
                  const rem = ownBal ? Math.max(0, Number(ownBal.remaining_days)) : 24;
                  const pct = total > 0 ? Math.round((rem / total) * 100) : 100;
                  return (
                    <ProgressRing
                      value={pct}
                      max={100}
                      label={`${pct}%`}
                      subtext={`${rem} of ${total} days available`}
                      type="semicircle"
                      strokeColor="#174EA6"
                      strokeWidth={9}
                    />
                  );
                })()}
              </div>

              {/* Recent Leave Entries */}
              <div className="divide-y divide-slate-100 pt-2 border-t border-slate-100 text-xs">
                {liveLeaves.length > 0 ? (
                  liveLeaves.slice(0, 3).map((lv) => {
                    const statusType =
                      lv.status === 'Approved'
                        ? 'confirmed'
                        : lv.status === 'Rejected'
                          ? 'rejected'
                          : 'pending';
                    return (
                      <div
                        key={lv.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onNavigate('leave')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigate('leave');
                          }
                        }}
                        className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2.5 px-1.5 -mx-1.5 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6]/35"
                      >
                        <span className="text-xs font-medium text-slate-700">
                          {lv.startDate
                            ? new Date(lv.startDate).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                            })
                            : 'Dec 12'}{' '}
                          · {lv.leaveType}
                        </span>
                        <StatusPill status={statusType} label={lv.status} size="sm" />
                      </div>
                    );
                  })
                ) : (
                  <>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => onNavigate('leave')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onNavigate('leave');
                        }
                      }}
                      className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2.5 px-1.5 -mx-1.5 rounded-lg transition-colors"
                    >
                      <span className="text-xs font-medium text-slate-700">Dec 4 · Annual Leave</span>
                      <StatusPill status="confirmed" label="Approved" size="sm" />
                    </div>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => onNavigate('leave')}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onNavigate('leave');
                        }
                      }}
                      className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2.5 px-1.5 -mx-1.5 rounded-lg transition-colors"
                    >
                      <span className="text-xs font-medium text-slate-700">Dec 12 · Casual Leave</span>
                      <StatusPill status="pending" label="Pending" size="sm" />
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* Schedule Calendar */}
            <ScheduleCalendar
              onViewAll={() => onNavigate('calendar')}
              onSelectEvent={(evt) => showToast(`Selected: ${evt.title} (${evt.time})`)}
            />

            {/* Upcoming Birthdays */}
            <section
              aria-labelledby="heading-birthdays"
              className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 space-y-3"
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <h2
                  id="heading-birthdays"
                  className="font-editorial text-[18px] font-medium text-slate-900 flex items-center gap-2"
                >
                  <span className="w-6 h-6 rounded-md bg-[#EFF6FF] border border-[#BFDBFE]/80 text-[#174EA6] flex items-center justify-center shrink-0">
                    <Cake className="w-3.5 h-3.5" />
                  </span>
                  <span>Upcoming Birthdays</span>
                </h2>
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {upcomingBirthdays.length} upcoming
                </span>
              </div>

              <div className="divide-y divide-slate-100">
                {upcomingBirthdays.map((b) => {
                  const isWished = Boolean(wishedBirthday[b.id]);
                  const [monthShort, dayNum] = b.date.split(' ');
                  return (
                    <div
                      key={b.id}
                      className="py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-lg bg-[#FAF9F6] border border-slate-200/80 flex flex-col items-center justify-center leading-none shrink-0">
                          <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                            {monthShort}
                          </span>
                          <span className="text-xs font-mono font-bold text-slate-800 mt-0.5 tabular-nums">
                            {dayNum}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 truncate">{b.name}</p>
                          <span className="text-[11px] text-slate-500 block truncate">
                            {b.date} · {b.milestone}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSendWish(b.id, b.name)}
                        disabled={isWished}
                        aria-pressed={isWished}
                        className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors shrink-0 border ${
                          isWished
                            ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE] cursor-default'
                            : 'bg-white hover:bg-[#0B1F3A] hover:border-[#0B1F3A] hover:text-white text-[#0B1F3A] border-slate-200 cursor-pointer'
                        }`}
                      >
                        {isWished && <Check className="w-3 h-3" />}
                        <span>{isWished ? 'Wished' : 'Send Wish'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>

        {/* ================================================================ */}
        {/* QUICK ACTIONS MODAL (CLEAN INSTITUTIONAL HEADER)                 */}
        {/* ================================================================ */}
        {isQuickActionsOpen && (
          <div
            data-testid="quick-actions-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Citadel People Hub Quick Actions"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setIsQuickActionsOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
          >
            <div className="w-full max-w-xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[90vh] flex flex-col">
              <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center">
                    <Zap className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Citadel People Hub — Quick Actions
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Frequently executed People, Culture &amp; Operations workflows.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsQuickActionsOpen(false)}
                  aria-label="Close Quick Actions"
                  className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/70 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs overflow-y-auto flex-1">
                {[
                  {
                    icon: CalendarDays,
                    title: 'Apply for Leave',
                    desc: 'Casual, Annual, or Sick leave request',
                    action: () => {
                      setIsQuickActionsOpen(false);
                      onOpenLeaveModal();
                    },
                  },
                  {
                    icon: Users,
                    title: 'Add New Employee',
                    desc: 'PCCM 5-step personnel enrollment',
                    action: () => {
                      setIsQuickActionsOpen(false);
                      onOpenAddEmployee();
                    },
                  },
                  {
                    icon: Clock,
                    title: 'Attendance Telemetry',
                    desc: 'Biometric terminal & shift logs',
                    action: () => {
                      setIsQuickActionsOpen(false);
                      onNavigate('attendance');
                    },
                  },
                  {
                    icon: Download,
                    title: 'Upload Policy',
                    desc: 'Publish handbook or code of conduct',
                    action: () => {
                      setIsQuickActionsOpen(false);
                      onNavigate('documents');
                    },
                  },
                  {
                    icon: StickyNote,
                    title: 'Add Team Note',
                    desc: 'Share operational handover note',
                    action: () => {
                      setIsQuickActionsOpen(false);
                      setIsAddNoteModalOpen(true);
                    },
                  },
                  {
                    icon: FileSpreadsheet,
                    title: 'Workforce Census',
                    desc: 'Export census report in CSV/PDF',
                    action: () => {
                      setIsQuickActionsOpen(false);
                      onNavigate('reports');
                    },
                  },
                  ...(normalizeRole(currentUser?.role) === 'ADMIN'
                    ? [
                        {
                          icon: KeyRound,
                          title: 'Roles & Permissions',
                          desc: 'Add users & tune access from Staff to Admin',
                          action: () => {
                            setIsQuickActionsOpen(false);
                            onNavigate('access-control');
                          },
                        },
                      ]
                    : []),
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.title}
                      type="button"
                      onClick={item.action}
                      className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6]/45 hover:bg-slate-50/80 transition-colors text-left space-y-1.5 group cursor-pointer"
                    >
                      <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center border border-slate-200 group-hover:bg-[#EFF6FF] group-hover:text-[#174EA6] group-hover:border-[#BFDBFE] transition-colors">
                        <Icon className="w-4 h-4" />
                      </div>
                      <h4 className="font-semibold text-slate-900">{item.title}</h4>
                      <p className="text-[11px] text-slate-500">{item.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* ADD TEAM NOTE MODAL (CLEAN INSTITUTIONAL HEADER)                 */}
        {/* ================================================================ */}
        {isAddNoteModalOpen && (
          <div
            data-testid="add-note-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Add Team Note"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setIsAddNoteModalOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
          >
            <div className="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[90vh] flex flex-col">
              <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center">
                    <StickyNote className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Add Team Note</h3>
                    <p className="text-[11px] text-slate-500">
                      Share an operational update or handover item.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAddNoteModalOpen(false)}
                  aria-label="Close Add Team Note Modal"
                  className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/70 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form
                onSubmit={handleAddNoteSubmit}
                className="p-5 space-y-4 text-xs overflow-y-auto flex-1"
              >
                {noteFormError && (
                  <div
                    role="alert"
                    className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium"
                  >
                    {noteFormError}
                  </div>
                )}

                <div>
                  <label className="block text-slate-700 font-semibold mb-1.5">
                    Note Title <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Employee Onboarding Handover"
                    value={newNoteTitle}
                    onChange={(e) => {
                      setNewNoteTitle(e.target.value);
                      if (noteFormError) setNoteFormError(null);
                    }}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-semibold mb-1.5">
                    Status Category
                  </label>
                  <select
                    value={newNoteCategory}
                    onChange={(e) => setNewNoteCategory(e.target.value as any)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                  >
                    <option value="Incoming">Incoming</option>
                    <option value="Ongoing">Ongoing</option>
                    <option value="In Progress">In Progress</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-700 font-semibold mb-1.5">
                    Description <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    rows={3}
                    required
                    placeholder="Describe the operational action item..."
                    value={newNoteDesc}
                    onChange={(e) => setNewNoteDesc(e.target.value)}
                    className="w-full p-3 rounded-lg border border-slate-300 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-semibold mb-1.5">
                    Collaborators
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Sussan Afuwape, Blessing Okafor"
                    value={newNoteCollab}
                    onChange={(e) => setNewNoteCollab(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>

                <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isSavingNote}
                    onClick={() => {
                      setNoteFormError(null);
                      setIsAddNoteModalOpen(false);
                    }}
                    className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingNote}
                    className="h-9 px-5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {isSavingNote ? 'Saving...' : 'Save Note'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
};

export default DashboardView;
