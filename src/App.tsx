/**
 * ============================================================
 * PROJECT: Citadel People Hub
 *
 * ORIGINAL AUTHOR: Vincent Agber
 * GITHUB: https://github.com/vincentagber
 * REPOSITORY: https://github.com/vincentagber/Citadel-People-Hub
 *
 * COPYRIGHT: © 2026 Vincent Agber
 * ALL RIGHTS RESERVED.
 *
 * This software is the intellectual property of Vincent Agber.
 *
 * Unauthorized reproduction, redistribution, or modification
 * of this software is prohibited except as expressly permitted
 * by the applicable licence or written authorization.
 *
 * For licensing and modification permissions, contact:
 * vincent.agber@citadel.org
 *
 * ============================================================
 */

/**
 * Citadel People Hub
 * People • Culture • Performance • Growth
 * 
 * People, Culture & Change Management (PCCM) Platform
 * for Citadel Global Community Church (CGCC),
 * Citadel School of Government (CSOG), and Citadel Holdings.
 */

import React, { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Header } from './components/layout/Header';
import { Sidebar, NavModule } from './components/layout/Sidebar';
import { OfflineIndicator } from './components/pwa/OfflineIndicator';

// View modules
import { DashboardView } from './components/views/DashboardView';
import { EmployeeManagementView } from './components/views/EmployeeManagementView';
import { DirectoryView } from './components/views/DirectoryView';
import { LeaveManagementView } from './components/views/LeaveManagementView';
import { AttendanceView } from './components/views/AttendanceView';
import { RecruitmentView } from './components/views/RecruitmentView';
import { OnboardingView } from './components/views/OnboardingView';
import { PerformanceView } from './components/views/PerformanceView';
import { DocumentsView } from './components/views/DocumentsView';
import { CalendarView } from './components/views/CalendarView';
import { ReportsView } from './components/views/ReportsView';
import { NotificationsView } from './components/views/NotificationsView';
import { IntegrationsView } from './components/views/IntegrationsView';
import { SettingsView } from './components/views/SettingsView';
import { AccessControlView } from './components/views/AccessControlView';
import { AuditLogsView } from './components/views/AuditLogsView';
import { OffboardingView } from './components/views/OffboardingView';
import { AIAssistantView } from './components/views/AIAssistantView';
import { ProjectsView } from './components/views/ProjectsView';
import { TeamNotesView } from './components/views/TeamNotesView';
import { PayrollView } from './components/views/PayrollView';
import { ClaimManagementView } from './components/views/ClaimManagementView';
import { WorkbookHubView } from './components/views/WorkbookHubView';
import { LoginModal } from './components/auth/LoginModal';
import { AuthPage } from './components/auth/AuthPage';
import { AccessDeniedView } from './components/common/AccessDeniedView';
import { checkRouteAccess, isBusinessHeadUser, isManagerUser, isHrOrAdminUser } from './utils/rbac';

const VALID_MODULES: NavModule[] = [
  'dashboard', 'employees', 'directory', 'leave', 'attendance', 'projects', 'payroll', 'claims',
  'calendar', 'team-notes', 'recruitment', 'onboarding', 'offboarding',
  'performance', 'documents', 'reports', 'notifications', 'integrations',
  'ai-assistant', 'governance', 'settings', 'audit-logs', 'access-control'
];

const getInitialModule = (): NavModule => {
  if (typeof window !== 'undefined') {
    const hash = window.location.hash.replace('#', '') as NavModule;
    if (VALID_MODULES.includes(hash)) return hash;
  }
  return 'dashboard';
};

