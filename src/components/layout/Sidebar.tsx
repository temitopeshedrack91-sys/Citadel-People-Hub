import React from 'react';
import {
  LayoutDashboard,
  Users,
  FolderTree,
  Banknote,
  CalendarDays,
  Clock,
  Briefcase,
  UserPlus,
  Award,
  FileText,
  Calendar,
  BarChart3,
  Bell,
  Cpu,
  Settings,
  ShieldCheck,
  Sparkles,
  UserRoundX,
  ChevronRight,
  ChevronsRight,
  ChevronsLeft,
  Contact,
  Plus,
  LogOut,
  SlidersHorizontal,
  StickyNote,
  HelpCircle,
  ReceiptText,
  KeyRound,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { leaveRepository } from '../../services';
import { CitadelLogo } from '../brand/CitadelLogo';
import { canAccessModule, canPerformAction, filterLeaveRequestsForUser, isBusinessHeadUser, isHrOrAdminUser, isManagerUser } from '../../utils/rbac';

export type NavModule =
  | 'dashboard'
  | 'employees'
  | 'directory'
  | 'leave'
  | 'attendance'
  | 'projects'
  | 'payroll'
  | 'claims'
  | 'calendar'
  | 'team-notes'
  | 'recruitment'
  | 'onboarding'
  | 'offboarding'
  | 'performance'
  | 'documents'
  | 'reports'
  | 'notifications'
  | 'integrations'
  | 'ai-assistant'
  | 'settings'
  | 'access-control'
  | 'audit-logs'
  | 'governance'
  | 'approvals'
  | 'birthdays';

interface SidebarProps {
  currentModule: NavModule;
  onSelectModule: (mod: NavModule) => void;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onOpenAddEmployee?: () => void;
  onOpenLoginModal?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentModule,
  onSelectModule,
  isOpenMobile,
  onCloseMobile,
  isCollapsed = false,
  onToggleCollapse,
  onOpenAddEmployee,
  onOpenLoginModal,
}) => {
  const { currentRole, currentUser, logout } = useAuth();

  const canManageEmployees = canPerformAction(currentUser, 'manage_employees').allowed;
  const [pendingLeaveCount, setPendingLeaveCount] = React.useState<number>(0);

  const loadPendingLeaveCount = React.useCallback(async () => {
    if (import.meta.env.MODE === 'test') return;
    if (!canAccessModule(currentUser, 'leave') || currentUser.role === 'VIEWER') {
      setPendingLeaveCount(0);
      return;
    }
    try {
      const list = await leaveRepository.getAll();
      const scopedList = filterLeaveRequestsForUser(currentUser, list);
      const actorId = String(currentUser.employeeId || currentUser.id || '');
      const isHr = isHrOrAdminUser(currentUser);
      const isBizHead = isBusinessHeadUser(currentUser);
      const isMgr = isManagerUser(currentUser);
      const actionable = scopedList.filter((req) => {
        const isOpen = req.status === 'Submitted' || req.status === 'Pending Review';
        if (!isOpen) return false;
        const stage = req.approvalStage || (req.status === 'Pending Review' ? 'HR' : 'MANAGER');
        if (isHr) return stage === 'HR' || req.status === 'Pending Review';
        if (isBizHead) {
          return Boolean(actorId) && String(req.employeeId) !== actorId;
        }
        if (isMgr) {
          return (
            (stage === 'MANAGER' || stage === 'LINE_MANAGER') &&
            Boolean(actorId) &&
            String(req.employeeId) !== actorId
          );
        }
        return Boolean(actorId) && String(req.employeeId) === actorId;
      });
      setPendingLeaveCount(actionable.length);
    } catch {
      setPendingLeaveCount(0);
    }
  }, [currentUser]);

  const leaveReloadTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    void loadPendingLeaveCount();
    return () => {
      if (leaveReloadTimerRef.current) {
        clearTimeout(leaveReloadTimerRef.current);
        leaveReloadTimerRef.current = null;
      }
    };
  }, [loadPendingLeaveCount]);

  useRealtimeTable('leave_requests', () => {
    if (leaveReloadTimerRef.current) {
      clearTimeout(leaveReloadTimerRef.current);
    }
    leaveReloadTimerRef.current = setTimeout(() => {
      leaveReloadTimerRef.current = null;
      void loadPendingLeaveCount();
    }, 200);
  });

  React.useEffect(() => {
    if (!isOpenMobile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpenMobile, onCloseMobile]);

  // Navigation structured into MENU, OPERATIONS, and SUPPORT with centralized RBAC visibility
  const navSections = [
    {
      label: 'MENU',
      items: [
        {
          id: 'dashboard' as NavModule,
          label: 'Dashboard',
          icon: LayoutDashboard,
          visible: canAccessModule(currentUser || currentRole, 'dashboard'),
        },
        {
          id: 'employees' as NavModule,
          label: 'Employees',
          icon: Users,
          visible: canAccessModule(currentUser || currentRole, 'employees'),
        },
        {
          id: 'attendance' as NavModule,
          label: 'Attendance',
          icon: Clock,
          visible: canAccessModule(currentUser || currentRole, 'attendance'),
        },
        {
          id: 'leave' as NavModule,
          label: 'Leave',
          icon: CalendarDays,
          visible: canAccessModule(currentUser || currentRole, 'leave'),
          badge: pendingLeaveCount > 0 ? String(pendingLeaveCount) : undefined,
        },
        {
          id: 'projects' as NavModule,
          label: 'Projects',
          icon: FolderTree,
          visible: canAccessModule(currentUser || currentRole, 'projects'),
        },
        {
          id: 'payroll' as NavModule,
          label: 'Payroll',
          icon: Banknote,
          visible: canAccessModule(currentUser || currentRole, 'payroll'),
        },
        {
          id: 'claims' as NavModule,
          label: 'Claims & Expenses',
          icon: ReceiptText,
          visible: canAccessModule(currentUser || currentRole, 'claims'),
        },
      ],
    },
    {
      label: 'OPERATIONS',
      items: [
        {
          id: 'calendar' as NavModule,
          label: 'Calendar',
          icon: Calendar,
          visible: canAccessModule(currentUser || currentRole, 'calendar'),
        },
        {
          id: 'team-notes' as NavModule,
          label: 'Team Notes',
          icon: StickyNote,
          visible: canAccessModule(currentUser || currentRole, 'team-notes'),
        },
        {
          id: 'directory' as NavModule,
          label: 'Directory',
          icon: Contact,
          visible: canAccessModule(currentUser || currentRole, 'directory'),
        },
        {
          id: 'recruitment' as NavModule,
          label: 'Recruitment',
          icon: Briefcase,
          visible: canAccessModule(currentUser || currentRole, 'recruitment'),
        },
        {
          id: 'onboarding' as NavModule,
          label: 'Onboarding',
          icon: UserPlus,
          visible: canAccessModule(currentUser || currentRole, 'onboarding'),
        },
        {
          id: 'offboarding' as NavModule,
          label: 'Offboarding',
          icon: UserRoundX,
          visible: canAccessModule(currentUser || currentRole, 'offboarding'),
        },
        {
          id: 'documents' as NavModule,
          label: 'Documents',
          icon: FileText,
          visible: canAccessModule(currentUser || currentRole, 'documents'),
        },
        {
          id: 'performance' as NavModule,
          label: 'Performance',
          icon: Award,
          visible: canAccessModule(currentUser || currentRole, 'performance'),
        },
        {
          id: 'reports' as NavModule,
          label: 'Reports',
          icon: BarChart3,
          visible: canAccessModule(currentUser || currentRole, 'reports'),
        },
      ],
    },
    {
      label: 'SUPPORT & GOVERNANCE',
      items: [
        {
          id: 'governance' as NavModule,
          label: 'Governance Hub',
          icon: ShieldCheck,
          visible: canAccessModule(currentUser || currentRole, 'governance'),
        },
        {
          id: 'access-control' as NavModule,
          label: 'Access Control',
          icon: KeyRound,
          visible: canAccessModule(currentUser || currentRole, 'access-control'),
        },
        {
          id: 'settings' as NavModule,
          label: 'Settings',
          icon: Settings,
          visible: canAccessModule(currentUser || currentRole, 'settings'),
        },
        {
          id: 'integrations' as NavModule,
          label: 'Integrations',
          icon: SlidersHorizontal,
          visible: canAccessModule(currentUser || currentRole, 'integrations'),
        },
        {
          id: 'ai-assistant' as NavModule,
          label: 'Help & Assistant',
          icon: HelpCircle,
          visible: canAccessModule(currentUser || currentRole, 'ai-assistant'),
        },
        {
          id: 'audit-logs' as NavModule,
          label: 'Audit Trail',
          icon: ShieldCheck,
          visible: canAccessModule(currentUser || currentRole, 'audit-logs'),
        },
      ],
    },
  ];

  return (
    <>
      {/* Mobile Backdrop */}
      {isOpenMobile && (
        <div
          data-testid="sidebar-mobile-backdrop"
          className="fixed inset-0 z-40 bg-black/80 lg:hidden backdrop-blur-xs transition-opacity"
          onClick={onCloseMobile}
        />
      )}

      {/* Light Neutral #EAEAEA Sidebar Container with High-Contrast Dark Ink Text */}
      <aside
        id="citadel-hub-sidebar"
        data-testid="citadel-sidebar"
        className={`bg-[#EAEAEA] border-r border-[#D4D4D4] text-[#111827] flex flex-col shrink-0 transition-all duration-300 ease-in-out ${
          isCollapsed ? 'lg:w-20' : 'lg:w-64'
        } ${
          isOpenMobile
            ? 'fixed inset-y-0 left-0 z-50 w-64 shadow-2xl flex translate-x-0 overflow-hidden'
            : 'hidden lg:flex lg:sticky lg:top-16 lg:h-[calc(100vh-4rem)] lg:overflow-hidden'
        }`}
      >
        {/* Mobile Header */}
        <div className="h-16 px-4 border-b border-[#D4D4D4] flex items-center justify-between shrink-0 lg:hidden">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white text-[#0B1F3A] flex items-center justify-center shrink-0 border border-[#D4D4D4]">
              <CitadelLogo variant="mark" colorMode="light" className="h-5 w-5" />
            </div>
            <div className="flex flex-col">
              <span className="font-display text-xs font-bold text-[#0B1F3A] tracking-tight leading-none">
                Citadel People Hub
              </span>
              <span className="text-[10px] text-[#475569] font-semibold mt-0.5">
                Workforce Management
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            className="p-1.5 text-[#334155] hover:text-[#0B1F3A] rounded-lg hover:bg-white/75 transition"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Desktop Quick Collapse Bar */}
        <div
          className={`hidden lg:flex items-center border-b border-[#D4D4D4] shrink-0 ${
            isCollapsed ? 'py-3 px-2 justify-center' : 'py-2.5 px-4 justify-between'
          }`}
        >
          {!isCollapsed ? (
            <>
              <span className="text-[10px] font-bold uppercase text-[#475569] tracking-widest">
                Workspace
              </span>
              <button
                type="button"
                onClick={onToggleCollapse}
                className="p-1.5 rounded-lg text-[#334155] hover:text-[#0B1F3A] hover:bg-white/80 transition cursor-pointer"
                title="Collapse Sidebar (Ctrl+B)"
                aria-label="Collapse Sidebar"
              >
                <ChevronsLeft className="w-4 h-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="w-9 h-9 rounded-lg bg-white/80 hover:bg-white border border-[#D4D4D4] flex items-center justify-center text-[#334155] hover:text-[#0B1F3A] transition group cursor-pointer"
              title="Expand Sidebar (Ctrl+B)"
              aria-label="Expand Sidebar"
            >
              <ChevronsRight className="w-4 h-4 text-[#334155] group-hover:text-[#0B1F3A] transition" />
            </button>
          )}
        </div>

        {/* Navigation List */}
        <nav className={`flex-1 overflow-y-auto custom-scrollbar min-h-0 space-y-5 py-3.5 ${isCollapsed ? 'px-2' : 'px-3'}`}>
          {navSections.map((section, idx) => {
            const visibleItems = section.items.filter((item) => item.visible);
            if (visibleItems.length === 0) return null;

            return (
              <div key={idx} className="space-y-0.5">
                {!isCollapsed ? (
                  <div className="px-3 pb-1.5 text-[10px] font-bold text-[#475569] uppercase tracking-widest">
                    {section.label}
                  </div>
                ) : (
                  <div className="my-1.5 border-t border-[#D4D4D4]" />
                )}

                {visibleItems.map((item) => {
                  const isActive = currentModule === item.id;
                  const Icon = item.icon;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      id={`nav-item-${item.id}`}
                      data-testid={`nav-item-${item.id}`}
                      aria-current={isActive ? 'page' : undefined}
                      title={isCollapsed ? `${item.label}${item.badge ? ` (${item.badge})` : ''}` : undefined}
                      onClick={() => {
                        onSelectModule(item.id);
                        onCloseMobile();
                      }}
                      className={`relative w-full flex items-center rounded-lg text-[13px] transition-all duration-150 group cursor-pointer min-h-[38px] ${
                        isCollapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2'
                      } ${
                        isActive
                          ? 'bg-[#174EA6] text-white font-semibold border border-[#174EA6] shadow-xs'
                          : 'text-[#1E293B] font-semibold border border-transparent hover:bg-white/80 hover:text-[#0B1F3A]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 truncate">
                        <Icon
                          className={`w-4 h-4 shrink-0 transition-colors ${
                            isActive ? 'text-white' : 'text-[#475569] group-hover:text-[#174EA6]'
                          }`}
                        />
                        {!isCollapsed && <span className="truncate">{item.label}</span>}
                      </div>

                      {/* Quiet Tabular Pending Count */}
                      {!isCollapsed && item.badge && (
                        <span
                          className={`text-[11px] font-mono font-bold tabular-nums shrink-0 px-1.5 py-0.5 rounded-full ${
                            isActive
                              ? 'bg-white/20 text-white'
                              : 'bg-white text-[#174EA6] border border-[#D4D4D4]'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}

                      {/* Collapsed View Indicator for Pending Count */}
                      {isCollapsed && item.badge && !isActive && (
                        <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#174EA6]" />
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Bottom Actions Area */}
        <div className={`border-t border-[#D4D4D4] space-y-2 shrink-0 ${isCollapsed ? 'p-2' : 'p-3'}`}>
          {/* Add Employee Action (Restricted to Admin & HR Staff) */}
          {canManageEmployees && (
            <button
              type="button"
              onClick={() => {
                onOpenAddEmployee?.();
                onCloseMobile();
              }}
              data-testid="sidebar-add-employee-btn"
              title="Add New Employee"
              className={`w-full bg-[#174EA6] hover:bg-[#0B1F3A] text-white border border-[#174EA6] rounded-lg font-semibold flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer min-h-[40px] shadow-xs ${
                isCollapsed ? 'w-10 h-10 mx-auto p-0' : 'py-2 px-3 text-xs'
              }`}
            >
              <Plus className="w-4 h-4 stroke-[2.25]" />
              {!isCollapsed && <span>Add Employee</span>}
            </button>
          )}

          {/* Logout Button */}
          <button
            type="button"
            onClick={async () => {
              onCloseMobile();
              await logout();
            }}
            data-testid="sidebar-logout-btn"
            className={`w-full flex items-center text-xs font-semibold rounded-lg transition border min-h-[38px] group cursor-pointer ${
              isCollapsed
                ? 'w-10 h-10 mx-auto justify-center p-0 bg-white/80 hover:bg-white text-[#334155] hover:text-[#0B1F3A] border-[#D4D4D4] hover:border-[#94A3B8]'
                : 'justify-between px-3 py-2 bg-white/80 hover:bg-white text-[#1E293B] hover:text-[#0B1F3A] border-[#D4D4D4] hover:border-[#94A3B8]'
            }`}
            title="Log out of Citadel People Hub"
          >
            <div className="flex items-center gap-2.5 truncate">
              <LogOut className="w-4 h-4 text-[#475569] group-hover:text-[#0B1F3A] shrink-0 transition-colors" />
              {!isCollapsed && (
                <span className="truncate text-xs font-semibold text-[#111827] group-hover:text-[#0B1F3A] transition-colors">
                  Sign out
                </span>
              )}
            </div>
          </button>
        </div>
      </aside>
    </>
  );
};

export default Sidebar;
