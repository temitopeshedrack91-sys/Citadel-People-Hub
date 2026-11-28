import React, { useState, useEffect, useMemo } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  Users,
  UserCheck,
  CalendarDays,
  Clock,
  Sparkles,
  CheckCircle2,
  ChevronRight,
  Plus,
  Building2,
  Calendar,
  Download,
  Zap,
  MoreHorizontal,
  Paperclip,
  MessageSquare,
  StickyNote,
  X,
  Briefcase,
  FileSpreadsheet,
  Cake,
  ShieldCheck,
  Activity,
  FileText,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { isBusinessHeadUser, isHrOrAdminUser, isManagerUser } from '../../utils/rbac';
import { NavModule } from '../layout/Sidebar';
import {
  employeeRepository,
  leaveRepository,
  talentRepository,
  attendanceRepository,
  organizationRepository,
} from '../../services';
import {
  Employee,
  LeaveRequest,
  OnboardingJourney,
  AttendanceRecord,
  CitadelEntity,
  LeaveBalanceRecord,
} from '../../types';
import { StatCard } from '../common/StatCard';
import { StatusPill } from '../common/StatusPill';
import { ProgressRing } from '../common/ProgressRing';
import { ScheduleCalendar } from '../common/ScheduleCalendar';
import { Card } from '../common/Card';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { EmployeeDashboard } from './dashboard/EmployeeDashboard';
import { DepartmentHeadDashboard } from './dashboard/DepartmentHeadDashboard';
import { BusinessHeadDashboard } from './dashboard/BusinessHeadDashboard';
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