const MainAppLayout: React.FC = () => {
  const { backendEnabled, isAuthenticated, currentRole, currentUser } = useAuth();
  const shouldReduceMotion = useReducedMotion();
  const [currentModule, setCurrentModuleState] = useState<NavModule>(() => {
    const initial = getInitialModule();
    // Validate module access for the current user; fall back to dashboard if access denied
    const accessCheck = checkRouteAccess(currentUser, initial);
    return accessCheck.allowed ? initial : 'dashboard';
  });
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const setCurrentModule = (mod: NavModule) => {
    setCurrentModuleState(mod);
    if (typeof window !== 'undefined') {
      window.location.hash = mod;
    }
  };

  // Sync with hashchange events (back/forward navigation)
  React.useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace('#', '') as NavModule;
      let module = hash;
      // Validate module access for the current user; fall back to dashboard if access denied
      const accessCheck = checkRouteAccess(currentUser, module as NavModule);
      if (!accessCheck.allowed) {
        module = 'dashboard';
      }
      if (VALID_MODULES.includes(module)) {
        setCurrentModuleState(module);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [currentUser]);

  // Reset to dashboard on logout or when a newly signed-in role cannot access the previous route
  React.useEffect(() => {
    if (!isAuthenticated) {
      setCurrentModuleState('dashboard');
      if (typeof window !== 'undefined' && window.location.hash && window.location.hash !== '#dashboard') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      return;
    }
    const accessCheck = checkRouteAccess(currentUser, currentModule);
    if (!accessCheck.allowed) {
      setCurrentModuleState('dashboard');
      if (typeof window !== 'undefined') {
        window.location.hash = 'dashboard';
      }
    }
  }, [isAuthenticated, currentUser, currentModule]);

  // Desktop sidebar collapse state with localStorage persistence
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('citadel_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const toggleSidebarCollapse = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('citadel_sidebar_collapsed', String(next));
      } catch {}
      return next;
    });
  };

  // Keyboard shortcut: Ctrl+B or Cmd+B to toggle sidebar collapse
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebarCollapse();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Global modal triggers from Dashboard
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false);
  const [isAddEmployeeModalOpen, setIsAddEmployeeModalOpen] = useState(false);

  const getModuleTitle = (mod: NavModule): string => {
    switch (mod) {
      case 'dashboard':
        if (isHrOrAdminUser(currentUser)) return 'HR Executive Dashboard';
        if (isBusinessHeadUser(currentUser)) return `${currentUser.entityName || 'Entity'} Business Head Dashboard`;
        if (isManagerUser(currentUser)) return `${currentUser.departmentName || 'Team'} Manager Dashboard`;
        return 'Employee Dashboard';
      case 'employees':
        return 'Employees';
      case 'directory':
        return 'Directory';
      case 'leave':
        return 'Leave';
      case 'attendance':
        return 'Attendance';
      case 'recruitment':
        return 'Recruitment';
      case 'onboarding':
        return 'Onboarding';
      case 'offboarding':
        return 'Offboarding';
      case 'performance':
        return 'Performance';
      case 'documents':
        return 'Documents';
      case 'calendar':
        return 'Calendar';
      case 'reports':
        return 'Reports';
      case 'notifications':
        return 'Notifications';
      case 'integrations':
        return 'Integrations';
      case 'ai-assistant':
        return 'Help & Assistant';
      case 'settings':
        return 'Settings';
      case 'projects':
        return 'Citadel People Hub';
      case 'payroll':
        return 'Payroll & Compensation';
      case 'claims':
        return 'Claims & Expenses';
      case 'team-notes':
        return 'Team Notes';
      case 'governance':
        return 'Governance Hub';
      case 'audit-logs':
        return 'Audit Trail';
      case 'access-control':
        return 'Access Control';
      default:
        return 'Citadel People Hub';
    }
  };

  const renderActiveModule = () => {
    // 1. Centralized Route Guard: verifies module authorization based on user role
    const accessCheck = checkRouteAccess(currentUser, currentModule);
    if (!accessCheck.allowed) {
      return (
        <AccessDeniedView
          module={currentModule}
          status={accessCheck.status === 401 ? 401 : 403}
          reason={accessCheck.reason}
          onNavigateHome={() => setCurrentModule('dashboard')}
          onOpenLogin={() => {
            setLoginModalTab('signin');
            setIsLoginModalOpen(true);
          }}
        />
      );
    }

    switch (currentModule) {
      case 'dashboard':
        return (
          <DashboardView
            onNavigate={(mod) => setCurrentModule(mod)}
            onOpenLeaveModal={() => {
              setCurrentModule('leave');
              setIsLeaveModalOpen(true);
            }}
            onOpenAddEmployee={() => {
              setCurrentModule('employees');
              setIsAddEmployeeModalOpen(true);
            }}
          />
        );
      case 'employees':
        return (
          <EmployeeManagementView
            isAddModalOpen={isAddEmployeeModalOpen}
            onCloseAddModal={() => setIsAddEmployeeModalOpen(false)}
            onNavigate={(mod) => setCurrentModule(mod)}
          />
        );
      case 'directory':
        return <DirectoryView />;
      case 'leave':
        return (
          <LeaveManagementView
            isApplyModalOpen={isLeaveModalOpen}
            onCloseApplyModal={() => setIsLeaveModalOpen(false)}
          />
        );
      case 'attendance':
        return <AttendanceView />;
      case 'recruitment':
        return <RecruitmentView />;
      case 'onboarding':
        return <OnboardingView />;
      case 'offboarding':
        return <OffboardingView />;
      case 'performance':
        return <PerformanceView />;
      case 'documents':
        return <DocumentsView />;
      case 'calendar':
        return <CalendarView />;
      case 'reports':
        return <ReportsView />;
      case 'notifications':
        return <NotificationsView />;
      case 'integrations':
        return <IntegrationsView />;
      case 'ai-assistant':
        return <AIAssistantView />;
      case 'settings':
        return <SettingsView onNavigate={(mod) => setCurrentModule(mod)} />;
      case 'projects':
        return <ProjectsView />;
      case 'payroll':
        return <PayrollView />;
      case 'claims':
        return <ClaimManagementView />;
      case 'team-notes':
        return <TeamNotesView />;
      case 'governance':
        return <WorkbookHubView />;
      case 'audit-logs':
        return <AuditLogsView />;
      case 'access-control':
        return <AccessControlView />;
      default:
        return (
          <DashboardView
            onNavigate={(mod) => setCurrentModule(mod)}
            onOpenLeaveModal={() => setIsLeaveModalOpen(true)}
            onOpenAddEmployee={() => setIsAddEmployeeModalOpen(true)}
          />
        );
    }
  };

  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [loginModalTab, setLoginModalTab] = useState<'signin' | 'register' | 'personas'>('personas');

  if (!isAuthenticated) {
    return <AuthPage />;
  }

  return (
    <div className="min-h-screen bg-[#F6F7F9] flex flex-col font-sans text-slate-900">
      {/* 1. Full-Width Top Navigation Bar: Spans top of screen, never covered by sidebar */}
      <Header
        activeModuleTitle={getModuleTitle(currentModule)}
        activeModuleId={currentModule}
        onNavigate={(mod) => setCurrentModule(mod)}
        onToggleSidebar={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
        isSidebarCollapsed={isSidebarCollapsed}
        onToggleCollapse={toggleSidebarCollapse}
        onOpenNewTask={() => {
          setCurrentModule('projects');
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('trellis-open-new-task'));
          }, 60);
        }}
        onOpenLoginModal={() => {
          setLoginModalTab('personas');
          setIsLoginModalOpen(true);
        }}
      />

      {/* 2. Main Workspace: Flex container for Sidebar & Dynamic View */}
      <div className="flex flex-1 min-w-0">
        {/* Role-Aware Sidebar: sits naturally below Header, never covering it */}
        <Sidebar
          currentModule={currentModule}
          onSelectModule={(mod) => setCurrentModule(mod)}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapse}
          onOpenAddEmployee={() => {
            setCurrentModule('employees');
            setIsAddEmployeeModalOpen(true);
          }}
          onOpenLoginModal={() => {
            setLoginModalTab('personas');
            setIsLoginModalOpen(true);
          }}
        />

        {/* Dynamic View Area: sits cleanly to the right of the sidebar */}
        <div className="flex-1 min-w-0">
          <main className="w-full px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-7 min-w-0 overflow-x-hidden">
            <div className="w-full max-w-[1680px] mx-auto min-w-0">
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentModule}
                  initial={{ opacity: 0, y: shouldReduceMotion ? 0 : 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: shouldReduceMotion ? 0 : -4 }}
                  transition={{
                    duration: shouldReduceMotion ? 0.01 : 0.16,
                    ease: [0.23, 1, 0.32, 1],
                  }}
                >
                  {renderActiveModule()}
                </motion.div>
              </AnimatePresence>
            </div>
          </main>
        </div>
      </div>

      {/* Login & Role Switcher Modal */}
      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
        initialTab={loginModalTab}
      />

      {/* 4. PWA Offline Status Toast */}
      <OfflineIndicator />
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <MainAppLayout />
    </AuthProvider>
  );
}
