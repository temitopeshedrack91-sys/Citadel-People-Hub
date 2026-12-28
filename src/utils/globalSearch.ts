import { Employee, User } from '../types';
import { NavModule } from '../components/layout/Sidebar';
import { TrellisTask, resolveTaskPriority } from '../components/trellis/types';
import { canAccessModule } from './rbac';

export interface SearchableModuleItem {
  id: NavModule;
  label: string;
  section: 'MENU' | 'OPERATIONS' | 'SUPPORT & GOVERNANCE';
  description: string;
  keywords: string[];
}

export const GLOBAL_SEARCH_MODULES: SearchableModuleItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    section: 'MENU',
    description: 'Executive & employee overview, metrics, and quick actions',
    keywords: ['home', 'overview', 'summary', 'executive', 'dashboard', 'metrics'],
  },
  {
    id: 'employees',
    label: 'Employees',
    section: 'MENU',
    description: 'Workforce roster, dossiers, contracts, and profile change approvals',
    keywords: ['staff', 'roster', 'records', 'management', 'profiles', 'personnel', 'hr'],
  },
  {
    id: 'attendance',
    label: 'Attendance',
    section: 'MENU',
    description: 'Daily clock-ins, timesheets, shift tracking, and biometric imports',
    keywords: ['clock', 'punch', 'biometric', 'timesheet', 'hours', 'shifts', 'logs'],
  },
  {
    id: 'leave',
    label: 'Leave Management',
    section: 'MENU',
    description: 'Leave requests, balances, endorsements, and team leave calendar',
    keywords: ['vacation', 'time off', 'pto', 'holiday', 'sick', 'absence', 'approval'],
  },
  {
    id: 'projects',
    label: 'Projects (Trellis Board)',
    section: 'MENU',
    description: 'Kanban task board, sprint dependencies, priorities, and workload',
    keywords: ['trellis', 'tasks', 'kanban', 'board', 'timeline', 'sprint', 'todo'],
  },
  {
    id: 'payroll',
    label: 'Payroll & Compensation',
    section: 'MENU',
    description: 'Payroll runs, official payslips, salary templates, and staff loans',
    keywords: ['salary', 'payslip', 'wages', 'compensation', 'loans', 'deductions', 'pay'],
  },
  {
    id: 'claims',
    label: 'Claims & Expenses',
    section: 'MENU',
    description: 'Expense reimbursements, receipts, approval workflows, and payouts',
    keywords: ['reimbursement', 'receipts', 'vouchers', 'finance', 'spend', 'expense'],
  },
  {
    id: 'calendar',
    label: 'Calendar',
    section: 'OPERATIONS',
    description: 'Organization events, public holidays, birthdays, and schedules',
    keywords: ['events', 'schedule', 'dates', 'holidays', 'meetings', 'ics'],
  },
  {
    id: 'team-notes',
    label: 'Team Notes',
    section: 'OPERATIONS',
    description: 'Shared workspace announcements, meeting minutes, and discussions',
    keywords: ['notes', 'memos', 'discussions', 'collaboration', 'minutes'],
  },
  {
    id: 'directory',
    label: 'Directory',
    section: 'OPERATIONS',
    description: 'Organization chart, reporting lines, and staff contact lookup',
    keywords: ['contacts', 'org chart', 'hierarchy', 'phonebook', 'lookup', 'reporting'],
  },
  {
    id: 'recruitment',
    label: 'Recruitment',
    section: 'OPERATIONS',
    description: 'Job requisitions, candidate pipeline, interviews, and hiring stages',
    keywords: ['hiring', 'candidates', 'vacancies', 'jobs', 'interviews', 'ats'],
  },
  {
    id: 'onboarding',
    label: 'Onboarding',
    section: 'OPERATIONS',
    description: 'New hire checklists, orientation milestones, and document collection',
    keywords: ['new hire', 'orientation', 'induction', 'checklist', 'welcome'],
  },
  {
    id: 'offboarding',
    label: 'Offboarding',
    section: 'OPERATIONS',
    description: 'Resignations, notice verification, exit interviews, and clearances',
    keywords: ['exit', 'resignation', 'clearance', 'handover', 'separation', 'termination'],
  },
  {
    id: 'documents',
    label: 'Documents',
    section: 'OPERATIONS',
    description: 'HR policies, compliance handbooks, and confidential staff files',
    keywords: ['files', 'policies', 'handbook', 'contracts', 'templates', 'uploads'],
  },
  {
    id: 'performance',
    label: 'Performance',
    section: 'OPERATIONS',
    description: 'KPI templates, goal appraisals, weighted scoring, and reviews',
    keywords: ['kpi', 'appraisal', 'evaluation', 'goals', 'reviews', 'ratings'],
  },
  {
    id: 'reports',
    label: 'Reports & Analytics',
    section: 'OPERATIONS',
    description: 'Workforce demographics, leave utilization, and attendance analytics',
    keywords: ['analytics', 'charts', 'export', 'metrics', 'insights', 'headcount'],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    section: 'OPERATIONS',
    description: 'System alerts, approval reminders, and workflow updates',
    keywords: ['alerts', 'inbox', 'messages', 'updates', 'bell'],
  },
  {
    id: 'governance',
    label: 'Governance Hub',
    section: 'SUPPORT & GOVERNANCE',
    description: 'Entity structure, organizational compliance, and policy governance',
    keywords: ['compliance', 'workbook', 'entities', 'departments', 'structure'],
  },
  {
    id: 'settings',
    label: 'Settings',
    section: 'SUPPORT & GOVERNANCE',
    description: 'Workspace configuration, classification grades, and preferences',
    keywords: ['preferences', 'configuration', 'admin', 'options', 'setup'],
  },
  {
    id: 'access-control',
    label: 'Access Control',
    section: 'SUPPORT & GOVERNANCE',
    description: 'Add users, assign roles from Staff to Admin, and tune permissions',
    keywords: ['roles', 'permissions', 'users', 'rbac', 'admin', 'access', 'privileges'],
  },
  {
    id: 'integrations',
    label: 'Integrations',
    section: 'SUPPORT & GOVERNANCE',
    description: 'Connected identity providers, biometric devices, and webhooks',
    keywords: ['api', 'webhooks', 'sso', 'connectors', 'sync'],
  },
  {
    id: 'ai-assistant',
    label: 'Help & Assistant',
    section: 'SUPPORT & GOVERNANCE',
    description: 'HR policy guidance, workflow help, and operational support',
    keywords: ['help', 'support', 'faq', 'assistant', 'guide'],
  },
  {
    id: 'audit-logs',
    label: 'Audit Trail',
    section: 'SUPPORT & GOVERNANCE',
    description: 'Immutable security logs and administrative activity history',
    keywords: ['security', 'logs', 'history', 'activity', 'compliance', 'trace'],
  },
];