// User Initials Avatar
const InitialsAvatar: React.FC<{
  initials: string;
  name: string;
  bgClass?: string;
  sizeClass?: string;
}> = ({ initials, name, bgClass = 'bg-[#0B1F3A]', sizeClass = 'w-6 h-6 text-[10px]' }) => (
  <div
    title={name}
    className={`${sizeClass} rounded-full flex items-center justify-center font-bold text-white ring-2 ring-white select-none ${bgClass} shrink-0`}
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
  const shouldReduceMotion = useReducedMotion();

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

  // Resolved actions & birthdays
  const [resolvedActions, setResolvedActions] = useState<Record<string, boolean>>({});
  const [wishedBirthday, setWishedBirthday] = useState<Record<string, boolean>>({});
  const [activeAttendanceDay, setActiveAttendanceDay] = useState<'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri'>('Wed');

  // New Note Form State
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteCategory, setNewNoteCategory] = useState<'Incoming' | 'Ongoing' | 'In Progress'>('Incoming');
  const [newNoteDesc, setNewNoteDesc] = useState('');
  const [newNoteCollab, setNewNoteCollab] = useState('Sussan Afuwape, Blessing Okafor');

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

  // Dynamic Greeting matching reference ("Good Morning John")
  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good Morning';
    if (hour < 17) return 'Good Afternoon';
    return 'Good Evening';
  }, []);

  const greetingName = useMemo(() => {
    if (!currentUser?.name) return 'Team';
    const parts = currentUser.name.trim().split(/\s+/);
    const titles = ['Dr.', 'Dr', 'Prof.', 'Prof', 'Pastor', 'Rev.', 'Rev', 'Mr.', 'Mr', 'Mrs.', 'Mrs', 'Ms.', 'Ms', 'Engr.', 'Engr'];
    if (titles.includes(parts[0]) && parts.length > 1) {
      return `${parts[0]} ${parts[1]}`;
    }
    return parts[0] || 'Team';
  }, [currentUser?.name]);

  // Summary Metrics calculations derived from live repositories
  const totalEmployeesDisplay = liveEmployees.length > 0 ? liveEmployees.length : 0;
  const activeStaffDisplay = liveEmployees.filter((e) => e.status === 'Active' || e.status === 'Confirmed' || e.status === 'Probation').length;
  const attendanceRateDisplay = useMemo(() => {
    if (attendanceLogs.length === 0) {
      return activeStaffDisplay > 0 ? '100%' : '—';
    }
    const presentOrLate = attendanceLogs.filter((r) => r.status === 'Present' || r.status === 'Late').length;
    const pct = Math.min(100, Math.round((presentOrLate / attendanceLogs.length) * 1000) / 10);
    return `${pct}%`;
  }, [attendanceLogs, activeStaffDisplay]);
  const attendanceLateCount = useMemo(
    () => attendanceLogs.filter((r) => r.status === 'Late').length,
    [attendanceLogs]
  );
  const onlineStaffCount = useMemo(() => {
    const activeClockIns = attendanceLogs.filter((r) => Boolean(r.clockInTime) && !r.clockOutTime).length;
    return activeClockIns > 0 ? activeClockIns : Math.min(activeStaffDisplay, attendanceLogs.length);
  }, [attendanceLogs, activeStaffDisplay]);
  const newHiresCount = useMemo(
    () => liveEmployees.filter((e) => e.status === 'Probation').length,
    [liveEmployees]
  );

  // Active Projects with Citadel staff assignees
  const activeProjects = [
    {
      id: 'proj-1',
      title: 'HRIS Biometric & Payroll Integration',
      subtitle: 'Define and manage secure connections for payroll and ZKTeco biometrics...',
      dueDate: 'Mon, Feb 4',
      priority: 'High' as const,
      commentsCount: 4,
      attachmentsCount: 2,
      assignees: [
        { initials: 'FO', bg: 'bg-[#0B1F3A]', name: 'Engr. Femi Olatunji' },
        { initials: 'SA', bg: 'bg-[#174EA6]', name: 'Mrs. Sussan Afuwape' },
        { initials: 'CO', bg: 'bg-slate-700', name: 'Dr. Chinedu Okeke' },
      ],
    },
    {
      id: 'proj-2',
      title: 'UI System Planning',
      subtitle: 'Create structured UI patterns for consistent enterprise accessibility...',
      dueDate: 'Tue, Feb 6',
      priority: 'Medium' as const,
      commentsCount: 6,
      attachmentsCount: 3,
      assignees: [
        { initials: 'BO', bg: 'bg-slate-600', name: 'Blessing Okafor' },
        { initials: 'BA', bg: 'bg-[#0B1F3A]', name: 'Dr. Bukola Adeleke' },
      ],
    },
    {
      id: 'proj-3',
      title: 'Visual Style Guide',
      subtitle: 'Define visual standards for a unified design and brand language...',
      dueDate: 'Sat, Feb 9',
      priority: 'High' as const,
      commentsCount: 5,
      attachmentsCount: 4,
      assignees: [
        { initials: 'SA', bg: 'bg-[#174EA6]', name: 'Mrs. Sussan Afuwape' },
        { initials: 'FO', bg: 'bg-[#0B1F3A]', name: 'Engr. Femi Olatunji' },
        { initials: 'BO', bg: 'bg-slate-700', name: 'Blessing Okafor' },
      ],
    },
  ];

  // Live Team Presence derived from real Citadel employees & approved/active leave requests
  const { onLeavePresence, activeTeamPresence } = useMemo(() => {
    const palette = ['bg-[#0B1F3A]', 'bg-[#174EA6]', 'bg-slate-700', 'bg-slate-600', 'bg-slate-800'];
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

    const onLeaveList = approvedLeaves.slice(0, 2).map((lv, idx) => ({
      name: lv.employeeName,
      role: lv.relievingStaffName
        ? `Coverage: ${lv.relievingStaffName}`
        : `${lv.leaveType} (${lv.startDate} → ${lv.endDate})`,
      status: 'On Leave',
      initials: getInitials(lv.employeeName),
      bg: palette[idx % palette.length],
    }));

    if (onLeaveList.length === 0) {
      liveEmployees
        .filter((e) => e.status === 'On Leave')
        .slice(0, 2)
        .forEach((emp, idx) => {
          onLeaveIds.add(String(emp.id));
          onLeaveList.push({
            name: emp.fullName,
            role: `${emp.departmentName || emp.jobTitle || 'CGCC'}`,
            status: 'On Leave',
            initials: getInitials(emp.fullName),
            bg: palette[idx % palette.length],
          });
        });
    }

    const activeRoster = liveEmployees
      .filter((e) => !onLeaveIds.has(String(e.id)))
      .slice(0, 4)
      .map((emp, idx) => {
        const log = attendanceLogs.find(
          (r) => String(r.employeeId) === String(emp.id) || r.employeeStaffId === emp.staffId
        );
        return {
          name: emp.fullName,
          role: emp.departmentName || emp.jobTitle || 'Citadel Staff',
          status: log ? log.status : emp.status,
          initials: getInitials(emp.fullName),
          bg: palette[(idx + 1) % palette.length],
        };
      });

    return { onLeavePresence: onLeaveList, activeTeamPresence: activeRoster };
  }, [liveEmployees, liveLeaves, attendanceLogs]);

  // Pending Governance Actions
  const pendingActions = [
    {
      id: 'act-1',
      title: 'Blessing Okafor - Casual Leave (2 Days)',
      subtitle: 'CGCC • People, Culture & Change Department',
      priority: 'High',
      module: 'leave' as NavModule,
    },
    {
      id: 'act-2',
      title: 'Review Staff Dossier: Michael Babatunde',
      subtitle: 'Citadel Holdings • Retail Store Assistant',
      priority: 'High',
      module: 'employees' as NavModule,
    },
    {
      id: 'act-3',
      title: 'Verify NYSC Discharge Certificate: Kelechi Eze',
      subtitle: 'CGCC • Media & Protocol Wing',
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

  const weeklyAttendanceData = [
    { day: 'Mon', rate: 92, isToday: false },
    { day: 'Tue', rate: 96, isToday: false },
    { day: 'Wed', rate: 94, isToday: true },
    { day: 'Thu', rate: 91, isToday: false },
    { day: 'Fri', rate: 89, isToday: false },
  ];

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
    showToast(`Birthday greeting sent to ${name}!`);
  };

  const handleExportReport = () => {
    showToast('Workforce Executive Summary Report exported successfully (PDF/CSV).');
  };

  const handleAddNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (currentUser.role === 'VIEWER') {
      showToast('Read-only accounts cannot publish team notes.');
      return;
    }
    if (!newNoteTitle.trim()) return;

    try {
      const created = await createTeamNote({
        title: newNoteTitle.trim(),
        category: newNoteCategory,
        description: newNoteDesc.trim() || 'Operational task update.',
        collaborators: newNoteCollab.trim() ? `Collaborate with ${newNoteCollab.trim()}` : `Posted by ${currentUser.name}`,
        avatars: buildNoteAvatars(currentUser.name, newNoteCollab),
      });

      setTeamNotes((prev) => [created, ...prev.filter((n) => n.id !== created.id)]);
      setIsAddNoteModalOpen(false);
      setNewNoteTitle('');
      setNewNoteDesc('');
      showToast('Team note successfully published.');
    } catch (err: any) {
      showToast(err?.message || 'Unable to publish team note.');
    }
  };

  return (
    <ErrorBoundary fallbackTitle="Dashboard Unavailable">
      <div className="space-y-6 pb-12 font-sans antialiased text-slate-900" data-testid="dashboard-view">
        {/* Toast Notification */}
        {toastMessage && (
          <div role="status" className="fixed bottom-6 right-6 z-50 bg-[#0B1F3A] text-white px-4 py-3 rounded-xl shadow-xl flex items-center gap-2.5 text-xs font-bold animate-slide-up border border-slate-700">
            <CheckCircle2 className="w-4 h-4 text-white" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* ======================================================== */}
        {/* 2-COLUMN ENTERPRISE DASHBOARD MATCHING HRIVIO REFERENCE   */}
        {/* ======================================================== */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* ======================================================== */}
          {/* LEFT MAJOR COLUMN (8 OF 12 COLS - ~67% WIDTH)            */}
          {/* ======================================================== */}
          <div className="lg:col-span-8 space-y-5">
            {/* Executive Greeting Header */}
            <div>
              <h1 className="font-display text-2xl sm:text-[28px] font-bold text-slate-900 tracking-tight leading-tight">
                {greeting}, {greetingName}
              </h1>
              <p className="text-xs text-slate-500 mt-1">
                People, Culture &amp; Performance &middot; Workforce Overview
              </p>
            </div>

            {/* 3 Summary Stat Cards in a row */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* Card 1: Total Employees */}
              <StatCard
                title="Total Employees"
                value={totalEmployeesDisplay}
                icon={Users}
                trend={{ value: '+20%', isPositive: true, label: 'This Month' }}
                onClick={() => onNavigate('employees')}
                dataTestId="stat-total-employees"
              />

              {/* Card 2: Today Attendance */}
              <StatCard
                title="Today Attendance"
                value={attendanceRateDisplay}
                icon={Clock}
                trend={{
                  value: attendanceLateCount > 0 ? `${attendanceLateCount} late` : 'On time',
                  isPositive: attendanceLateCount === 0,
                  label: `${attendanceLogs.length} log(s)`,
                }}
                onClick={() => onNavigate('attendance')}
                dataTestId="stat-attendance"
              />

              {/* Card 3: Active Staff / On Leave Today */}
              <StatCard
                title="On Leave Today"
                value={onLeavePresence.length}
                icon={UserCheck}
                supportingText={
                  <>
                    <span className="font-black text-emerald-600 whitespace-nowrap">
                      {activeStaffDisplay} Active Staff
                    </span>
                    <span className="text-slate-400 font-medium">•</span>
                    <span className="text-slate-500 font-medium whitespace-nowrap">
                      {newHiresCount} New Hires
                    </span>
                  </>
                }
                onClick={() => onNavigate('directory')}
                dataTestId="stat-active-staff"
              />
            </div>

            {/* Active Projects Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-900 tracking-tight">Active Projects</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('projects')}
                  data-testid="projects-view-all"
                  className="text-xs font-medium text-slate-500 hover:text-[#174EA6] transition cursor-pointer"
                >
                  View all
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {activeProjects.map((proj) => (
                  <div
                    key={proj.id}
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
                    className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col justify-between transition-all duration-150 hover:shadow-[0_4px_12px_rgba(15,23,42,0.05)] hover:border-[#174EA6]/35 cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6]/30 select-none"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13px] font-semibold text-slate-900 group-hover:text-[#174EA6] transition">
                          {proj.title}
                        </h3>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#174EA6] transition shrink-0" aria-hidden="true" />
                      </div>
                      <p className="text-xs text-slate-500 mt-1.5 leading-relaxed line-clamp-2">
                        {proj.subtitle}
                      </p>

                      <div className="mt-3.5 flex items-center justify-between text-xs font-medium">
                        <div className="flex items-center gap-1.5 text-slate-500">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          <span>{proj.dueDate}</span>
                        </div>
                        <StatusPill
                          status={proj.priority === 'High' ? 'high' : 'medium'}
                          label={proj.priority}
                          showDot
                          size="sm"
                        />
                      </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                      <div className="flex -space-x-1.5 overflow-hidden">
                        {proj.assignees.map((asgn, idx) => (
                          <InitialsAvatar
                            key={idx}
                            initials={asgn.initials}
                            name={asgn.name}
                            bgClass={asgn.bg}
                            sizeClass="w-6 h-6 text-[10px]"
                          />
                        ))}
                      </div>

                      <div className="flex items-center gap-2.5 text-xs text-slate-500 font-medium tabular-nums">
                        <span className="flex items-center gap-1">
                          <span>{proj.commentsCount}</span>
                          <MessageSquare className="w-3 h-3 text-slate-400" />
                        </span>
                        <span className="flex items-center gap-1">
                          <span>{proj.attachmentsCount}</span>
                          <Paperclip className="w-3 h-3 text-slate-400" />
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Team Presence Tracker (Left) & Team Notes (Right) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Team Presence Tracker */}
              <div
                data-testid="team-presence-card"
                className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-semibold text-slate-900 tracking-tight">Team Presence Tracker</h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('attendance')}
                    className="text-xs font-medium text-slate-500 hover:text-[#174EA6] transition cursor-pointer"
                  >
                    View all
                  </button>
                </div>

                <div className="space-y-4">
                  <div>
                    <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest block mb-2">
                      On Leave ({onLeavePresence.length})
                    </span>
                    {onLeavePresence.length > 0 ? (
                      <div className="divide-y divide-slate-100 border-t border-slate-100">
                        {onLeavePresence.map((mem, idx) => (
                          <div key={idx} className="flex items-center justify-between py-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <InitialsAvatar
                                initials={mem.initials}
                                name={mem.name}
                                bgClass={mem.bg}
                                sizeClass="w-7 h-7 text-[10px]"
                              />
                              <div className="min-w-0">
                                <h4 className="text-xs font-semibold text-slate-900 truncate">{mem.name}</h4>
                                <p className="text-[11px] text-slate-500 truncate">{mem.role}</p>
                              </div>
                            </div>
                            <StatusPill status="on-leave" label="On Leave" showDot size="sm" />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 py-2 border-t border-slate-100">
                        No staff currently on approved leave.
                      </p>
                    )}
                  </div>

                  <div>
                    <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest block mb-2">
                      Active Roster ({activeTeamPresence.length})
                    </span>
                    <div className="divide-y divide-slate-100 border-t border-slate-100">
                      {activeTeamPresence.map((mem, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between py-2.5 hover:bg-slate-50/80 px-1.5 -mx-1.5 rounded-lg transition"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <InitialsAvatar
                              initials={mem.initials}
                              name={mem.name}
                              bgClass={mem.bg}
                              sizeClass="w-7 h-7 text-[10px]"
                            />
                            <div className="min-w-0">
                              <h4 className="text-xs font-semibold text-slate-900 leading-none truncate">{mem.name}</h4>
                              <p className="text-[11px] text-slate-500 mt-1 truncate">{mem.role}</p>
                            </div>
                          </div>
                          <StatusPill
                            status={mem.status === 'Late' ? 'away' : 'confirmed'}
                            label={mem.status}
                            showDot
                            size="sm"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Team Notes */}
              <div
                data-testid="team-notes-card"
                className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <h2 className="font-display text-sm font-semibold text-slate-900 tracking-tight">Team Notes</h2>
                    <button
                      type="button"
                      onClick={() => setIsAddNoteModalOpen(true)}
                      data-testid="add-note-btn"
                      className="text-xs font-semibold text-[#174EA6] hover:underline flex items-center gap-1 transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Note</span>
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {teamNotes.map((note) => (
                      <div
                        key={note.id}
                        className="py-3.5 first:pt-3 last:pb-0 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-xs font-semibold text-slate-900">{note.title}</h4>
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
                        <p className="text-xs text-slate-600 leading-relaxed">
                          {note.description}
                        </p>
                        <div className="flex items-center gap-2 pt-0.5 text-xs">
                          <div className="flex -space-x-1.5 overflow-hidden">
                            {note.avatars.map((av, i) => (
                              <InitialsAvatar
                                key={i}
                                initials={av.initials}
                                name={av.name}
                                bgClass={av.bg}
                                sizeClass="w-5 h-5 text-[9px]"
                              />
                            ))}
                          </div>
                          <span className="font-medium text-slate-500 text-[11px]">
                            {note.collaborators}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Biometric Attendance Weekly Trends Bar Chart */}
            <div className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-[#174EA6]" />
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Biometric Attendance Weekly Trends
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Weekday punctuality and biometric check-in summary across Citadel units.
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onNavigate('attendance')}
                    className="text-xs font-medium text-slate-500 hover:text-[#174EA6] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>Details</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* 5-Day Columns */}
              <div className="grid grid-cols-5 gap-3 pt-2 pb-1">
                {weeklyAttendanceData.map((d) => {
                  const isActive = activeAttendanceDay === d.day;
                  return (
                    <button
                      type="button"
                      key={d.day}
                      onClick={() => setActiveAttendanceDay(d.day as any)}
                      className={`flex flex-col items-center group cursor-pointer transition p-2 rounded-lg ${
                        isActive ? 'bg-slate-50 ring-1 ring-slate-200/80' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <span className="text-xs font-semibold text-slate-900 mb-1.5 tabular-nums">
                        {d.rate}%
                      </span>

                      <div className="w-10 sm:w-12 h-24 bg-slate-100/90 rounded-lg overflow-hidden flex flex-col justify-end p-1">
                        <div
                          style={{ height: `${d.rate}%` }}
                          className={`w-full rounded-md transition-all duration-500 ${
                            d.isToday ? 'bg-[#174EA6]' : 'bg-slate-400'
                          }`}
                        />
                      </div>

                      <div className="mt-2 text-center">
                        <span className={`text-xs block ${d.isToday ? 'font-bold text-[#174EA6]' : 'font-medium text-slate-600'}`}>
                          {d.day}
                        </span>
                        {d.isToday && (
                          <span className="block mt-0.5 text-[10px] font-semibold text-[#174EA6]">
                            Today
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Workforce Distribution by Entity */}
            <div className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-[#174EA6]" />
                    <span>Citadel Workforce Distribution</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Personnel distribution across entities.
                  </p>
                </div>
                <span className="text-xs font-mono font-semibold text-slate-600 tabular-nums">
                  {totalEmployeesDisplay} staff
                </span>
              </div>

              <div className="space-y-3">
                {liveEntities.length > 0 && liveEmployees.length > 0 ? (
                  liveEntities.map((ent, idx) => {
                    const count = liveEmployees.filter(
                      (e) =>
                        String(e.entityId) === String(ent.id) ||
                        (e.entityName && e.entityName.includes(ent.shortCode))
                    ).length;
                    const pct =
                      liveEmployees.length > 0
                        ? Math.round((count / liveEmployees.length) * 1000) / 10
                        : 0;
                    const barColors = ['bg-[#0B1F3A]', 'bg-[#174EA6]', 'bg-slate-500'];
                    return (
                      <div key={ent.id}>
                        <div className="flex justify-between text-xs mb-1 font-semibold">
                          <span className="text-slate-700">
                            {ent.name.includes(`(${ent.shortCode})`)
                              ? ent.name
                              : `${ent.name} (${ent.shortCode})`}
                          </span>
                          <span className="font-mono font-bold text-slate-900 tabular-nums">
                            {count} Staff ({pct}%)
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${barColors[idx % barColors.length]}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <>
                    <div>
                      <div className="flex justify-between text-xs mb-1 font-semibold">
                        <span className="text-slate-700">Citadel Global Community Church (CGCC)</span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">82 Staff (57.0%)</span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-[#0B1F3A] rounded-full" style={{ width: '57%' }} />
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between text-xs mb-1 font-semibold">
                        <span className="text-slate-700">Citadel School of Government (CSOG)</span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">28 Staff (19.4%)</span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-[#174EA6] rounded-full" style={{ width: '19.4%' }} />
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between text-xs mb-1 font-semibold">
                        <span className="text-slate-700">Citadel Holdings (Commercial Units)</span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">34 Staff (23.6%)</span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-slate-500 rounded-full" style={{ width: '23.6%' }} />
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* ======================================================== */}
          {/* RIGHT MINOR COLUMN (4 OF 12 COLS - ~33% WIDTH)           */}
          {/* ======================================================== */}
          <div className="lg:col-span-4 space-y-5">
            {/* Top Action Buttons */}
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={handleExportReport}
                data-testid="export-report-btn"
                className="px-3.5 py-2 rounded-lg bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>Export Report</span>
              </button>

              <button
                type="button"
                onClick={() => setIsQuickActionsOpen(true)}
                data-testid="quick-actions-btn"
                className="px-4 py-2 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold flex items-center gap-1.5 transition active:scale-[0.98] cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-white" />
                <span>Quick Actions</span>
              </button>
            </div>

            {/* Leave Balance Card */}
            <div
              data-testid="leave-balance-card"
              className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4"
            >
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#174EA6]" />
                <h3 className="font-display text-sm font-semibold text-slate-900">Personal Leave Balance</h3>
              </div>

              {/* Semicircular Gauge Chart via ProgressRing component */}
              <div className="my-2 flex flex-col items-center justify-center">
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
                  const total = ownBal ? Number(ownBal.total_days) : 21;
                  const rem = ownBal ? Math.max(0, Number(ownBal.remaining_days)) : 21;
                  const pct = total > 0 ? Math.round((rem / total) * 100) : 100;
                  return (
                    <ProgressRing
                      value={pct}
                      max={100}
                      label={`${pct}%`}
                      subtext={`${rem} out of ${total}`}
                      type="semicircle"
                      strokeColor="#174EA6"
                    />
                  );
                })()}
              </div>

              {/* Recent Leave Requests List */}
              <div className="divide-y divide-slate-100 pt-2 border-t border-slate-100 text-xs">
                {liveLeaves.length > 0 ? (
                  liveLeaves.slice(0, 3).map((lv) => {
                    const statusType = lv.status === 'Approved' ? 'confirmed' : lv.status === 'Rejected' ? 'rejected' : 'pending';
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
                        className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2 px-1.5 -mx-1.5 rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6]/30"
                      >
                        <span className="text-xs font-medium text-slate-700">
                          {lv.startDate ? new Date(lv.startDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Oct 28'} &middot; {lv.leaveType}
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
                      className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2 px-1.5 -mx-1.5 rounded-lg transition"
                    >
                      <span className="text-xs font-medium text-slate-700">Oct 28 &middot; Annual</span>
                      <StatusPill status="pending" label="Pending" size="sm" />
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
                      className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2 px-1.5 -mx-1.5 rounded-lg transition"
                    >
                      <span className="text-xs font-medium text-slate-700">Oct 25 &middot; Casual</span>
                      <StatusPill status="confirmed" label="Confirmed" size="sm" />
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
                      className="flex items-center justify-between cursor-pointer hover:bg-slate-50 py-2 px-1.5 -mx-1.5 rounded-lg transition"
                    >
                      <span className="text-xs font-medium text-slate-700">Oct 18 &middot; Study</span>
                      <StatusPill status="rejected" label="Rejected" size="sm" />
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Schedule Card via ScheduleCalendar component */}
            <ScheduleCalendar
              onViewAll={() => onNavigate('calendar')}
              onSelectEvent={(evt) => showToast(`Selected: ${evt.title} (${evt.time})`)}
            />

            {/* Upcoming Birthdays Card */}
            <div className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Cake className="w-4 h-4 text-[#174EA6]" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">Upcoming Birthdays</h3>
                </div>
                <span className="text-[11px] font-medium text-slate-400 tabular-nums">
                  {upcomingBirthdays.length} upcoming
                </span>
              </div>

              <div className="divide-y divide-slate-100">
                {upcomingBirthdays.map((b) => {
                  const isWished = wishedBirthday[b.id];
                  return (
                    <div
                      key={b.id}
                      className="py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded-full bg-slate-100 text-slate-700 font-semibold flex items-center justify-center text-[10px] shrink-0 border border-slate-200">
                          {b.initials}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 truncate">{b.name}</p>
                          <span className="text-[11px] text-slate-500 block truncate">
                            {b.date} &middot; {b.milestone}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSendWish(b.id, b.name)}
                        disabled={isWished}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 transition shrink-0 cursor-pointer ${
                          isWished
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-50 hover:bg-[#EFF6FF] text-[#174EA6] border border-slate-200/90'
                        }`}
                      >
                        {isWished ? 'Wished' : 'Send Wish'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Pending Approvals Queue */}
            <div className="bg-white rounded-xl border border-slate-200/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3">
              {(() => {
                const hrQueue = liveLeaves.filter(
                  (l) =>
                    l.approvalStage === 'HR' &&
                    (l.status === 'Pending Review' || l.status === 'Submitted')
                );
                const mgrCount = liveLeaves.filter(
                  (l) =>
                    (l.approvalStage === 'MANAGER' || l.approvalStage === 'LINE_MANAGER') &&
                    l.status === 'Submitted'
                ).length;

                if (hasLoadedOnce && (liveLeaves.length > 0 || liveEmployees.length > 0)) {
                  return (
                    <>
                      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-[#174EA6]" />
                          <h3 className="font-display text-sm font-semibold text-slate-900">
                            Stage 2 HR Approvals
                          </h3>
                        </div>
                        <span className="text-xs font-mono font-semibold text-[#174EA6] tabular-nums">
                          {hrQueue.length} ready
                        </span>
                      </div>
                      {hrQueue.length > 0 ? (
                        <div className="divide-y divide-slate-100">
                          {hrQueue.slice(0, 4).map((lv) => (
                            <div
                              key={lv.id}
                              className="py-3 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-semibold text-slate-900 block truncate">
                                  {lv.employeeName} &mdash; {lv.leaveType}
                                </span>
                                <span className="text-[11px] text-slate-500 block truncate">
                                  {lv.startDate} &rarr; {lv.endDate} ({lv.totalDays}d) &middot; Mgr:{' '}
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
                                  className="px-2 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/80 text-[11px] font-semibold cursor-pointer transition"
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
                                  className="px-2.5 py-1 rounded-md bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-[11px] font-semibold cursor-pointer transition"
                                >
                                  Approve
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500 py-2">
                          No requests currently awaiting HR final approval.
                          {mgrCount > 0
                            ? ` (${mgrCount} awaiting Stage 1 Manager review.)`
                            : ''}
                        </p>
                      )}
                    </>
                  );
                }

                return (
                  <>
                    <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-[#174EA6]" />
                        <h3 className="font-display text-sm font-semibold text-slate-900">
                          Pending Approvals Queue
                        </h3>
                      </div>
                      <span className="text-xs font-mono font-semibold text-[#174EA6] tabular-nums">
                        {pendingActions.filter((a) => !resolvedActions[a.id]).length} pending
                      </span>
                    </div>

                    <div className="divide-y divide-slate-100">
                      {pendingActions.map((act) => {
                        const isResolved = resolvedActions[act.id];
                        return (
                          <div
                            key={act.id}
                            className={`py-3 flex items-center justify-between gap-3 text-xs ${
                              isResolved ? 'opacity-40 line-through' : ''
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-slate-900">{act.title}</span>
                                <StatusPill status="high" label={act.priority} size="sm" />
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {act.subtitle}
                              </p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleResolveAction(act.id, act.title)}
                                disabled={isResolved}
                                className={`px-3 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                                  isResolved
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-[#174EA6] text-white hover:bg-[#0B1F3A]'
                                }`}
                              >
                                {isResolved ? 'Resolved' : 'Approve'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        {/* Quick Actions Drawer / Modal */}
        {isQuickActionsOpen && (
          <div
            data-testid="quick-actions-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Citadel People Hub Quick Actions"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setIsQuickActionsOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
          >
            <div className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[90vh] flex flex-col">
              <div className="bg-[#0B1F3A] text-white p-5 relative border-b border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsQuickActionsOpen(false)}
                  aria-label="Close Quick Actions"
                  className="absolute top-4 right-4 text-slate-300 hover:text-white p-1 rounded-lg hover:bg-white/10 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Zap className="w-4 h-4 text-white" />
                  <span>Citadel People Hub — Quick Actions</span>
                </h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  Frequently executed People, Culture &amp; Operations administrative workflows.
                </p>
              </div>

              <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs overflow-y-auto flex-1">
                <button
                  onClick={() => {
                    setIsQuickActionsOpen(false);
                    onOpenLeaveModal();
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6] hover:bg-slate-50 transition text-left space-y-1 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1F3A] flex items-center justify-center border border-slate-200 group-hover:bg-[#174EA6] group-hover:text-white transition">
                    <CalendarDays className="w-4 h-4" />
                  </div>
                  <h4 className="font-bold text-slate-900">Apply for Leave</h4>
                  <p className="text-xs text-slate-500 font-medium">Casual, Annual or Sick leave application</p>
                </button>

                <button
                  onClick={() => {
                    setIsQuickActionsOpen(false);
                    onOpenAddEmployee();
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6] hover:bg-slate-50 transition text-left space-y-1 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1F3A] flex items-center justify-center border border-slate-200 group-hover:bg-[#174EA6] group-hover:text-white transition">
                    <Users className="w-4 h-4" />
                  </div>
                  <h4 className="font-bold text-slate-900">Add New Employee</h4>
                  <p className="text-xs text-slate-500 font-medium">PCCM 5-step personnel enrollment</p>
                </button>

                <button
                  onClick={() => {
                    setIsQuickActionsOpen(false);
                    onNavigate('attendance');
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6] hover:bg-slate-50 transition text-left space-y-1 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1F3A] flex items-center justify-center border border-slate-200 group-hover:bg-[#174EA6] group-hover:text-white transition">
                    <Clock className="w-4 h-4" />
                  </div>
                  <h4 className="font-bold text-slate-900">Attendance Telemetry</h4>
                  <p className="text-xs text-slate-500 font-medium">Biometric Gatehouse reader logs</p>
                </button>

                <button
                  onClick={() => {
                    setIsQuickActionsOpen(false);
                    onNavigate('documents');
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6] hover:bg-slate-50 transition text-left space-y-1 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1F3A] flex items-center justify-center border border-slate-200 group-hover:bg-[#174EA6] group-hover:text-white transition">
                    <Download className="w-4 h-4" />
                  </div>
                  <h4 className="font-bold text-slate-900">Upload Policy</h4>
                  <p className="text-xs text-slate-500 font-medium">Publish handbook or code of conduct</p>
                </button>

                <button
                  onClick={() => {
                    setIsQuickActionsOpen(false);
                    setIsAddNoteModalOpen(true);
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6] hover:bg-slate-50 transition text-left space-y-1 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1F3A] flex items-center justify-center border border-slate-200 group-hover:bg-[#174EA6] group-hover:text-white transition">
                    <StickyNote className="w-4 h-4" />
                  </div>
                  <h4 className="font-bold text-slate-900">Add Team Note</h4>
                  <p className="text-xs text-slate-500 font-medium">Share operational handover note</p>
                </button>

                <button
                  onClick={() => {
                    setIsQuickActionsOpen(false);
                    onNavigate('reports');
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-[#174EA6] hover:bg-slate-50 transition text-left space-y-1 group"
                >
                  <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1F3A] flex items-center justify-center border border-slate-200 group-hover:bg-[#174EA6] group-hover:text-white transition">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <h4 className="font-bold text-slate-900">Workforce Census</h4>
                  <p className="text-xs text-slate-500 font-medium">Export census report in CSV/PDF</p>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Add Team Note Modal */}
        {isAddNoteModalOpen && (
          <div
            data-testid="add-note-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Add Team Note"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setIsAddNoteModalOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
          >
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[90vh] flex flex-col">
              <div className="bg-[#0B1F3A] text-white p-5 relative border-b border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAddNoteModalOpen(false)}
                  aria-label="Close Add Team Note Modal"
                  className="absolute top-4 right-4 text-slate-300 hover:text-white p-1 rounded-lg hover:bg-white/10 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <StickyNote className="w-4 h-4 text-white" />
                  <span>Add Team Note</span>
                </h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  Share an operational update or handover task with the team.
                </p>
              </div>

              <form onSubmit={handleAddNoteSubmit} className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
                <div>
                  <label className="block text-slate-800 font-bold mb-1">Note Title *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Employee Onboarding"
                    value={newNoteTitle}
                    onChange={(e) => setNewNoteTitle(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-900 font-medium placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6]"
                  />
                </div>

                <div>
                  <label className="block text-slate-800 font-bold mb-1">Status Category</label>
                  <select
                    value={newNoteCategory}
                    onChange={(e) => setNewNoteCategory(e.target.value as any)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-900 font-bold focus:outline-none focus:border-[#174EA6] bg-white"
                  >
                    <option value="Incoming">Incoming</option>
                    <option value="Ongoing">Ongoing</option>
                    <option value="In Progress">In Progress</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-800 font-bold mb-1">Description</label>
                  <textarea
                    rows={3}
                    required
                    placeholder="Describe the operational action item..."
                    value={newNoteDesc}
                    onChange={(e) => setNewNoteDesc(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-900 font-medium placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6]"
                  />
                </div>

                <div>
                  <label className="block text-slate-800 font-bold mb-1">Collaborators (Names)</label>
                  <input
                    type="text"
                    placeholder="e.g. Mia, Harper"
                    value={newNoteCollab}
                    onChange={(e) => setNewNoteCollab(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 text-slate-900 font-medium placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6]"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsAddNoteModalOpen(false)}
                    className="px-4 py-2 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition cursor-pointer"
                  >
                    Save Note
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
