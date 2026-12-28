import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search,
  X,
  CornerDownLeft,
  ArrowUp,
  ArrowDown,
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
  Settings,
  ShieldCheck,
  UserRoundX,
  Contact,
  SlidersHorizontal,
  StickyNote,
  HelpCircle,
  ReceiptText,
  KeyRound,
  CheckSquare,
  ChevronRight,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { employeeRepository } from '../../services';
import { isLaravelApiConfigured } from '../../services/laravelClient';
import { listLaravelTasks } from '../../services/trellisApi';
import { Employee } from '../../types';
import { filterEmployeesForUser, maskSensitiveEmployeeData, canAccessModule } from '../../utils/rbac';
import { initialTasks } from '../trellis/mockData';
import { TrellisTask, PRIORITY_BADGE_STYLES, TaskPriority } from '../trellis/types';
import { NavModule } from '../layout/Sidebar';
import {
  buildGlobalSearchResults,
  getNextSearchActiveIndex,
  GlobalSearchResultItem,
} from '../../utils/globalSearch';

interface GlobalSearchModalProps {
  isOpen: boolean;
  initialQuery?: string;
  onClose: () => void;
  onNavigate: (module: NavModule) => void;
}

const MODULE_ICON_MAP: Record<NavModule, React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  employees: Users,
  directory: Contact,
  leave: CalendarDays,
  attendance: Clock,
  projects: FolderTree,
  payroll: Banknote,
  claims: ReceiptText,
  calendar: Calendar,
  'team-notes': StickyNote,
  recruitment: Briefcase,
  onboarding: UserPlus,
  offboarding: UserRoundX,
  performance: Award,
  documents: FileText,
  reports: BarChart3,
  notifications: Bell,
  integrations: SlidersHorizontal,
  'ai-assistant': HelpCircle,
  governance: ShieldCheck,
  settings: Settings,
  'audit-logs': ShieldCheck,
  'access-control': KeyRound,
  approvals: ShieldCheck,
  birthdays: Calendar,
};

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  isOpen,
  initialQuery = '',
  onClose,
  onNavigate,
}) => {
  const { currentUser, selectedEntityFilter } = useAuth();
  const [query, setQuery] = useState(initialQuery);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [tasks, setTasks] = useState<TrellisTask[]>(initialTasks);
  const [loadingData, setLoadingData] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);

  // Sync initialQuery when modal opens
  useEffect(() => {
    if (isOpen) {
      setQuery(initialQuery);
      setActiveIndex(0);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    }
  }, [isOpen, initialQuery]);

  // Load live/scoped employees and project tasks when modal opens
  const loadSearchCatalog = useCallback(async () => {
    setLoadingData(true);
    const isApiMode = import.meta.env.PROD || isLaravelApiConfigured();
    try {
      const [empRes, taskRes] = await Promise.allSettled([
        employeeRepository.getAll({
          entityId: selectedEntityFilter === 'all' ? undefined : selectedEntityFilter,
        }),
        isApiMode ? listLaravelTasks() : Promise.resolve(initialTasks),
      ]);

      if (empRes.status === 'fulfilled') {
        const scoped = filterEmployeesForUser(currentUser, empRes.value).map((emp) =>
          maskSensitiveEmployeeData(currentUser, emp)
        );
        setEmployees(scoped);
      }

      if (taskRes.status === 'fulfilled' && Array.isArray(taskRes.value)) {
        setTasks(taskRes.value.length > 0 ? taskRes.value : initialTasks);
      }
    } catch {
      // Keep fallback state if offline
    } finally {
      setLoadingData(false);
    }
  }, [currentUser, selectedEntityFilter]);

  useEffect(() => {
    if (isOpen) {
      void loadSearchCatalog();
    }
  }, [isOpen, loadSearchCatalog]);

  // Listen for live task mirror updates emitted by TrellisContext
  useEffect(() => {
    const handleTaskMirror = (ev: Event) => {
      const detail = (ev as CustomEvent<TrellisTask[]>).detail;
      if (Array.isArray(detail)) {
        setTasks(detail);
      }
    };
    window.addEventListener('citadel:trellis-tasks-sync', handleTaskMirror);
    return () => window.removeEventListener('citadel:trellis-tasks-sync', handleTaskMirror);
  }, []);

  const results = useMemo(
    () =>
      buildGlobalSearchResults({
        query,
        user: currentUser,
        employees,
        tasks,
        maxPerSection: 6,
      }),
    [query, currentUser, employees, tasks]
  );

  // Reset activeIndex whenever query or result count changes
  useEffect(() => {
    setActiveIndex(results.flatItems.length > 0 ? 0 : -1);
  }, [query, results.flatItems.length]);

  const executeSelection = useCallback(
    (item: GlobalSearchResultItem | undefined) => {
      if (!item) return;

      if (item.kind === 'module') {
        onNavigate(item.moduleId);
        onClose();
        return;
      }

      if (item.kind === 'employee') {
        try {
          sessionStorage.setItem('citadel_pending_search', item.fullName);
          sessionStorage.setItem('citadel_pending_employee_id', item.employeeId);
        } catch {}

        const targetModule: NavModule = canAccessModule(currentUser, 'directory')
          ? 'directory'
          : 'employees';
        onNavigate(targetModule);

        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('citadel:global-search', {
              detail: item.fullName,
            })
          );
          window.dispatchEvent(
            new CustomEvent('citadel:select-employee', {
              detail: {
                employeeId: item.employeeId,
                fullName: item.fullName,
              },
            })
          );
        }, 50);

        onClose();
        return;
      }

      if (item.kind === 'task') {
        try {
          sessionStorage.setItem('citadel_pending_task_id', item.taskId);
        } catch {}
        onNavigate('projects');
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('citadel:open-task', {
              detail: {
                taskId: item.taskId,
                title: item.title,
              },
            })
          );
        }, 60);
        onClose();
      }
    },
    [currentUser, onClose, onNavigate]
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) =>
        getNextSearchActiveIndex(prev, results.flatItems.length, 'down')
      );
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        getNextSearchActiveIndex(prev, results.flatItems.length, 'up')
      );
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const target = results.flatItems[activeIndex] || results.flatItems[0];
      if (target) {
        executeSelection(target);
      }
    }
  };

  // Keep active row visible in scroll container
  useEffect(() => {
    if (activeIndex < 0 || !listContainerRef.current) return;
    const activeEl = listContainerRef.current.querySelector<HTMLElement>(
      `[data-search-index="${activeIndex}"]`
    );
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  if (!isOpen) return null;

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-14 sm:pt-20 px-3 sm:px-4"
      role="dialog"
      aria-modal="true"
      aria-label="Global Command Search"
      data-testid="global-search-modal"
      onKeyDown={handleKeyDown}
    >
      {/* Restrained Dark Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        data-testid="global-search-backdrop"
      />

      {/* Command Palette Container */}
      <div className="relative z-10 w-full max-w-2xl bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden animate-fade-in">
        {/* Search Input Header */}
        <div className="flex items-center px-4 py-3 border-b border-slate-200 bg-white gap-3">
          <Search className="w-4 h-4 text-[#174EA6] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to HR modules, search employee names, or find project tasks..."
            aria-label="Global search query"
            data-testid="global-search-input"
            className="w-full text-sm text-slate-900 placeholder:text-slate-400 font-medium bg-transparent focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search query"
              className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close global search"
            data-testid="global-search-close-btn"
            className="px-2 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] font-mono font-semibold text-slate-600 transition cursor-pointer shrink-0"
          >
            ESC
          </button>
        </div>

        {/* Results Scroll Body */}
        <div
          ref={listContainerRef}
          className="max-h-[65vh] overflow-y-auto divide-y divide-slate-100 p-2 space-y-2 custom-scrollbar"
          role="listbox"
          aria-label="Search results"
        >
          {results.flatItems.length === 0 ? (
            <div
              className="py-12 px-4 text-center"
              data-testid="global-search-empty-state"
            >
              <p className="text-sm font-semibold text-slate-800">
                No matching modules, employees, or project tasks
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Try searching by module name (e.g. Payroll, Leave), employee name or staff ID (e.g. Bukola, CGCC-001), or task key (e.g. PAS-218).
              </p>
            </div>
          ) : (
            <>
              {/* Section 1: HR Modules */}
              {results.modules.length > 0 && (
                <div className="pt-1" data-testid="global-search-section-modules">
                  <div className="px-3 py-1.5 flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      HR Modules
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {results.modules.length}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {results.modules.map((item) => {
                      runningIndex += 1;
                      const itemIndex = runningIndex;
                      const isActive = itemIndex === activeIndex;
                      const IconComponent = MODULE_ICON_MAP[item.moduleId] || LayoutDashboard;

                      return (
                        <button
                          type="button"
                          key={item.key}
                          role="option"
                          aria-selected={isActive}
                          data-search-index={itemIndex}
                          data-testid={`global-search-module-${item.moduleId}`}
                          onMouseEnter={() => setActiveIndex(itemIndex)}
                          onClick={() => executeSelection(item)}
                          className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 transition cursor-pointer ${
                            isActive
                              ? 'bg-[#EFF6FF] text-[#0B1F3A]'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                                isActive
                                  ? 'bg-[#174EA6] text-white border-[#174EA6]'
                                  : 'bg-slate-50 text-slate-600 border-slate-200'
                              }`}
                            >
                              <IconComponent className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 truncate flex items-center gap-2">
                                <span>{item.title}</span>
                                <span className="text-[10px] font-mono font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200/80">
                                  {item.badge}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                {item.subtitle}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-medium text-[#174EA6]">
                            <span className="hidden sm:inline">Navigate</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Section 2: Employees */}
              {results.employees.length > 0 && (
                <div className="pt-2" data-testid="global-search-section-employees">
                  <div className="px-3 py-1.5 flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Employees & Directory
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {results.employees.length}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {results.employees.map((emp) => {
                      runningIndex += 1;
                      const itemIndex = runningIndex;
                      const isActive = itemIndex === activeIndex;
                      const initials = emp.fullName
                        .split(' ')
                        .map((part) => part[0])
                        .filter(Boolean)
                        .slice(0, 2)
                        .join('')
                        .toUpperCase();

                      return (
                        <button
                          type="button"
                          key={emp.key}
                          role="option"
                          aria-selected={isActive}
                          data-search-index={itemIndex}
                          data-testid={`global-search-employee-${emp.staffId || emp.employeeId}`}
                          onMouseEnter={() => setActiveIndex(itemIndex)}
                          onClick={() => executeSelection(emp)}
                          className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 transition cursor-pointer ${
                            isActive
                              ? 'bg-[#EFF6FF] text-[#0B1F3A]'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-full bg-[#0B1F3A] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                              {initials || 'ST'}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 truncate flex items-center gap-2">
                                <span>{emp.fullName}</span>
                                {emp.staffId && (
                                  <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                                    {emp.staffId}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                {emp.jobTitle} • {emp.departmentName}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-medium text-slate-500">
                            <span className="hidden sm:inline text-[#174EA6]">View profile</span>
                            <ChevronRight className="w-3.5 h-3.5 text-[#174EA6]" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Section 3: Project Tasks */}
              {results.tasks.length > 0 && (
                <div className="pt-2" data-testid="global-search-section-tasks">
                  <div className="px-3 py-1.5 flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Project Tasks (Trellis)
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {results.tasks.length}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {results.tasks.map((task) => {
                      runningIndex += 1;
                      const itemIndex = runningIndex;
                      const isActive = itemIndex === activeIndex;
                      const priorityStyle =
                        PRIORITY_BADGE_STYLES[task.priority as TaskPriority] ||
                        PRIORITY_BADGE_STYLES.Medium;

                      return (
                        <button
                          type="button"
                          key={task.key}
                          role="option"
                          aria-selected={isActive}
                          data-search-index={itemIndex}
                          data-testid={`global-search-task-${task.taskId}`}
                          onMouseEnter={() => setActiveIndex(itemIndex)}
                          onClick={() => executeSelection(task)}
                          className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 transition cursor-pointer ${
                            isActive
                              ? 'bg-[#EFF6FF] text-[#0B1F3A]'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                                isActive
                                  ? 'bg-[#174EA6] text-white border-[#174EA6]'
                                  : 'bg-slate-50 text-slate-600 border-slate-200'
                              }`}
                            >
                              <CheckSquare className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 truncate flex items-center gap-2">
                                <span className="font-mono text-[11px] font-bold text-[#174EA6]">
                                  {task.taskId}
                                </span>
                                <span className="truncate">{task.title}</span>
                              </div>
                              <div className="flex items-center gap-2 mt-0.5 text-[10px]">
                                <span className="font-medium text-slate-600">
                                  {task.status}
                                </span>
                                <span className="text-slate-300">•</span>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded border font-semibold ${priorityStyle.badgeClass}`}
                                >
                                  <span className={`w-1.5 h-1.5 rounded-full ${priorityStyle.dotClass}`} />
                                  {task.priority}
                                </span>
                                {task.dueDate && (
                                  <>
                                    <span className="text-slate-300">•</span>
                                    <span className="text-slate-500">Due {task.dueDate}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-medium text-[#174EA6]">
                            <span className="hidden sm:inline">Open task</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer with Keyboard Shortcuts Hint */}
        <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono text-slate-700 inline-flex items-center">
                <ArrowUp className="w-2.5 h-2.5" />
              </kbd>
              <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono text-slate-700 inline-flex items-center">
                <ArrowDown className="w-2.5 h-2.5" />
              </kbd>
              <span className="ml-0.5">to navigate</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono text-slate-700 inline-flex items-center">
                <CornerDownLeft className="w-2.5 h-2.5" />
              </kbd>
              <span className="ml-0.5">to open</span>
            </span>
          </div>
          <div className="text-[10px] font-medium text-slate-400">
            {loadingData ? 'Syncing directory & tasks…' : 'Cmd+K / Ctrl+K'}
          </div>
        </div>
      </div>
    </div>
  );
};

export default GlobalSearchModal;