export interface GlobalSearchModuleResult {
  kind: 'module';
  key: string;
  moduleId: NavModule;
  title: string;
  subtitle: string;
  badge: string;
  score: number;
}

export interface GlobalSearchEmployeeResult {
  kind: 'employee';
  key: string;
  employeeId: string;
  staffId: string;
  fullName: string;
  jobTitle: string;
  departmentName: string;
  entityName: string;
  email: string;
  status: string;
  avatarUrl?: string;
  score: number;
}

export interface GlobalSearchTaskResult {
  kind: 'task';
  key: string;
  taskId: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string;
  labels: string[];
  score: number;
}

export type GlobalSearchResultItem =
  | GlobalSearchModuleResult
  | GlobalSearchEmployeeResult
  | GlobalSearchTaskResult;

export interface GlobalSearchResultsBundle {
  modules: GlobalSearchModuleResult[];
  employees: GlobalSearchEmployeeResult[];
  tasks: GlobalSearchTaskResult[];
  flatItems: GlobalSearchResultItem[];
}

function scoreTextMatch(query: string, primaryText: string, secondaryTexts: string[]): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const primary = (primaryText || '').toLowerCase();
  if (primary === q) return 120;
  if (primary.startsWith(q)) return 100;

  // Word boundary match in primary text
  const primaryWords = primary.split(/[\s\-_/(),.]+/);
  if (primaryWords.some((w) => w === q)) return 90;
  if (primaryWords.some((w) => w.startsWith(q))) return 80;
  if (primary.includes(q)) return 65;

  // Check secondary fields
  for (const sec of secondaryTexts) {
    const s = (sec || '').toLowerCase();
    if (!s) continue;
    if (s === q) return 75;
    if (s.startsWith(q)) return 60;
    const words = s.split(/[\s\-_/(),.]+/);
    if (words.some((w) => w.startsWith(q))) return 50;
    if (s.includes(q)) return 35;
  }

  // Multi-token match across combined text
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const combined = [primary, ...secondaryTexts.map((t) => (t || '').toLowerCase())].join(' ');
    if (tokens.every((tok) => combined.includes(tok))) {
      return 45;
    }
  }

  return 0;
}

export function buildGlobalSearchResults(params: {
  query: string;
  user?: User | null;
  employees: Employee[];
  tasks: TrellisTask[];
  maxPerSection?: number;
}): GlobalSearchResultsBundle {
  const { query, user, employees, tasks, maxPerSection = 6 } = params;
  const trimmed = query.trim();

  // 1. Modules accessible to the user
  const accessibleModules = GLOBAL_SEARCH_MODULES.filter((mod) =>
    user ? canAccessModule(user, mod.id) : true
  );

  const modules: GlobalSearchModuleResult[] = accessibleModules
    .map((mod) => {
      const score = trimmed
        ? scoreTextMatch(trimmed, mod.label, [mod.id, mod.description, mod.section, ...mod.keywords])
        : 10;
      return {
        kind: 'module' as const,
        key: `module:${mod.id}`,
        moduleId: mod.id,
        title: mod.label,
        subtitle: mod.description,
        badge: mod.section,
        score,
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, trimmed ? maxPerSection : 5);

  // 2. Employees
  const canSearchEmployees =
    !user || canAccessModule(user, 'directory') || canAccessModule(user, 'employees');

  const employeeResults: GlobalSearchEmployeeResult[] = canSearchEmployees
    ? employees
        .map((emp) => {
          const score = trimmed
            ? scoreTextMatch(trimmed, emp.fullName, [
                emp.staffId,
                emp.jobTitle,
                emp.departmentName || '',
                emp.entityName || '',
                emp.email || '',
              ])
            : 10;
          return {
            kind: 'employee' as const,
            key: `employee:${emp.id}`,
            employeeId: String(emp.id),
            staffId: emp.staffId || '',
            fullName: emp.fullName,
            jobTitle: emp.jobTitle || 'Staff Member',
            departmentName: emp.departmentName || 'General',
            entityName: emp.entityName || '',
            email: emp.email || '',
            status: emp.status || 'Active',
            avatarUrl: emp.profilePhoto,
            score,
          };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.fullName.localeCompare(b.fullName))
        .slice(0, trimmed ? maxPerSection : 4)
    : [];

  // 3. Project Tasks
  const canSearchTasks = !user || canAccessModule(user, 'projects');

  const taskResults: GlobalSearchTaskResult[] = canSearchTasks
    ? tasks
        .map((task) => {
          const priority = resolveTaskPriority(task);
          const score = trimmed
            ? scoreTextMatch(trimmed, task.title, [
                task.id,
                task.status,
                priority,
                task.description || '',
                ...(task.labels || []),
              ])
            : 10;
          return {
            kind: 'task' as const,
            key: `task:${task.id}`,
            taskId: task.id,
            title: task.title,
            status: task.status,
            priority,
            dueDate: task.dueDate || '',
            labels: task.labels || [],
            score,
          };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.taskId.localeCompare(b.taskId))
        .slice(0, trimmed ? maxPerSection : 4)
    : [];

  return {
    modules,
    employees: employeeResults,
    tasks: taskResults,
    flatItems: [...modules, ...employeeResults, ...taskResults],
  };
}

/**
 * Computes the next active index when navigating a flat list with ArrowUp / ArrowDown.
 */
export function getNextSearchActiveIndex(
  currentIndex: number,
  totalItems: number,
  direction: 'up' | 'down'
): number {
  if (totalItems <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= totalItems) {
    return direction === 'down' ? 0 : totalItems - 1;
  }
  if (direction === 'down') {
    return (currentIndex + 1) % totalItems;
  }
  return (currentIndex - 1 + totalItems) % totalItems;
}
