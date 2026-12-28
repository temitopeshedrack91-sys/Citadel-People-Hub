/**
 * Persistent Mock Repository Implementation
 * Citadel People Hub
 * 
 * Implements data access interfaces with realistic async delays,
 * persistent localStorage caching across browser sessions and reloads,
 * and automatic audit logging.
 */

import {
  IEmployeeRepository,
  IOrganizationRepository,
  ILeaveRepository,
  IAttendanceRepository,
  IWorkflowRepository,
  IAuditRepository,
  IDocumentRepository,
  INotificationRepository,
  IOffboardingRepository,
  ITalentRepository,
  IPayrollRepository,
  IClassificationRepository,
  ITimesheetRepository,
  IPerformanceRepository,
  IRecruitmentPipelineRepository,
  ITrainingRepository,
  IReportRepository,
  IClaimRepository,
  IShiftRepository,
  IOvertimeRepository,
  IHolidayRepository,
  IHrmSettingRepository,
  IAccessControlRepository,
  CursorPage,
} from './interfaces';
import {
  PERMISSION_CATALOG,
  ROLE_BLUEPRINTS,
  getEffectivePermissionsForRoleAndOverrides,
  normalizeCustomPermissions,
  normalizeRole,
} from '../utils/rbac';
import { findEntityById, matchesEntityId } from '../utils/orgHelpers';
import { calculateYearsOfService } from '../domain/workbook';
import { calculatePayrollDraftSummary } from '../utils/hrisHelpers';
import {
  calculateEstimatedGross,
  calculateLoanRepayment,
  calculateNigerianStatutoryDeductions,
} from '../domain/payroll/statutoryCalculator';
import { computeCitadelScheduleItemPreview } from '../domain/payroll/citadelWorkbook';
import { loadStatutoryRates } from './payrollStorage';
import {
  Employee,
  EmployeeHierarchy,
  CitadelEntity,
  CitadelDepartment,
  LeaveRequest,
  LeaveBalanceRecord,
  LeaveCategoryRecord,
  TeamCalendarLeaveEvent,
  ClaimEvent,
  ExpenseType,
  ClaimRequest,
  ClaimExpense,
  ClaimAction,
  CreateClaimRequestInput,
  CreateExpenseItemInput,
  AttendanceRecord,
  WorkflowRequest,
  WorkflowStatus,
  WorkflowActionType,
  AuditLogEntry,
  EmployeeDocumentInput,
  AccessControlMetadata,
  AssignableUserRole,
  CreateManagedUserPayload,
  ManagedUserAccount,
  PendingRegistrationRecord,
  UpdateManagedUserPayload,
  WorkspaceInvitationRecord,
  HubDocument,
  SystemNotification,
  OnboardingJourney,
  OnboardingTask,
  OnboardingChecklistTemplate,
  ExitClearances,
  ExitInterviewDetails,
  ExitRequest,
  RecruitmentRequisition,
  SalaryTemplate,
  EmployeeSalaryAssignment,
  JobTitle,
  PayGrade,
  Timesheet,
  TimesheetItem,
  Kpi,
  PerformanceReview,
  ReviewRating,
  JobVacancy,
  Candidate,
  CandidateInterview,
  TrainingCourse,
  TrainingSession,
  EmployeeTraining,
  WorkforceReport,
  LeaveReport,
  AttendanceReport,
  RecruitmentReport,
  PayrollRun,
  PayrollItem,
  EmployeeLoan,
  EmployeeDeduction,
  EmployeeProvidentFund,
  PayrollExcelTemplate,
  PayrollExcelMapping,
  PayrollImportBatch,
  PayrollImportRow,
  PayrollAdjustment,
  AttendancePenaltyRule,
  EmployeeProrationRecord,
  ExcelPreviewResponse,
  ShiftRecord,
  OvertimeRecord,
  HolidayRecord,
  HrmSettingRecord,
  PayrollMonthlySummaryRow,
} from '../types';
import {
  INITIAL_ENTITIES,
  INITIAL_DEPARTMENTS,
  INITIAL_EMPLOYEES,
  INITIAL_LEAVE_REQUESTS,
  INITIAL_ATTENDANCE_SUMMARY,
  INITIAL_AUDIT_LOGS,
  INITIAL_ONBOARDING_JOURNEYS,
  DEFAULT_CHECKLIST_TEMPLATES,
  INITIAL_DOCUMENTS,
  INITIAL_NOTIFICATIONS,
  INITIAL_RECRUITMENT,
} from '../data/mockData';
import {
  INITIAL_SALARY_TEMPLATES,
  INITIAL_PAYROLL_ASSIGNMENTS,
  INITIAL_PAYROLL_RUNS,
  INITIAL_EMPLOYEE_LOANS,
  INITIAL_EMPLOYEE_DEDUCTIONS,
  INITIAL_PROVIDENT_FUNDS,
  INITIAL_PAYROLL_EXCEL_TEMPLATES,
  INITIAL_PAYROLL_IMPORT_BATCHES,
  INITIAL_PAYROLL_ADJUSTMENTS,
  INITIAL_ATTENDANCE_PENALTY_RULES,
  INITIAL_PRORATION_RECORDS,
  INITIAL_PAYROLL_IMPORT_ROWS,
} from '../data/mockPayrollData';

// Persistent storage helpers
const loadStorage = <T>(key: string, fallback: T): T => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(`citadel_hub_${key}`);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const STORAGE_KEY_TO_REALTIME_TABLE: Record<string, string> = {
  employees: 'employees',
  departments: 'departments',
  entities: 'entities',
  leaves: 'leave_requests',
  onboarding: 'onboarding_journeys',
  checklist_templates: 'onboarding_checklist_templates',
  exit_requests: 'offboarding_requests',
  performance_kpis: 'kpis',
  performance_reviews: 'performance_reviews',
  documents: 'documents',
  notifications: 'notifications',
  audit_logs: 'audit_logs',
};

const emitStorageRealtimeSync = (key: string): void => {
  if (typeof window === 'undefined') return;
  const table = STORAGE_KEY_TO_REALTIME_TABLE[key];
  if (!table) return;
  try {
    window.dispatchEvent(
      new CustomEvent('citadel:local-mutation', {
        detail: { table, eventType: 'UPDATE', payload: {} },
      })
    );
  } catch {
    // ignore dispatch errors in non-DOM test environments
  }
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel('citadel_realtime');
      ch.postMessage({ table, eventType: 'UPDATE', payload: {} });
      ch.close();
    }
  } catch {
    // ignore BroadcastChannel errors
  }
};

const saveStorage = <T>(key: string, value: T): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(`citadel_hub_${key}`, JSON.stringify(value));
    emitStorageRealtimeSync(key);
  } catch (err) {
    console.warn(`[Citadel Storage] Failed to persist ${key}:`, err);
  }
};

// State initialized from localStorage or initial seed data
let entities: CitadelEntity[] = loadStorage('entities', [...INITIAL_ENTITIES]);
let departments: CitadelDepartment[] = loadStorage('departments', [...INITIAL_DEPARTMENTS]);
let employees: Employee[] = loadStorage('employees', [...INITIAL_EMPLOYEES]);
let leaveRequests: LeaveRequest[] = loadStorage('leaves', [...INITIAL_LEAVE_REQUESTS]);
let auditLogs: AuditLogEntry[] = loadStorage('audit_logs', [...INITIAL_AUDIT_LOGS]);
let rawOnboarding = loadStorage<OnboardingJourney[]>('onboarding', [...INITIAL_ONBOARDING_JOURNEYS]);
let onboardingJourneys: OnboardingJourney[] =
  rawOnboarding.length > 0 && rawOnboarding.some((j) => j.id === 'onboard-samuel')
    ? rawOnboarding
    : [...INITIAL_ONBOARDING_JOURNEYS];
let checklistTemplates: OnboardingChecklistTemplate[] = loadStorage<OnboardingChecklistTemplate[]>(
  'checklist_templates',
  [...DEFAULT_CHECKLIST_TEMPLATES]
);

let rawDocs = loadStorage<HubDocument[]>('documents', [...INITIAL_DOCUMENTS]);
let documents: HubDocument[] =
  rawDocs.some((d) => d.id === 'doc-005')
    ? rawDocs
    : [...INITIAL_DOCUMENTS];
let notifications: SystemNotification[] = loadStorage('notifications', [...INITIAL_NOTIFICATIONS]);
let requisitions: RecruitmentRequisition[] = loadStorage('requisitions', [...INITIAL_RECRUITMENT]);
let salaryTemplates: SalaryTemplate[] = loadStorage('salary_templates', [...INITIAL_SALARY_TEMPLATES]);
let payrollAssignments: EmployeeSalaryAssignment[] = loadStorage('payroll_assignments', [...INITIAL_PAYROLL_ASSIGNMENTS]);
let payrollRuns: PayrollRun[] = loadStorage('payroll_runs', [...INITIAL_PAYROLL_RUNS]);
let employeeLoans: EmployeeLoan[] = loadStorage('employee_loans', [...INITIAL_EMPLOYEE_LOANS]);
let employeeDeductions: EmployeeDeduction[] = loadStorage('employee_deductions', [...INITIAL_EMPLOYEE_DEDUCTIONS]);
let providentFunds: EmployeeProvidentFund[] = loadStorage('provident_funds', [...INITIAL_PROVIDENT_FUNDS]);
let excelTemplates: PayrollExcelTemplate[] = loadStorage('excel_templates', [...INITIAL_PAYROLL_EXCEL_TEMPLATES]);
let importBatches: PayrollImportBatch[] = loadStorage('import_batches', [...INITIAL_PAYROLL_IMPORT_BATCHES]);
let payrollAdjustments: PayrollAdjustment[] = loadStorage('payroll_adjustments', [...INITIAL_PAYROLL_ADJUSTMENTS]);
let penaltyRules: AttendancePenaltyRule[] = loadStorage('penalty_rules', [...INITIAL_ATTENDANCE_PENALTY_RULES]);
let prorationRecords: EmployeeProrationRecord[] = loadStorage('proration_records', [...INITIAL_PRORATION_RECORDS]);

const sleep = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

export class MockEmployeeRepository implements IEmployeeRepository {
  async getAll(filter?: { entityId?: string; departmentId?: string; search?: string }): Promise<Employee[]> {
    await sleep();
    employees = loadStorage('employees', employees);
    let result = [...employees];
    if (filter?.entityId && filter.entityId.toLowerCase() !== 'all') {
      result = result.filter((e) => matchesEntityId(e.entityId, filter.entityId));
    }
    if (filter?.departmentId && filter.departmentId.toLowerCase() !== 'all') {
      result = result.filter((e) => String(e.departmentId) === String(filter.departmentId));
    }
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      result = result.filter(
        (e) =>
          e.fullName.toLowerCase().includes(q) ||
          e.staffId.toLowerCase().includes(q) ||
          e.jobTitle.toLowerCase().includes(q) ||
          e.email.toLowerCase().includes(q)
      );
    }
    return result;
  }

  async getDirectory(filter?: { entityId?: string; departmentId?: string; search?: string }): Promise<Employee[]> {
    const all = await this.getAll(filter);
    return all.filter((e) => e.status !== 'Terminated');
  }

  async getDirectoryHierarchy(id: string): Promise<EmployeeHierarchy | null> {
    return this.getHierarchy(id);
  }

  async getById(id: string): Promise<Employee | null> {
    await sleep();
    employees = loadStorage('employees', employees);
    return employees.find((e) => String(e.id) === String(id)) || null;
  }

  async getHierarchy(id: string): Promise<EmployeeHierarchy | null> {
    await sleep();
    employees = loadStorage('employees', employees);
    const target = employees.find((e) => String(e.id) === String(id));
    if (!target) return null;

    const toNode = (e: Employee) => ({
      id: String(e.id),
      staffId: e.staffId,
      fullName: e.fullName,
      firstName: e.firstName,
      lastName: e.lastName,
      jobTitle: e.jobTitle,
      entityId: e.entityId,
      entityName: e.entityName,
      departmentId: e.departmentId,
      departmentName: e.departmentName,
      email: e.email,
      phone: e.phone,
      managerId: e.managerId ?? null,
      managerName: e.managerName ?? null,
      status: e.status,
    });

    const supervisorChain: ReturnType<typeof toNode>[] = [];
    const visited = new Set<string>([String(target.id)]);
    let currMgrId = target.managerId;
    while (currMgrId && !visited.has(String(currMgrId))) {
      visited.add(String(currMgrId));
      const sup = employees.find((e) => String(e.id) === String(currMgrId));
      if (!sup) break;
      supervisorChain.push(toNode(sup));
      currMgrId = sup.managerId;
    }

    const directReports = employees
      .filter((e) => e.managerId && String(e.managerId) === String(target.id))
      .map(toNode);

    return {
      employee: toNode(target),
      supervisorChain,
      directReports,
    };
  }

  async create(newEmp: Omit<Employee, 'id'>): Promise<Employee> {
    await sleep();
    entities = loadStorage('entities', entities);
    departments = loadStorage('departments', departments);
    employees = loadStorage('employees', employees);

    const matchedEntity = findEntityById(entities, newEmp.entityId);
    const dept = departments.find((d) => String(d.id) === String(newEmp.departmentId));
    if (dept && !matchesEntityId(dept.entityId, newEmp.entityId)) {
      throw new Error('The selected department does not belong to the selected entity.');
    }
    const created: Employee = {
      ...newEmp,
      id: `emp-${Date.now()}`,
      entityId: matchedEntity?.id || newEmp.entityId,
      entityName: matchedEntity?.name || newEmp.entityName,
      departmentId: dept?.id || newEmp.departmentId,
      departmentName: dept?.name || newEmp.departmentName,
      yearsOfService: newEmp.employmentDate
        ? calculateYearsOfService(newEmp.employmentDate)
        : newEmp.yearsOfService ?? 0,
    };
    employees.unshift(created);
    saveStorage('employees', employees);
    return created;
  }

  async update(id: string, updates: Partial<Employee>): Promise<Employee> {
    await sleep();
    entities = loadStorage('entities', entities);
    departments = loadStorage('departments', departments);
    employees = loadStorage('employees', employees);

    const index = employees.findIndex((e) => String(e.id) === String(id));
    if (index === -1) throw new Error('Employee not found');
    const candidate: Employee = { ...employees[index], ...updates };
    if (candidate.managerId) {
      if (String(candidate.managerId) === String(id)) {
        throw new Error('An employee cannot be assigned as their own supervisor (self-supervision cycle blocked).');
      }
      let curr: string | undefined = candidate.managerId;
      const seen = new Set<string>([String(id)]);
      while (curr) {
        if (seen.has(String(curr))) {
          throw new Error('Circular reporting lines are not allowed: an employee cannot become their own ancestor.');
        }
        seen.add(String(curr));
        const nextEmp = employees.find((e) => String(e.id) === String(curr));
        curr = nextEmp?.managerId;
      }
    }
    const dept = departments.find((d) => String(d.id) === String(candidate.departmentId));
    if (dept && !matchesEntityId(dept.entityId, candidate.entityId)) {
      throw new Error('The selected department does not belong to the selected entity.');
    }
    const matchedEntity = findEntityById(entities, candidate.entityId);
    if (matchedEntity) {
      candidate.entityId = matchedEntity.id;
      candidate.entityName = matchedEntity.name;
    }
    if (dept) {
      candidate.departmentId = dept.id;
      candidate.departmentName = dept.name;
    }
    if (updates.employmentDate) {
      candidate.yearsOfService = calculateYearsOfService(updates.employmentDate);
    }
    employees[index] = candidate;
    saveStorage('employees', employees);
    return employees[index];
  }

  async delete(id: string): Promise<boolean> {
    await sleep();
    employees = loadStorage('employees', employees);
    const initialLen = employees.length;
    employees = employees.filter((e) => String(e.id) !== String(id));
    saveStorage('employees', employees);
    return employees.length < initialLen;
  }

  async uploadAvatar(employeeId: string, file: File): Promise<{ url: string }> {
    await sleep();
    employees = loadStorage('employees', employees);
    const emp = employees.find((e) => String(e.id) === String(employeeId));
    if (!emp) throw new Error('Employee not found');
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(file);
    });
    const updated: Employee = { ...emp, profilePhoto: dataUrl };
    const index = employees.findIndex((e) => String(e.id) === String(employeeId));
    employees[index] = updated;
    saveStorage('employees', employees);
    return { url: dataUrl };
  }
}

export class MockOrganizationRepository implements IOrganizationRepository {
  async getEntities(): Promise<CitadelEntity[]> {
    await sleep();
    entities = loadStorage('entities', entities);
    departments = loadStorage('departments', departments);
    employees = loadStorage('employees', employees);
    return entities.map((ent) => ({
      ...ent,
      departmentCount: departments.filter((d) => matchesEntityId(d.entityId, ent.id)).length,
      employeeCount: employees.filter((e) => matchesEntityId(e.entityId, ent.id)).length,
    }));
  }

  async getDepartments(entityId?: string): Promise<CitadelDepartment[]> {
    await sleep();
    departments = loadStorage('departments', departments);
    employees = loadStorage('employees', employees);
    const seedById = new Map(INITIAL_DEPARTMENTS.map((d) => [d.id, d]));
    const normalized = departments.map((d) => {
      const seed = seedById.get(d.id);
      return {
        ...d,
        headOfDepartment: d.headOfDepartment || d.headOfDepartmentName || seed?.headOfDepartment,
        headOfDepartmentName: d.headOfDepartmentName || d.headOfDepartment || seed?.headOfDepartmentName,
        businessHeadName: d.businessHeadName ?? seed?.businessHeadName,
        headEmail: d.headEmail !== undefined ? d.headEmail : seed?.headEmail ?? null,
        reportsTo: d.reportsTo ?? seed?.reportsTo,
        isGecSharedService: d.isGecSharedService ?? seed?.isGecSharedService ?? false,
        description: d.description ?? seed?.description,
        employeeCount: employees.filter((e) => String(e.departmentId) === String(d.id)).length,
      };
    });
    if (entityId && entityId.toLowerCase() !== 'all') {
      return normalized.filter((d) => matchesEntityId(d.entityId, entityId));
    }
    return normalized;
  }

  async createDepartment(dept: Omit<CitadelDepartment, 'id'>): Promise<CitadelDepartment> {
    await sleep();
    entities = loadStorage('entities', entities);
    departments = loadStorage('departments', departments);
    const matchedEntity = findEntityById(entities, dept.entityId);
    const headLabel = dept.headOfDepartmentName || dept.headOfDepartment;
    const created: CitadelDepartment = {
      ...dept,
      id: `dept-${Date.now()}`,
      entityId: matchedEntity?.id || dept.entityId,
      entityName: matchedEntity?.name || dept.entityName,
      headOfDepartment: headLabel,
      headOfDepartmentName: headLabel,
    };
    departments.push(created);
    saveStorage('departments', departments);
    return created;
  }

  async updateDepartment(id: string, updates: Partial<CitadelDepartment>): Promise<CitadelDepartment> {
    await sleep();
    departments = loadStorage('departments', departments);
    const index = departments.findIndex((d) => String(d.id) === String(id));
    if (index === -1) throw new Error('Department not found');
    const merged = { ...departments[index], ...updates };
    const headLabel = merged.headOfDepartmentName || merged.headOfDepartment;
    merged.headOfDepartment = headLabel;
    merged.headOfDepartmentName = headLabel;
    departments[index] = merged;
    saveStorage('departments', departments);
    return departments[index];
  }

  async toggleDepartmentStatus(id: string, isActive: boolean): Promise<CitadelDepartment> {
    return this.updateDepartment(id, { isActive });
  }

  async createEntity(entity: Omit<CitadelEntity, 'id'>): Promise<CitadelEntity> {
    await sleep();
    entities = loadStorage('entities', entities);
    const created: CitadelEntity = {
      ...entity,
      id: `entity-${Date.now()}`,
    };
    entities.push(created);
    saveStorage('entities', entities);
    return created;
  }
}

export class MockLeaveRepository implements ILeaveRepository {
  private refreshFromStorage(): LeaveRequest[] {
    leaveRequests = loadStorage('leaves', leaveRequests);
    return leaveRequests;
  }

  async getAll(): Promise<LeaveRequest[]> {
    await sleep();
    return [...this.refreshFromStorage()];
  }

  async getPage(filter?: {
    limit?: number;
    cursor?: number | null;
    status?: string;
    search?: string;
  }): Promise<CursorPage<LeaveRequest>> {
    await sleep();
    const limit = Math.max(1, filter?.limit ?? 25);
    const startIndex = Math.max(0, filter?.cursor ?? 0);
    const all = [...this.refreshFromStorage()];

    const searchTerm = (filter?.search || '').trim().toLowerCase();
    const searchFiltered = searchTerm
      ? all.filter(
          (r) =>
            r.employeeName.toLowerCase().includes(searchTerm) ||
            r.leaveType.toLowerCase().includes(searchTerm) ||
            (r.departmentName || '').toLowerCase().includes(searchTerm) ||
            (r.employeeStaffId || '').toLowerCase().includes(searchTerm)
        )
      : all;

    const isPending = (s: string) => s === 'Pending' || s === 'Pending Review' || s === 'Submitted';
    const isMgrStage = (stage?: string | null) =>
      stage === 'MANAGER' || stage === 'LINE_MANAGER' || stage === 'DEPARTMENT_HEAD' || stage === 'BUSINESS_HEAD';

    const counts: Record<string, number> = {
      all: searchFiltered.length,
      pending: searchFiltered.filter((r) => isPending(r.status)).length,
      manager_stage: searchFiltered.filter((r) => isPending(r.status) && isMgrStage(r.approvalStage)).length,
      hr_stage: searchFiltered.filter((r) => isPending(r.status) && r.approvalStage === 'HR').length,
      approved: searchFiltered.filter((r) => r.status === 'Approved').length,
      rejected: searchFiltered.filter((r) => r.status === 'Rejected').length,
    };

    const status = filter?.status;
    const statusFiltered =
      !status || status === 'all'
        ? searchFiltered
        : searchFiltered.filter((r) => {
            if (status === 'pending') return isPending(r.status);
            if (status === 'manager_stage') return isPending(r.status) && isMgrStage(r.approvalStage);
            if (status === 'hr_stage') return isPending(r.status) && r.approvalStage === 'HR';
            if (status === 'approved') return r.status === 'Approved';
            if (status === 'rejected') return r.status === 'Rejected';
            return r.status === status;
          });

    const slice = statusFiltered.slice(startIndex, startIndex + limit);
    const hasMore = startIndex + limit < statusFiltered.length;
    return {
      data: slice,
      hasMore,
      nextCursor: hasMore ? startIndex + limit : null,
      limit,
      counts,
    };
  }

  async getByEmployee(employeeId: string): Promise<LeaveRequest[]> {
    await sleep();
    return this.refreshFromStorage().filter((l) => String(l.employeeId) === String(employeeId));
  }

  private categoriesStore: LeaveCategoryRecord[] = [
    { id: 1, name: 'Annual Leave', code: 'AL', is_paid: true, encashable: true, annualQuota: 21, carryForwardLimit: 5, is_active: true, policies: [{ id: 1, name: 'Annual', days_allowed: 21, effective_year: 2026 }] },
    { id: 2, name: 'Sick Leave', code: 'SL', is_paid: true, encashable: true, annualQuota: 10, carryForwardLimit: 0, is_active: true, policies: [{ id: 2, name: 'Sick', days_allowed: 10, effective_year: 2026 }] },
    { id: 3, name: 'Maternity Leave', code: 'ML', is_paid: true, encashable: true, annualQuota: 90, carryForwardLimit: 0, is_active: true, policies: [{ id: 3, name: 'Maternity', days_allowed: 90, effective_year: 2026 }] },
    { id: 4, name: 'Paternity Leave', code: 'PL', is_paid: true, encashable: true, annualQuota: 14, carryForwardLimit: 0, is_active: true, policies: [{ id: 4, name: 'Paternity', days_allowed: 14, effective_year: 2026 }] },
    { id: 5, name: 'Exam Leave', code: 'EXL', is_paid: true, encashable: true, annualQuota: 21, carryForwardLimit: 0, is_active: true, policies: [{ id: 5, name: 'Exam', days_allowed: 21, effective_year: 2026 }] },
    { id: 6, name: 'Compassionate Leave', code: 'CMPL', is_paid: true, encashable: true, annualQuota: 5, carryForwardLimit: 0, is_active: true, policies: [{ id: 6, name: 'Compassionate', days_allowed: 5, effective_year: 2026 }] },
  ];

  async getCategories(): Promise<LeaveCategoryRecord[]> {
    await sleep();
    return this.categoriesStore.filter((c) => c.is_active !== false);
  }

  async createCategory(payload: {
    name: string;
    code?: string;
    isPaid?: boolean;
    annualQuota: number;
    encashable: boolean;
    carryForwardLimit: number;
    description?: string;
  }): Promise<LeaveCategoryRecord> {
    await sleep();
    const isPaid = payload.isPaid ?? payload.encashable;
    const created: LeaveCategoryRecord = {
      id: Date.now(),
      name: payload.name,
      code: payload.code || payload.name.slice(0, 4).toUpperCase(),
      is_paid: isPaid,
      encashable: payload.encashable,
      annualQuota: payload.annualQuota,
      carryForwardLimit: payload.carryForwardLimit,
      description: payload.description || null,
      is_active: true,
      policies: [{ id: Date.now(), name: payload.name, days_allowed: payload.annualQuota, effective_year: new Date().getFullYear() }],
    };
    this.categoriesStore = [...this.categoriesStore, created];
    return created;
  }

  async updateCategory(
    id: string | number,
    payload: Partial<{
      name: string;
      code: string;
      isPaid: boolean;
      annualQuota: number;
      encashable: boolean;
      carryForwardLimit: number;
      description: string;
    }>
  ): Promise<LeaveCategoryRecord> {
    await sleep();
    const idx = this.categoriesStore.findIndex((c) => String(c.id) === String(id));
    if (idx === -1) throw new Error('Leave category not found.');
    const existing = this.categoriesStore[idx];
    const updated: LeaveCategoryRecord = {
      ...existing,
      ...payload,
      is_paid: payload.isPaid ?? payload.encashable ?? existing.is_paid,
    };
    this.categoriesStore[idx] = updated;
    return updated;
  }

  async deleteCategory(id: string | number): Promise<void> {
    await sleep();
    this.categoriesStore = this.categoriesStore.filter((c) => String(c.id) !== String(id));
  }

  async getBalances(employeeId?: string): Promise<LeaveBalanceRecord[]> {
    await sleep();
    const targetId = employeeId || 'emp-1';
    const empLeaves = this.refreshFromStorage().filter((l) => String(l.employeeId) === String(targetId));

    const calc = (typeKeyword: string, totalDays: number, baseUsed = 0) => {
      const matching = empLeaves.filter((l) => (l.leaveType || '').toLowerCase().includes(typeKeyword));
      const approved = matching
        .filter((l) => l.status === 'Approved')
        .reduce((sum, l) => sum + Number(l.totalDays || l.daysRequested || 0), 0);
      const pending = matching
        .filter((l) => l.status === 'Submitted' || l.status === 'Pending Review')
        .reduce((sum, l) => sum + Number(l.totalDays || l.daysRequested || 0), 0);
      const used = baseUsed + approved;
      return {
        used_days: used,
        pending_days: pending,
        remaining_days: Math.max(0, totalDays - used - pending),
      };
    };

    const annual = calc('annual', 21, 0);
    const sick = calc('sick', 10, 0);
    const exam = calc('exam', 21, 0);
    const compassionate = calc('compassionate', 5, 0);

    return [
      { id: 1, employee_id: targetId, leave_category_id: 1, year: 2026, total_days: 21, ...annual, category: { id: 1, name: 'Annual Leave', code: 'AL', is_paid: true } },
      { id: 2, employee_id: targetId, leave_category_id: 2, year: 2026, total_days: 10, ...sick, category: { id: 2, name: 'Sick Leave', code: 'SL', is_paid: true } },
      { id: 5, employee_id: targetId, leave_category_id: 5, year: 2026, total_days: 21, ...exam, category: { id: 5, name: 'Exam Leave', code: 'EXL', is_paid: true } },
      { id: 6, employee_id: targetId, leave_category_id: 6, year: 2026, total_days: 5, ...compassionate, category: { id: 6, name: 'Compassionate Leave', code: 'CMPL', is_paid: true } },
    ];
  }

  async getTeamCalendar(): Promise<TeamCalendarLeaveEvent[]> {
    await sleep();
    return this.refreshFromStorage()
      .filter((l) => l.status !== 'Rejected' && l.status !== 'Cancelled')
      .map((l) => ({
        id: l.id,
        employeeId: l.employeeId,
        employeeStaffId: l.employeeStaffId,
        employeeName: l.employeeName,
        departmentName: l.departmentName,
        entityName: l.entityName,
        leaveType: l.leaveType,
        startDate: l.startDate,
        endDate: l.endDate,
        totalDays: l.totalDays || l.daysRequested || 1,
        status: l.status,
        approvalStage: l.approvalStage,
      }));
  }

  async submitRequest(request: Omit<LeaveRequest, 'id' | 'appliedDate' | 'status'>): Promise<LeaveRequest> {
    await sleep();
    this.refreshFromStorage();
    if (!request.startDate || !request.endDate || request.endDate < request.startDate) {
      throw new Error('The end date must be on or after the start date.');
    }

    const overlapsExisting = leaveRequests.some(
      (existing) =>
        String(existing.employeeId) === String(request.employeeId) &&
        existing.status !== 'Rejected' &&
        existing.status !== 'Cancelled' &&
        existing.status !== 'Requires Correction' &&
        existing.startDate <= request.endDate &&
        existing.endDate >= request.startDate
    );
    if (overlapsExisting) {
      throw new Error('Leave dates overlap with an existing leave request.');
    }

    const isDirectHrType =
      (request.leaveType || '').toLowerCase().includes('exam') ||
      (request.leaveType || '').toLowerCase().includes('compassionate');
    const stage = isDirectHrType ? 'HR' : request.managerId ? 'MANAGER' : 'HR';
    const newRequest: LeaveRequest = {
      ...request,
      totalDays: request.totalDays || request.daysRequested || 1,
      id: `leave-${Date.now()}`,
      appliedDate: new Date().toISOString(),
      status: stage === 'MANAGER' ? 'Submitted' : 'Pending Review',
      approvalStage: isDirectHrType ? 'HR' : request.approvalStage || stage,
      approvalHistory: [
        {
          actor: request.employeeName,
          stage: 'SUBMITTED',
          decision: 'Submitted',
          status: stage === 'MANAGER' ? 'Submitted' : 'Pending Review',
          comments: isDirectHrType
            ? `Direct HR route per Sheet 7 policy (${request.leaveType}).`
            : request.managerName
              ? `Routed to direct supervisor ${request.managerName}.`
              : 'Routed to HR.',
          timestamp: new Date().toISOString(),
        },
      ],
    };
    leaveRequests.unshift(newRequest);
    saveStorage('leaves', leaveRequests);
    return newRequest;
  }

  async resubmitRequest(
    requestId: string,
    payload: {
      leaveType?: string;
      startDate?: string;
      endDate?: string;
      totalDays?: number;
      reason?: string;
      relievingStaffId?: string | null;
      relievingStaffName?: string | null;
      handoverColleague?: string | null;
    }
  ): Promise<LeaveRequest> {
    await sleep();
    this.refreshFromStorage();
    const index = leaveRequests.findIndex((l) => String(l.id) === String(requestId));
    if (index === -1) throw new Error('Leave request not found');
    const existing = leaveRequests[index];
    const nextStage = existing.managerId ? 'MANAGER' : 'HR';
    const nextStatus = nextStage === 'MANAGER' ? 'Submitted' : 'Pending Review';
    const updated: LeaveRequest = {
      ...existing,
      leaveType: (payload.leaveType as LeaveRequest['leaveType']) || existing.leaveType,
      startDate: payload.startDate || existing.startDate,
      endDate: payload.endDate || existing.endDate,
      totalDays: payload.totalDays ?? existing.totalDays,
      daysRequested: payload.totalDays ?? existing.daysRequested,
      reason: payload.reason ?? existing.reason,
      relievingStaffId: payload.relievingStaffId ?? existing.relievingStaffId,
      relievingStaffName: payload.relievingStaffName ?? existing.relievingStaffName,
      handoverColleague: payload.handoverColleague ?? existing.handoverColleague,
      status: nextStatus as WorkflowStatus,
      approvalStage: nextStage,
      stoppedAtStage: null,
    };
    leaveRequests[index] = updated;
    saveStorage('leaves', leaveRequests);
    return updated;
  }

  async updateStatus(
    requestId: string,
    status: WorkflowStatus,
    actorName: string,
    comments?: string
  ): Promise<LeaveRequest> {
    await sleep();
    this.refreshFromStorage();
    const index = leaveRequests.findIndex((l) => l.id === requestId);
    if (index === -1) throw new Error('Leave request not found');

    const current = leaveRequests[index];
    const currStage = current.approvalStage || 'MANAGER';
    const now = new Date().toISOString();
    let nextStage = currStage;
    let nextStatus = status;
    let stoppedAtStage: string | null = null;

    if (status === 'Approved') {
      if (currStage === 'MANAGER' || currStage === 'DEPARTMENT_HEAD') {
        nextStage = 'HR';
        nextStatus = 'Pending Review';
      } else {
        nextStage = 'COMPLETE';
        nextStatus = 'Approved';
      }
    } else if (status === 'Rejected') {
      nextStage = currStage;
      stoppedAtStage = currStage;
    }

    const history = [...(current.approvalHistory || [])];
    history.push({
      actor: actorName,
      stage: currStage,
      decision: status,
      status: nextStatus,
      comments: comments || null,
      timestamp: now,
    });

    leaveRequests[index] = {
      ...current,
      status: nextStatus,
      approvalStage: nextStage as any,
      stoppedAtStage,
      managerActorName: currStage === 'MANAGER' ? actorName : current.managerActorName,
      managerActedAt: currStage === 'MANAGER' ? now : current.managerActedAt,
      hrActorName: currStage === 'HR' ? actorName : current.hrActorName,
      hrActedAt: currStage === 'HR' ? now : current.hrActedAt,
      approverComments: comments || `Actioned by ${actorName}`,
      approvalHistory: history,
    };
    saveStorage('leaves', leaveRequests);
    return leaveRequests[index];
  }
}

export class MockAttendanceRepository implements IAttendanceRepository {
  private attendanceLogs: AttendanceRecord[] = loadStorage('attendance_logs', [
    {
      id: 'att-1',
      employeeId: 'emp-1',
      employeeStaffId: 'CGCC/004',
      employeeName: 'Dr. Bukola Adeleke',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentName: 'People, Culture & Change',
      date: new Date().toISOString().split('T')[0],
      clockInTime: '07:48 AM',
      status: 'Present',
      verificationSource: 'Biometric_ZKTeco',
      deviceId: 'DEV-ZK-01',
    },
    {
      id: 'att-2',
      employeeId: 'emp-2',
      employeeStaffId: 'CGCC/015',
      employeeName: 'Femi Olatunji',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentName: 'ICT',
      date: new Date().toISOString().split('T')[0],
      clockInTime: '08:02 AM',
      status: 'Present',
      verificationSource: 'Biometric_ZKTeco',
      deviceId: 'DEV-ZK-01',
    },
    {
      id: 'att-3',
      employeeId: 'emp-3',
      employeeStaffId: 'CGCC/072',
      employeeName: 'Blessing Okafor',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentName: 'People, Culture & Change',
      date: new Date().toISOString().split('T')[0],
      clockInTime: '08:24 AM',
      status: 'Late',
      verificationSource: 'Web_SelfService',
      notes: 'Traffic delay on Third Mainland Bridge',
    },
    {
      id: 'att-4',
      employeeId: 'emp-6',
      employeeStaffId: 'CH/018',
      employeeName: 'Chef Kolawole Briggs',
      entityName: 'Citadel Holdings',
      departmentName: 'Cafe',
      date: new Date().toISOString().split('T')[0],
      status: 'On Leave',
      verificationSource: 'Manual_PCCM',
    },
  ]);

  async getTodaySummary(): Promise<any> {
    await sleep();
    return { ...INITIAL_ATTENDANCE_SUMMARY };
  }

  async getRecentLogs(limit = 20): Promise<AttendanceRecord[]> {
    await sleep();
    return this.attendanceLogs.slice(0, limit);
  }

  async getRecentLogsPage(filter?: {
    limit?: number;
    cursor?: number | null;
    date?: string;
    search?: string;
  }): Promise<CursorPage<AttendanceRecord>> {
    await sleep();
    const limit = Math.max(1, filter?.limit ?? 25);
    const startIndex = Math.max(0, filter?.cursor ?? 0);
    const term = (filter?.search || '').trim().toLowerCase();

    const searchFiltered = term
      ? this.attendanceLogs.filter(
          (r) =>
            r.employeeName.toLowerCase().includes(term) ||
            (r.employeeStaffId || '').toLowerCase().includes(term) ||
            (r.departmentName || '').toLowerCase().includes(term) ||
            (r.entityName || '').toLowerCase().includes(term) ||
            (r.status || '').toLowerCase().includes(term)
        )
      : [...this.attendanceLogs];

    const availableDates = Array.from(new Set(searchFiltered.map((r) => r.date).filter(Boolean)))
      .sort()
      .reverse();

    const dateFiltered =
      filter?.date && filter.date !== 'all'
        ? searchFiltered.filter((r) => r.date === filter.date)
        : searchFiltered;

    const slice = dateFiltered.slice(startIndex, startIndex + limit);
    const hasMore = startIndex + limit < dateFiltered.length;
    return {
      data: slice,
      hasMore,
      nextCursor: hasMore ? startIndex + limit : null,
      limit,
      availableDates,
    };
  }

  async recordClockIn(
    employeeId: string,
    employeeName: string,
    staffId: string,
    entity: string,
    dept: string
  ): Promise<AttendanceRecord> {
    await sleep();
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const record: AttendanceRecord = {
      id: `att-${Date.now()}`,
      employeeId,
      employeeStaffId: staffId,
      employeeName,
      entityName: entity,
      departmentName: dept,
      date: now.toISOString().split('T')[0],
      clockInTime: timeStr,
      status: 'Present',
      verificationSource: 'Web_SelfService',
    };
    this.attendanceLogs.unshift(record);
    saveStorage('attendance_logs', this.attendanceLogs);
    return record;
  }

  async recordClockOut(recordId: string): Promise<AttendanceRecord> {
    await sleep();
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const record = this.attendanceLogs.find((r) => r.id === recordId) || {
      id: recordId,
      employeeId: 'self',
      employeeStaffId: 'CGCC/SELF',
      employeeName: 'Logged In User',
      entityName: 'Citadel',
      departmentName: 'Department',
      date: now.toISOString().split('T')[0],
      clockInTime: '08:00 AM',
      status: 'Present' as const,
      verificationSource: 'Web_SelfService' as const,
    };
    record.clockOutTime = timeStr;
    saveStorage('attendance_logs', this.attendanceLogs);
    return record;
  }
}

export class MockAuditRepository implements IAuditRepository {
  async getLogs(filter?: { module?: string; userId?: string; limit?: number }): Promise<AuditLogEntry[]> {
    await sleep();
    let result = [...auditLogs];
    if (filter?.module) {
      result = result.filter((l) => l.module === filter.module);
    }
    if (filter?.userId) {
      result = result.filter((l) => l.userId === filter.userId);
    }
    if (filter?.limit) {
      result = result.slice(0, filter.limit);
    }
    return result;
  }

  async logAction(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<AuditLogEntry> {
    const created: AuditLogEntry = {
      ...entry,
      id: `audit-${Date.now()}`,
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
    };
    auditLogs.unshift(created);
    saveStorage('audit_logs', auditLogs);
    return created;
  }
}

export class MockDocumentRepository implements IDocumentRepository {
  async getAll(filter?: { category?: string; accessLevel?: string }): Promise<HubDocument[]> {
    await sleep();
    let result = [...documents];
    if (filter?.category) {
      result = result.filter((d) => d.category === filter.category);
    }
    if (filter?.accessLevel) {
      result = result.filter((d) => d.accessLevel === filter.accessLevel);
    }
    return result;
  }

  async uploadDocument(doc: Omit<HubDocument, 'id' | 'uploadedDate'>, _file?: File): Promise<HubDocument> {
    await sleep();
    const created: HubDocument = {
      ...doc,
      id: `doc-${Date.now()}`,
      uploadedDate: new Date().toISOString().split('T')[0],
    };
    documents.unshift(created);
    saveStorage('documents', documents);
    return created;
  }

  async getEmployeeDocuments(employeeId: string, filter?: { category?: string }): Promise<HubDocument[]> {
    await sleep();
    return documents.filter(
      (document) =>
        document.employeeId === employeeId && (!filter?.category || document.category === filter.category)
    );
  }

  async uploadEmployeeDocument(
    employeeId: string,
    doc: EmployeeDocumentInput,
    file: File
  ): Promise<HubDocument> {
    await sleep();
    const created: HubDocument = {
      ...doc,
      employeeId,
      id: `doc-${Date.now()}`,
      accessLevel: 'Departmental',
      uploadedBy: 'Current User',
      isSensitive: true,
      version: doc.version ?? '1.0',
      uploadedDate: new Date().toISOString().split('T')[0],
      fileName: file.name,
      fileSize: file.size >= 1024 * 1024
        ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(file.size / 1024))} KB`,
      fileType: file.type.split('/')[1]?.toUpperCase() || 'FILE',
      versionNumber: 1,
    };
    documents.unshift(created);
    saveStorage('documents', documents);
    return created;
  }

  async replaceEmployeeDocument(
    employeeId: string,
    documentId: string,
    doc: EmployeeDocumentInput,
    file: File
  ): Promise<HubDocument> {
    await sleep();
    const previous = documents.find((document) => document.id === documentId && document.employeeId === employeeId);
    if (!previous) throw new Error('Document not found');
    documents = documents.filter((document) => document.id !== documentId);
    const created: HubDocument = {
      ...doc,
      employeeId,
      id: `doc-${Date.now()}`,
      accessLevel: previous.accessLevel,
      uploadedBy: previous.uploadedBy,
      isSensitive: previous.isSensitive,
      version: doc.version ?? previous.version ?? '1.0',
      uploadedDate: new Date().toISOString().split('T')[0],
      fileName: file.name,
      fileSize: file.size >= 1024 * 1024
        ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(file.size / 1024))} KB`,
      fileType: file.type.split('/')[1]?.toUpperCase() || 'FILE',
      versionNumber: (previous.versionNumber ?? 1) + 1,
      previousVersionId: previous.id,
    };
    documents.unshift(created);
    saveStorage('documents', documents);
    return created;
  }

  async deleteEmployeeDocument(employeeId: string, documentId: string): Promise<void> {
    await sleep();
    const exists = documents.some((document) => document.id === documentId && document.employeeId === employeeId);
    if (!exists) throw new Error('Document not found');
    documents = documents.filter((document) => document.id !== documentId);
    saveStorage('documents', documents);
  }

  async downloadEmployeeDocument(employeeId: string, documentId: string): Promise<Blob> {
    await sleep();
    const document = documents.find((item) => item.id === documentId && item.employeeId === employeeId);
    if (!document) throw new Error('Document not found');
    return new Blob([`${document.title}\n\nMock copy of ${document.fileName}.`], { type: 'text/plain' });
  }
}

export class MockNotificationRepository implements INotificationRepository {
  async getAll(): Promise<SystemNotification[]> {
    await sleep();
    return [...notifications];
  }

  async markAsRead(id: string): Promise<void> {
    await sleep();
    notifications = notifications.map((n) => (n.id === id ? { ...n, isRead: true } : n));
    saveStorage('notifications', notifications);
  }

  async markAllAsRead(): Promise<void> {
    await sleep();
    notifications = notifications.map((n) => ({ ...n, isRead: true }));
    saveStorage('notifications', notifications);
  }
}

export class MockTalentRepository implements ITalentRepository {
  private recalculateJourney(journey: OnboardingJourney): OnboardingJourney {
    const tasks = (journey.tasks || []).map((t, idx) => ({ ...t, order: t.order ?? idx + 1 }));
    const completedCount = tasks.filter((t) => Boolean(t.isCompleted)).length;
    const progress = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;
    const docsComplete = (journey.requiredDocuments || []).every(
      (d) => Boolean(d.isConditional) || Boolean(d.isSubmitted)
    );
    const oriComplete = (journey.orientationItems || []).every((i) => Boolean(i.isCompleted));
    return {
      ...journey,
      tasks,
      overallProgressPercent: progress,
      status: tasks.length > 0 && completedCount === tasks.length && docsComplete && oriComplete
        ? 'Completed'
        : journey.status === 'Delayed'
        ? 'Delayed'
        : 'In Progress',
      updatedAt: new Date().toISOString(),
    };
  }

  async getOnboardingJourneys(): Promise<OnboardingJourney[]> {
    await sleep();
    return onboardingJourneys.map((j) => ({ ...j, version: j.version ?? 1 }));
  }

  async toggleTaskCompletion(
    journeyId: string,
    taskId: string,
    isCompleted: boolean,
    version?: number
  ): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (version !== undefined && (journey.version ?? 1) !== version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }
    const taskIndex = journey.tasks.findIndex((t) => t.id === taskId);
    if (taskIndex === -1) throw new Error('Task not found');

    const targetTask = journey.tasks[taskIndex];
    const tasksById = new Map(journey.tasks.map((t) => [t.id, t]));

    if (isCompleted) {
      const blocking = (targetTask.dependsOnTaskIds || [])
        .map((depId) => tasksById.get(depId))
        .filter((dep): dep is OnboardingTask => Boolean(dep && !dep.isCompleted));
      if (blocking.length > 0) {
        throw new Error(`Cannot complete task until prerequisite(s) finish: ${blocking.map((b) => b.title).join(', ')}`);
      }
    } else {
      const dependentsDone = journey.tasks.filter(
        (t) => t.id !== taskId && t.isCompleted && (t.dependsOnTaskIds || []).includes(taskId)
      );
      if (dependentsDone.length > 0) {
        throw new Error(
          `Cannot reopen prerequisite task while dependent task(s) are completed: ${dependentsDone.map((d) => d.title).join(', ')}`
        );
      }
    }

    const updatedTasks = [...journey.tasks];
    updatedTasks[taskIndex] = {
      ...targetTask,
      isCompleted,
      status: isCompleted ? 'Completed' : 'Pending',
      completedAt: isCompleted ? new Date().toISOString().split('T')[0] : undefined,
    };

    const updated = this.recalculateJourney({
      ...journey,
      tasks: updatedTasks,
      version: (journey.version ?? 1) + 1,
    });
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    return updated;
  }

  async createOnboardingTask(
    journeyId: string,
    newTask: Omit<OnboardingTask, 'id' | 'isCompleted'>,
    version?: number
  ): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (version !== undefined && (journey.version ?? 1) !== version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }

    const existingIds = new Set(journey.tasks.map((t) => t.id));
    for (const depId of newTask.dependsOnTaskIds || []) {
      if (!existingIds.has(depId)) {
        throw new Error(`Invalid prerequisite task reference "${depId}".`);
      }
    }

    const task: OnboardingTask = {
      ...newTask,
      id: `task-custom-${Date.now()}`,
      order: journey.tasks.length + 1,
      dependsOnTaskIds: newTask.dependsOnTaskIds ? [...newTask.dependsOnTaskIds] : [],
      isCompleted: false,
      status: 'Pending',
    };

    const updated = this.recalculateJourney({
      ...journey,
      tasks: [...journey.tasks, task],
      version: (journey.version ?? 1) + 1,
    });
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    return updated;
  }

  async reorderOnboardingTasks(
    journeyId: string,
    taskIds: string[],
    version?: number
  ): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (version !== undefined && (journey.version ?? 1) !== version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }
    const existingMap = new Map(journey.tasks.map((t) => [t.id, t]));
    if (taskIds.length !== journey.tasks.length) {
      throw new Error('Reordered task list must include every task in the journey.');
    }
    const reordered = taskIds.map((id, idx) => {
      const found = existingMap.get(id);
      if (!found) throw new Error(`Unknown task ID ${id} in reorder payload.`);
      return { ...found, order: idx + 1 };
    });

    const updated: OnboardingJourney = {
      ...journey,
      tasks: reordered,
      version: (journey.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    return updated;
  }

  async sendTaskReminder(journeyId: string, taskId: string): Promise<boolean> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) return false;
    const journey = onboardingJourneys[jIndex];
    const tIndex = journey.tasks.findIndex((t) => t.id === taskId);
    if (tIndex === -1) return false;

    const sentAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    journey.tasks[tIndex] = { ...journey.tasks[tIndex], reminderSentAt: sentAt };
    saveStorage('onboarding', onboardingJourneys);

    notifications.unshift({
      id: `notif-rem-${Date.now()}`,
      title: `Onboarding Task Reminder — ${journey.employeeName}`,
      message: `Reminder for "${journey.tasks[tIndex].title}" (${journey.tasks[tIndex].department} • Due ${journey.tasks[tIndex].dueDate || journey.tasks[tIndex].timeline}).`,
      type: 'SYSTEM_ALERT',
      category: 'Talent',
      isRead: false,
      timestamp: 'Just now',
    });
    saveStorage('notifications', notifications);
    return true;
  }

  async sendBulkTaskReminders(journeyId: string): Promise<{ remindedCount: number; journey: OnboardingJourney }> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    const sentAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let remindedCount = 0;
    const updatedTasks = journey.tasks.map((t) => {
      if (!t.isCompleted) {
        remindedCount += 1;
        return { ...t, reminderSentAt: sentAt };
      }
      return t;
    });
    const updated = {
      ...journey,
      tasks: updatedTasks,
      version: (journey.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    if (remindedCount > 0) {
      notifications.unshift({
        id: `notif-bulk-rem-${Date.now()}`,
        title: `Onboarding Escalation Reminders — ${journey.employeeName}`,
        message: `Sent ${remindedCount} reminders for pending onboarding deliverables.`,
        type: 'SYSTEM_ALERT',
        category: 'Talent',
        isRead: false,
        timestamp: 'Just now',
      });
      saveStorage('notifications', notifications);
    }
    return { remindedCount, journey: updated };
  }

  async completeOnboardingJourney(journeyId: string, version?: number): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (version !== undefined && (journey.version ?? 1) !== version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }
    const blockers: string[] = [];
    const pendingTasks = journey.tasks.filter((t) => !t.isCompleted).length;
    if (pendingTasks > 0) blockers.push(`${pendingTasks} pending onboarding task(s)`);
    const pendingDocs = (journey.requiredDocuments || []).filter((d) => !d.isConditional && !d.isSubmitted).length;
    if (pendingDocs > 0) blockers.push(`${pendingDocs} mandatory compliance document(s)`);
    const pendingOri = (journey.orientationItems || []).filter((i) => !i.isCompleted).length;
    if (pendingOri > 0) blockers.push(`${pendingOri} orientation item(s)`);
    if (blockers.length > 0) {
      throw new Error(`Cannot mark onboarding completed with remaining items: ${blockers.join(', ')}.`);
    }
    const updated: OnboardingJourney = {
      ...journey,
      status: 'Completed',
      overallProgressPercent: 100,
      version: (journey.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    return updated;
  }

  async decideProbation(
    journeyId: string,
    payload: {
      decision: 'CONFIRM' | 'EXTEND' | 'REJECT';
      notes: string;
      confirmationDate?: string;
      extensionMonths?: number;
      extendDays?: number;
      version?: number;
    }
  ): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (payload.version !== undefined && (journey.version ?? 1) !== payload.version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }
    if (!payload.notes || payload.notes.trim().length < 3) {
      throw new Error('Please provide justification notes (at least 3 characters) for the probation decision.');
    }

    let probationStatus: OnboardingJourney['probationStatus'] = 'confirmed';
    let nextEndDate = journey.probationEndDate || null;
    if (payload.decision === 'EXTEND') {
      probationStatus = 'extended';
      const months = payload.extensionMonths ?? Math.max(1, Math.round((payload.extendDays ?? 90) / 30));
      const base = journey.probationEndDate ? new Date(journey.probationEndDate) : new Date();
      base.setMonth(base.getMonth() + months);
      nextEndDate = base.toISOString().slice(0, 10);
    } else if (payload.decision === 'REJECT') {
      probationStatus = 'rejected';
    }

    const updated: OnboardingJourney = {
      ...journey,
      probationStatus,
      probationEndDate: nextEndDate,
      probationDecisionNotes: payload.notes.trim(),
      status: payload.decision === 'CONFIRM' ? 'Completed' : journey.status,
      overallProgressPercent: payload.decision === 'CONFIRM' ? 100 : journey.overallProgressPercent,
      version: (journey.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);

    const empIdx = employees.findIndex(
      (e) => String(e.id) === String(journey.employeeId) || e.staffId === journey.staffId
    );
    if (empIdx >= 0) {
      if (payload.decision === 'CONFIRM') {
        employees[empIdx] = {
          ...employees[empIdx],
          status: 'Confirmed',
          contractStatus: 'Permanent',
          confirmationDate: payload.confirmationDate || new Date().toISOString().slice(0, 10),
        };
      } else if (payload.decision === 'REJECT') {
        employees[empIdx] = {
          ...employees[empIdx],
          status: 'Terminated',
          contractStatus: 'Inactive',
        };
      }
      saveStorage('employees', employees);
    }

    return updated;
  }

  async toggleDocumentSubmission(
    journeyId: string,
    docId: string,
    isSubmitted: boolean,
    version?: number
  ): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (version !== undefined && (journey.version ?? 1) !== version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }

    const docs = [...(journey.requiredDocuments || [])];
    const dIdx = docs.findIndex((d) => d.id === docId);
    if (dIdx >= 0) {
      docs[dIdx] = {
        ...docs[dIdx],
        isSubmitted,
        submittedAt: isSubmitted ? new Date().toISOString().split('T')[0] : undefined,
      };
    }

    const updated = this.recalculateJourney({
      ...journey,
      requiredDocuments: docs,
      version: (journey.version ?? 1) + 1,
    });
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    return updated;
  }

  async toggleOrientationItem(
    journeyId: string,
    itemId: string,
    isCompleted: boolean,
    version?: number
  ): Promise<OnboardingJourney> {
    await sleep();
    const jIndex = onboardingJourneys.findIndex((j) => j.id === journeyId);
    if (jIndex === -1) throw new Error('Journey not found');
    const journey = onboardingJourneys[jIndex];
    if (version !== undefined && (journey.version ?? 1) !== version) {
      throw new Error('Conflict (409): This onboarding journey was updated by another user. Please refresh.');
    }

    const items = [...(journey.orientationItems || [])];
    const iIdx = items.findIndex((i) => i.id === itemId);
    if (iIdx >= 0) {
      items[iIdx] = { ...items[iIdx], isCompleted };
    }

    const updated = this.recalculateJourney({
      ...journey,
      orientationItems: items,
      version: (journey.version ?? 1) + 1,
    });
    onboardingJourneys[jIndex] = updated;
    saveStorage('onboarding', onboardingJourneys);
    return updated;
  }

  async getRequisitions(): Promise<RecruitmentRequisition[]> {
    await sleep();
    return [...requisitions];
  }

  async createRequisition(requisition: RecruitmentRequisition): Promise<RecruitmentRequisition> {
    await sleep();
    requisitions = [requisition, ...requisitions];
    saveStorage('requisitions', requisitions);
    return requisition;
  }

  async updateRequisitionStatus(
    id: string,
    status: RecruitmentRequisition['status']
  ): Promise<RecruitmentRequisition> {
    await sleep();
    const index = requisitions.findIndex((requisition) => requisition.id === id);
    if (index < 0) throw new Error(`Requisition ${id} not found`);
    const updated = { ...requisitions[index], status };
    requisitions[index] = updated;
    saveStorage('requisitions', requisitions);
    return updated;
  }

  async createOnboardingJourney(journey: OnboardingJourney): Promise<OnboardingJourney> {
    await sleep();
    const enriched: OnboardingJourney = {
      ...journey,
      version: 1,
      updatedAt: new Date().toISOString(),
      requiredDocuments:
        journey.requiredDocuments && journey.requiredDocuments.length > 0
          ? journey.requiredDocuments
          : [
              { id: 'doc-bio', name: 'Employee Bio-Data Form', isSubmitted: false },
              { id: 'doc-emg', name: 'Emergency Contact Information', isSubmitted: false },
              { id: 'doc-ben', name: 'Benefits Enrollment Paperwork (HMO / Pension)', isSubmitted: false },
              { id: 'doc-pay', name: 'Payroll & Bank Account Details', isSubmitted: false },
              { id: 'doc-hbk', name: 'Employee Handbook featuring all company policies', isSubmitted: false },
              { id: 'doc-sop', name: 'Standard Operating Procedure (SOP) manual', isSubmitted: false },
              {
                id: 'doc-nda',
                name: 'Non-disclosure agreement, non-compete, or confidentiality agreement',
                isSubmitted: false,
                isConditional: true,
                conditionNote: 'Conditional (if applicable): Required for roles with access to confidential data.',
              },
            ],
      orientationItems:
        journey.orientationItems && journey.orientationItems.length > 0
          ? journey.orientationItems
          : [
              { id: 'ori-tour', name: 'Show new hires office space, parking spots & break room', isCompleted: false },
              { id: 'ori-id', name: 'Create Employee ID & Biometric Access Pass', isCompleted: false },
              { id: 'ori-desk', name: 'Set up work space, computer, phone, and supplies', isCompleted: false },
              { id: 'ori-gift', name: 'Place Citadel Welcome Gift (Swag Mug, T-Shirt, Stationery) on desk', isCompleted: false },
            ],
    };
    onboardingJourneys = [enriched, ...onboardingJourneys];
    saveStorage('onboarding', onboardingJourneys);
    return enriched;
  }

  async getChecklistTemplates(): Promise<OnboardingChecklistTemplate[]> {
    await sleep();
    return checklistTemplates.map((t) => ({ ...t, version: t.version ?? 1 }));
  }

  async createChecklistTemplate(template: OnboardingChecklistTemplate): Promise<OnboardingChecklistTemplate> {
    await sleep();
    const stored: OnboardingChecklistTemplate = {
      ...template,
      version: 1,
      taskCount: template.tasks?.length ?? template.taskCount ?? 0,
      tasks: (template.tasks || []).map((t, idx) => ({ ...t, order: t.order ?? idx + 1 })),
    };
    checklistTemplates = [stored, ...checklistTemplates];
    saveStorage('checklist_templates', checklistTemplates);
    return stored;
  }

  async updateChecklistTemplate(
    id: string,
    template: OnboardingChecklistTemplate,
    version?: number
  ): Promise<OnboardingChecklistTemplate> {
    await sleep();
    const idx = checklistTemplates.findIndex((t) => t.id === id);
    if (idx < 0) throw new Error('Checklist template not found');
    const existing = checklistTemplates[idx];
    if (version !== undefined && (existing.version ?? 1) !== version) {
      throw new Error('Conflict (409): This checklist template was modified by another user. Please refresh.');
    }
    const updated: OnboardingChecklistTemplate = {
      ...existing,
      ...template,
      id: existing.id,
      tasks: (template.tasks || existing.tasks || []).map((t, i) => ({ ...t, order: i + 1 })),
      taskCount: (template.tasks || existing.tasks || []).length,
      version: (existing.version ?? 1) + 1,
    };
    checklistTemplates[idx] = updated;
    saveStorage('checklist_templates', checklistTemplates);
    return updated;
  }
}

export class MockPayrollRepository implements IPayrollRepository {
  async getSalaryTemplates(): Promise<SalaryTemplate[]> {
    await sleep();
    return [...salaryTemplates];
  }

  async createSalaryTemplate(template: Omit<SalaryTemplate, 'id' | 'created_at' | 'updated_at'>): Promise<SalaryTemplate> {
    await sleep();
    const newTemplate: SalaryTemplate = {
      ...template,
      id: `st-${Date.now()}`,
      created_at: new Date().toISOString(),
    };
    salaryTemplates = [newTemplate, ...salaryTemplates];
    saveStorage('salary_templates', salaryTemplates);
    return newTemplate;
  }

  async getAssignments(): Promise<EmployeeSalaryAssignment[]> {
    await sleep();
    return [...payrollAssignments];
  }

  async assignSalaryTemplate(assignment: {
    employee_id: string;
    salary_template_id: string;
    effective_date: string;
    override_basic_salary?: number | null;
    custom_allowances?: any[];
    custom_deductions?: any[];
    notes?: string;
  }): Promise<EmployeeSalaryAssignment> {
    await sleep();
    const matchedTemplate = salaryTemplates.find((t) => t.id === assignment.salary_template_id);
    const matchedEmployee = employees.find((e) => e.id === assignment.employee_id);

    const newAssignment: EmployeeSalaryAssignment = {
      id: `assign-${Date.now()}`,
      employee_id: assignment.employee_id,
      salary_template_id: assignment.salary_template_id,
      salary_template: matchedTemplate,
      employee: matchedEmployee
        ? {
            id: matchedEmployee.id,
            name: `${matchedEmployee.firstName} ${matchedEmployee.lastName}`,
            staff_id: matchedEmployee.staffId,
            department_name: matchedEmployee.departmentName,
            job_title: matchedEmployee.jobTitle,
          }
        : undefined,
      effective_date: assignment.effective_date,
      basic_salary: assignment.override_basic_salary ?? matchedTemplate?.basic_salary ?? 0,
      override_basic_salary: assignment.override_basic_salary,
      custom_allowances: assignment.custom_allowances,
      custom_deductions: assignment.custom_deductions,
      is_active: true,
      notes: assignment.notes,
      created_at: new Date().toISOString(),
    };
    payrollAssignments = [newAssignment, ...payrollAssignments];
    saveStorage('payroll_assignments', payrollAssignments);
    return newAssignment;
  }

  async getPayrollRuns(): Promise<PayrollRun[]> {
    await sleep();
    return [...payrollRuns];
  }

  async getPayrollRun(id: string): Promise<PayrollRun> {
    await sleep();
    const match = payrollRuns.find((r) => r.id === id);
    if (!match) throw new Error(`Payroll run ${id} not found.`);
    return this.enrichRunWithCitadelMetadata(match);
  }

  private findQualifyingLeave(employeeId: string, periodStart: string, periodEnd: string): LeaveRequest | undefined {
    return leaveRequests.find((lr) => {
      if (String(lr.employeeId) !== String(employeeId)) return false;
      const statusLower = String(lr.status || '').toLowerCase();
      if (statusLower !== 'approved') return false;
      const start = String(lr.startDate || '').slice(0, 10);
      const end = String(lr.endDate || '').slice(0, 10);
      if (!start || !end) return false;
      return start <= periodEnd && end >= periodStart;
    });
  }

  private resolveComponentSplitForMock(assignment: EmployeeSalaryAssignment | undefined, tpl: SalaryTemplate | undefined, fallbackBasic: number, fallbackAllowances: number) {
    const basic = Number(assignment?.override_basic_salary ?? assignment?.basic_salary ?? tpl?.basic_salary ?? fallbackBasic ?? 0);
    let housing = Number(assignment?.house_rent ?? tpl?.house_rent ?? 0);
    let transport = Number(assignment?.conveyance_allowance ?? tpl?.conveyance_allowance ?? 0);
    let other = Number(assignment?.medical_allowance ?? tpl?.medical_allowance ?? 0) + Number(assignment?.other_allowance ?? tpl?.other_allowance ?? 0);

    const allowanceList = assignment?.custom_allowances ?? tpl?.allowances ?? [];
    if (housing === 0 && transport === 0 && other === 0 && Array.isArray(allowanceList) && allowanceList.length > 0) {
      for (const a of allowanceList) {
        const label = String(a.name || '').toLowerCase();
        const amt = a.is_percentage ? Math.round((basic * Number(a.amount || 0)) / 100) : Number(a.amount || 0);
        if (label.includes('hous') || label.includes('rent')) housing += amt;
        else if (label.includes('trans') || label.includes('convey')) transport += amt;
        else other += amt;
      }
    }

    // If still unsplit, default to 30% Housing / 30% Transport split of fallback allowances
    if (housing === 0 && transport === 0 && other === 0 && fallbackAllowances > 0) {
      housing = Math.round(fallbackAllowances * 0.5 * 100) / 100;
      transport = Math.round((fallbackAllowances - housing) * 100) / 100;
    }

    return { basic, housing, transport, other };
  }

  private buildCitadelMockItem(
    run: PayrollRun,
    employee: Employee,
    assignment: EmployeeSalaryAssignment | undefined,
    tpl: SalaryTemplate | undefined,
    overrides: {
      days_in_month?: number;
      days_worked?: number;
      leave_allowance?: number;
      leave_request_id?: string | null;
      paye_etr?: number | null;
      voluntary_pension_deduction?: number;
      development_levy_deduction?: number;
      loan_deduction?: number;
    },
    existingId?: string
  ): PayrollItem {
    const startMs = Date.parse(run.period_start);
    const endMs = Date.parse(run.period_end);
    const periodDays = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? Math.max(1, Math.min(31, Math.round((endMs - startMs) / 86400000) + 1))
      : 30;
    const daysInMonth = Math.max(1, Math.min(31, Number(overrides.days_in_month ?? run.days_in_month ?? periodDays)));
    const daysWorked = Math.max(0, Math.min(daysInMonth, Number(overrides.days_worked ?? daysInMonth)));

    const split = this.resolveComponentSplitForMock(assignment, tpl, Number(assignment?.basic_salary ?? 0), 0);
    const activeLoan = employeeLoans.find((l) => String(l.employee_id) === String(employee.id) && l.status === 'active');
    const loanDeduction = overrides.loan_deduction !== undefined
      ? Math.max(0, Number(overrides.loan_deduction))
      : Number(activeLoan?.monthly_installment ?? activeLoan?.installment_amount ?? 0);

    const defaultEtr = Number(assignment?.tax_percent ?? tpl?.tax_percent ?? 0);
    const payeEtr = overrides.paye_etr !== undefined && overrides.paye_etr !== null
      ? Number(overrides.paye_etr)
      : defaultEtr;

    const qualifyingLeave = this.findQualifyingLeave(employee.id, run.period_start, run.period_end);
    const leaveAllowance = Math.max(0, Number(overrides.leave_allowance ?? 0));
    const voluntaryPension = Math.max(0, Number(overrides.voluntary_pension_deduction ?? 0));
    const developmentLevy = Math.max(0, Number(overrides.development_levy_deduction ?? 0));

    const calc = computeCitadelScheduleItemPreview({
      basicMonthly: split.basic,
      housingMonthly: split.housing,
      transportMonthly: split.transport,
      otherMonthlyAllowance: split.other,
      daysInMonth,
      daysWorked,
      leaveAllowance,
      payeEtr,
      voluntaryPension,
      loanDeduction,
      developmentLevy,
    });

    const prorationRatio = daysInMonth > 0 ? daysWorked / daysInMonth : 1;
    const proratedBasic = Math.round(split.basic * prorationRatio * 100) / 100;
    const proratedAllowances = Math.round((calc.monthGross - proratedBasic) * 100) / 100;

    return {
      id: existingId || `item-${run.id}-${employee.id}-${Date.now()}`,
      payroll_run_id: run.id,
      employee_id: employee.id,
      salary_assignment_id: assignment?.id ?? null,
      employee: {
        id: employee.id,
        first_name: employee.firstName,
        last_name: employee.lastName,
        name: `${employee.firstName} ${employee.lastName}`.trim(),
        full_name: `${employee.firstName} ${employee.lastName}`.trim(),
        staff_id: employee.staffId,
        department_name: employee.departmentName,
        position: employee.jobTitle,
      },
      basic_monthly: split.basic,
      housing_monthly: split.housing,
      transport_monthly: split.transport,
      other_monthly_allowance: split.other,
      monthly_gross: calc.monthlyGross,
      days_in_month: daysInMonth,
      days_worked: daysWorked,
      earning_per_day: calc.earningPerDay,
      month_gross: calc.monthGross,
      leave_allowance: calc.leaveAllowance,
      leave_request_id: calc.leaveAllowance > 0 ? (overrides.leave_request_id ?? qualifyingLeave?.id ?? null) : null,
      total_gross_with_leave: calc.totalGrossWithLeave,
      basic_salary: proratedBasic,
      allowance_total: Math.max(0, proratedAllowances),
      gross_salary: calc.totalGrossWithLeave,
      provident_fund_deduction: calc.pensionContribution,
      provident_fund_amount: calc.pensionContribution,
      voluntary_pension_deduction: calc.voluntaryPensionContribution,
      paye_etr: calc.payeEtr,
      tax_deduction: calc.payeTax,
      tax_amount: calc.payeTax,
      loan_deduction: calc.loanDeduction,
      loan_repayment_amount: calc.loanDeduction,
      development_levy_deduction: calc.developmentLevy,
      other_deduction: 0,
      employer_pf_contribution: calc.employerPension,
      nsitf_contribution: calc.nsitf,
      nhf_deduction: 0,
      total_deduction: calc.totalDeductions,
      deduction_total: calc.totalDeductions,
      net_payable: calc.monthlyNetPay,
      net_salary: calc.monthlyNetPay,
      calculation_status: 'calculated',
      has_qualifying_leave: Boolean(qualifyingLeave),
      qualifying_leave_id: qualifyingLeave?.id ?? null,
      qualifying_leave_type: qualifyingLeave?.leaveType ?? null,
      qualifying_leave_dates: qualifyingLeave ? `${qualifyingLeave.startDate} to ${qualifyingLeave.endDate}` : null,
      payment_status: 'unpaid',
      payment_method: 'Direct Bank Transfer',
    };
  }

  private enrichRunWithCitadelMetadata(run: PayrollRun): PayrollRun {
    const startMs = Date.parse(run.period_start);
    const endMs = Date.parse(run.period_end);
    const inferredDays = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? Math.max(1, Math.min(31, Math.round((endMs - startMs) / 86400000) + 1))
      : 30;
    const runDays = Number(run.days_in_month || inferredDays);
    const items = (run.items || []).map((item) => {
      const emp = employees.find((e) => String(e.id) === String(item.employee_id));
      const assignment = payrollAssignments.find((a) => String(a.employee_id) === String(item.employee_id) && a.is_active);
      const tpl = assignment ? salaryTemplates.find((t) => String(t.id) === String(assignment.salary_template_id)) : undefined;
      const split = this.resolveComponentSplitForMock(assignment, tpl, Number(item.basic_salary || 0), Number(item.allowance_total || 0));
      const qualifyingLeave = this.findQualifyingLeave(item.employee_id, run.period_start, run.period_end);

      const basicMonthly = item.basic_monthly ?? split.basic;
      const housingMonthly = item.housing_monthly ?? split.housing;
      const transportMonthly = item.transport_monthly ?? split.transport;
      const otherMonthly = item.other_monthly_allowance ?? split.other;
      const monthlyGross = item.monthly_gross ?? Math.round((basicMonthly + housingMonthly + transportMonthly + otherMonthly) * 100) / 100;
      const daysInMonth = item.days_in_month ?? runDays;
      const daysWorked = item.days_worked ?? daysInMonth;
      const earningPerDay = item.earning_per_day ?? (daysInMonth > 0 ? Math.round((monthlyGross / daysInMonth) * 100) / 100 : 0);
      const monthGross = item.month_gross ?? Math.round((Number(item.basic_salary || 0) + Number(item.allowance_total || 0)) * 100) / 100;
      const leaveAllowance = Number(item.leave_allowance ?? 0);
      const totalGrossWithLeave = item.total_gross_with_leave ?? Math.round((monthGross + leaveAllowance) * 100) / 100;
      const tax = Number(item.tax_deduction ?? item.tax_amount ?? 0);
      const etr = item.paye_etr !== undefined && item.paye_etr !== null
        ? Number(item.paye_etr)
        : (totalGrossWithLeave > 0 ? Number(((tax / totalGrossWithLeave) * 100).toFixed(4)) : 0);
      const proratedBht = Math.round(((basicMonthly + housingMonthly + transportMonthly) * (daysWorked / Math.max(1, daysInMonth))) * 100) / 100;

      return {
        ...item,
        employee: item.employee ? {
          ...item.employee,
          first_name: item.employee.first_name ?? emp?.firstName,
          last_name: item.employee.last_name ?? emp?.lastName,
        } : undefined,
        basic_monthly: basicMonthly,
        housing_monthly: housingMonthly,
        transport_monthly: transportMonthly,
        other_monthly_allowance: otherMonthly,
        monthly_gross: monthlyGross,
        days_in_month: daysInMonth,
        days_worked: daysWorked,
        earning_per_day: earningPerDay,
        month_gross: monthGross,
        leave_allowance: leaveAllowance,
        total_gross_with_leave: totalGrossWithLeave,
        provident_fund_deduction: Number(item.provident_fund_deduction ?? item.provident_fund_amount ?? 0),
        voluntary_pension_deduction: Number(item.voluntary_pension_deduction ?? 0),
        paye_etr: etr,
        tax_deduction: tax,
        loan_deduction: Number(item.loan_deduction ?? item.loan_repayment_amount ?? 0),
        development_levy_deduction: Number(item.development_levy_deduction ?? 0),
        employer_pf_contribution: item.employer_pf_contribution ?? Math.round(proratedBht * 0.1 * 100) / 100,
        nsitf_contribution: item.nsitf_contribution ?? Math.round(monthGross * 0.01 * 100) / 100,
        has_qualifying_leave: Boolean(qualifyingLeave),
        qualifying_leave_id: qualifyingLeave?.id ?? null,
        qualifying_leave_type: qualifyingLeave?.leaveType ?? null,
        qualifying_leave_dates: qualifyingLeave ? `${qualifyingLeave.startDate} to ${qualifyingLeave.endDate}` : null,
      };
    });

    return { ...run, days_in_month: runDays, items };
  }

  private recalcMockRunTotals(run: PayrollRun): void {
    const items = run.items || [];
    const totalBasic = Math.round(items.reduce((acc, i) => acc + Number(i.basic_salary || 0), 0) * 100) / 100;
    const totalAllowance = Math.round(items.reduce((acc, i) => acc + Number(i.allowance_total || 0), 0) * 100) / 100;
    const totalGross = Math.round(items.reduce((acc, i) => acc + Number(i.total_gross_with_leave ?? i.gross_salary ?? 0), 0) * 100) / 100;
    const totalDeduction = Math.round(items.reduce((acc, i) => acc + Number(i.total_deduction ?? i.deduction_total ?? 0), 0) * 100) / 100;
    const totalNet = Math.round(items.reduce((acc, i) => acc + Number(i.net_payable ?? i.net_salary ?? 0), 0) * 100) / 100;
    run.total_basic = totalBasic;
    run.total_allowance = totalAllowance;
    run.total_gross = totalGross;
    run.gross_total = totalGross;
    run.total_deduction = totalDeduction;
    run.deduction_total = totalDeduction;
    run.total_net = totalNet;
    run.net_total = totalNet;
  }

  async generatePayrollRun(data: {
    title?: string;
    period_label?: string;
    pay_frequency?: string;
    calculation_mode?: 'citadel_template' | 'legacy';
    days_in_month?: number;
    period_start: string;
    period_end: string;
    pay_date?: string;
    notes?: string;
    employee_id?: string | number;
    employee_ids?: Array<string | number>;
    employee_overrides?: import('../types/payroll').PayrollEmployeeOverrideInput[];
  }): Promise<PayrollRun> {
    await sleep();
    const runId = `run-${Date.now()}`;
    const startMs = Date.parse(data.period_start);
    const endMs = Date.parse(data.period_end);
    const inferredDays = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? Math.max(1, Math.min(31, Math.round((endMs - startMs) / 86400000) + 1))
      : 30;
    const daysInMonth = Math.max(1, Math.min(31, Number(data.days_in_month ?? inferredDays)));

    const requestedIds = Array.isArray(data.employee_ids) && data.employee_ids.length > 0
      ? data.employee_ids.map(String)
      : data.employee_id
        ? [String(data.employee_id)]
        : null;

    if (requestedIds && new Set(requestedIds).size !== requestedIds.length) {
      throw new Error('Duplicate employee entries are not permitted in the same payroll run.');
    }

    const overridesByEmp = new Map<string, import('../types/payroll').PayrollEmployeeOverrideInput>();
    for (const ov of data.employee_overrides || []) {
      overridesByEmp.set(String(ov.employee_id), ov);
    }

    const activeAssignments = payrollAssignments.filter((a) => a.is_active);
    const targetEmployees = requestedIds
      ? employees.filter((e) => requestedIds.includes(String(e.id)))
      : employees.filter((e) => activeAssignments.some((a) => String(a.employee_id) === String(e.id)));

    const newRun: PayrollRun = {
      id: runId,
      run_number: `PR-${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${Math.floor(100 + Math.random() * 900)}`,
      title: data.title || data.period_label || `Payroll Run for ${data.period_start} to ${data.period_end}`,
      period_label: data.period_label || data.title || `Payroll Run for ${data.period_start} to ${data.period_end}`,
      calculation_mode: data.calculation_mode || 'citadel_template',
      days_in_month: daysInMonth,
      period_start: data.period_start,
      period_end: data.period_end,
      pay_date: data.pay_date || new Date().toISOString().split('T')[0],
      status: 'draft',
      currency: 'NGN',
      total_basic: 0,
      total_allowance: 0,
      total_gross: 0,
      total_deduction: 0,
      total_net: 0,
      notes: data.notes,
      created_at: new Date().toISOString(),
      items: [],
    };

    if (targetEmployees.length > 0) {
      newRun.items = targetEmployees.map((emp) => {
        const assignment = activeAssignments.find((a) => String(a.employee_id) === String(emp.id));
        if (!assignment) {
          throw new Error(`Cannot generate payroll: ${emp.firstName} ${emp.lastName} has no active salary structure assignment.`);
        }
        const tpl = salaryTemplates.find((t) => String(t.id) === String(assignment.salary_template_id));
        const ov = overridesByEmp.get(String(emp.id));
        const ovLeave = Number(ov?.leave_allowance ?? 0);
        if (ovLeave > 0 && !this.findQualifyingLeave(emp.id, data.period_start, data.period_end)) {
          throw new Error(`Leave allowance cannot be applied to ${emp.firstName} ${emp.lastName}: no approved qualifying leave record in this period.`);
        }
        return this.buildCitadelMockItem(newRun, emp, assignment, tpl, {
          days_in_month: ov?.days_in_month ?? daysInMonth,
          days_worked: ov?.days_worked ?? daysInMonth,
          leave_allowance: ovLeave,
          paye_etr: ov?.paye_etr ?? null,
          voluntary_pension_deduction: ov?.voluntary_pension_deduction ?? 0,
          development_levy_deduction: ov?.development_levy_deduction ?? 0,
        });
      });
    } else {
      const summary = calculatePayrollDraftSummary({
        employees,
        assignments: payrollAssignments,
        templates: salaryTemplates,
        loans: employeeLoans,
        deductions: employeeDeductions,
      });
      newRun.items = summary.items.map((item, idx) => ({
        id: `item-${runId}-${idx + 1}`,
        payroll_run_id: runId,
        employee_id: item.employee_id,
        employee: item.employee,
        basic_salary: item.basic_salary,
        allowance_total: item.allowance_total,
        gross_salary: item.gross_salary,
        tax_amount: item.tax_amount,
        provident_fund_amount: item.provident_fund_amount,
        loan_repayment_amount: item.loan_repayment_amount,
        other_deduction: item.other_deduction,
        total_deduction: item.total_deduction,
        deduction_total: item.total_deduction,
        net_salary: item.net_salary,
        net_payable: item.net_salary,
        payment_status: 'unpaid',
        payment_method: 'Direct Bank Transfer',
      }));
    }

    this.recalcMockRunTotals(newRun);
    payrollRuns = [newRun, ...payrollRuns];
    saveStorage('payroll_runs', payrollRuns);
    return this.enrichRunWithCitadelMetadata(newRun);
  }

  async updatePayrollRunItem(
    runId: string,
    itemId: string,
    payload: import('../types/payroll').UpdatePayrollRunItemPayload
  ): Promise<{ item: PayrollItem; run?: PayrollRun }> {
    await sleep();
    const run = payrollRuns.find((r) => String(r.id) === String(runId));
    if (!run) throw new Error(`Payroll run ${runId} not found.`);
    if (run.status !== 'draft') {
      throw new Error('Only draft payroll runs can be modified. Submitted, approved, or finalized payroll records are immutable.');
    }

    const items = run.items || [];
    const idx = items.findIndex((i) => String(i.id) === String(itemId));
    if (idx < 0) throw new Error(`Payroll item ${itemId} not found.`);
    const current = items[idx];

    const daysInMonth = Number(payload.days_in_month ?? current.days_in_month ?? run.days_in_month ?? 30);
    if (!Number.isFinite(daysInMonth) || daysInMonth < 1 || daysInMonth > 31) {
      throw new Error('Number of days in the month must be between 1 and 31.');
    }
    const daysWorked = payload.days_worked !== undefined ? Number(payload.days_worked) : Number(current.days_worked ?? daysInMonth);
    if (!Number.isFinite(daysWorked) || daysWorked < 0 || daysWorked > daysInMonth) {
      throw new Error(`Days worked (${daysWorked}) cannot be negative or exceed ${daysInMonth} days in the period.`);
    }
    const payeEtr = payload.paye_etr !== undefined
      ? (payload.paye_etr === null ? 0 : Number(payload.paye_etr))
      : Number(current.paye_etr ?? 0);
    if (!Number.isFinite(payeEtr) || payeEtr < 0 || payeEtr > 100) {
      throw new Error('Effective Tax Rate (ETR) must be between 0% and 100%.');
    }
    const leaveAllowance = payload.leave_allowance !== undefined ? Number(payload.leave_allowance) : Number(current.leave_allowance ?? 0);
    if (!Number.isFinite(leaveAllowance) || leaveAllowance < 0) {
      throw new Error('Leave allowance cannot be negative.');
    }

    const qualifyingLeave = this.findQualifyingLeave(current.employee_id, run.period_start, run.period_end);
    if (leaveAllowance > 0) {
      if (!qualifyingLeave) {
        throw new Error('Leave allowance cannot be applied: employee has no approved qualifying leave record in this payroll month.');
      }
      const periodYM = run.period_start.slice(0, 7);
      const duplicate = payrollRuns.some(
        (otherRun) =>
          otherRun.status !== 'cancelled' &&
          otherRun.status !== 'rejected' &&
          (otherRun.items || []).some(
            (otherItem) =>
              String(otherItem.id) !== String(current.id) &&
              String(otherItem.employee_id) === String(current.employee_id) &&
              Number(otherItem.leave_allowance ?? 0) > 0 &&
              (String(otherItem.leave_request_id || '') === String(qualifyingLeave.id) ||
                otherRun.period_start.slice(0, 7) === periodYM)
          )
      );
      if (duplicate) {
        throw new Error('Duplicate leave allowance blocked: employee already received leave allowance for this leave/month.');
      }
    }

    const emp = employees.find((e) => String(e.id) === String(current.employee_id));
    const assignment = payrollAssignments.find((a) => String(a.employee_id) === String(current.employee_id) && a.is_active);
    const tpl = assignment ? salaryTemplates.find((t) => String(t.id) === String(assignment.salary_template_id)) : undefined;

    const updated = emp
      ? this.buildCitadelMockItem(
          run,
          emp,
          assignment,
          tpl,
          {
            days_in_month: daysInMonth,
            days_worked: daysWorked,
            leave_allowance: leaveAllowance,
            leave_request_id: leaveAllowance > 0 ? qualifyingLeave?.id ?? null : null,
            paye_etr: payeEtr,
            voluntary_pension_deduction:
              payload.voluntary_pension_deduction !== undefined
                ? Number(payload.voluntary_pension_deduction)
                : Number(current.voluntary_pension_deduction ?? 0),
            development_levy_deduction:
              payload.development_levy_deduction !== undefined
                ? Number(payload.development_levy_deduction)
                : Number(current.development_levy_deduction ?? 0),
            loan_deduction:
              payload.loan_deduction !== undefined
                ? Number(payload.loan_deduction)
                : Number(current.loan_deduction ?? current.loan_repayment_amount ?? 0),
          },
          current.id
        )
      : { ...current };

    items[idx] = updated;
    run.items = items;
    this.recalcMockRunTotals(run);
    saveStorage('payroll_runs', payrollRuns);
    return { item: updated, run: this.enrichRunWithCitadelMetadata(run) };
  }

  async addPayrollRunItem(
    runId: string,
    payload: {
      employee_id: string | number;
      days_in_month?: number;
      days_worked?: number;
      leave_allowance?: number;
      paye_etr?: number | null;
      voluntary_pension_deduction?: number;
      development_levy_deduction?: number;
    }
  ): Promise<{ item: PayrollItem; run?: PayrollRun }> {
    await sleep();
    const run = payrollRuns.find((r) => String(r.id) === String(runId));
    if (!run) throw new Error(`Payroll run ${runId} not found.`);
    if (run.status !== 'draft') {
      throw new Error('Only draft payroll runs can be modified.');
    }
    const items = run.items || [];
    if (items.some((i) => String(i.employee_id) === String(payload.employee_id))) {
      throw new Error('This employee is already included in this payroll run.');
    }
    const emp = employees.find((e) => String(e.id) === String(payload.employee_id));
    if (!emp) throw new Error('Employee not found.');
    const assignment = payrollAssignments.find((a) => String(a.employee_id) === String(emp.id) && a.is_active);
    if (!assignment) {
      throw new Error(`Cannot add ${emp.firstName} ${emp.lastName}: no active salary structure assignment found.`);
    }
    const tpl = salaryTemplates.find((t) => String(t.id) === String(assignment.salary_template_id));
    const item = this.buildCitadelMockItem(run, emp, assignment, tpl, {
      days_in_month: payload.days_in_month ?? run.days_in_month ?? 30,
      days_worked: payload.days_worked ?? run.days_in_month ?? 30,
      leave_allowance: payload.leave_allowance ?? 0,
      paye_etr: payload.paye_etr ?? null,
      voluntary_pension_deduction: payload.voluntary_pension_deduction ?? 0,
      development_levy_deduction: payload.development_levy_deduction ?? 0,
    });
    run.items = [...items, item];
    this.recalcMockRunTotals(run);
    saveStorage('payroll_runs', payrollRuns);
    return { item, run: this.enrichRunWithCitadelMetadata(run) };
  }

  async removePayrollRunItem(runId: string, itemId: string): Promise<{ run?: PayrollRun }> {
    await sleep();
    const run = payrollRuns.find((r) => String(r.id) === String(runId));
    if (!run) throw new Error(`Payroll run ${runId} not found.`);
    if (run.status !== 'draft') {
      throw new Error('Only draft payroll runs can be modified.');
    }
    run.items = (run.items || []).filter((i) => String(i.id) !== String(itemId));
    this.recalcMockRunTotals(run);
    saveStorage('payroll_runs', payrollRuns);
    return { run: this.enrichRunWithCitadelMetadata(run) };
  }

  async submitPayrollRun(id: string): Promise<PayrollRun> {
    await sleep();
    const run = payrollRuns.find((r) => String(r.id) === String(id));
    if (!run) throw new Error(`Payroll run ${id} not found.`);
    if (run.status !== 'draft') throw new Error('Only draft payroll runs can be submitted for approval.');
    if (!run.items || run.items.length === 0) throw new Error('Cannot submit an empty payroll run.');
    run.status = 'pending_approval';
    run.submitted_at = new Date().toISOString();
    saveStorage('payroll_runs', payrollRuns);
    return this.enrichRunWithCitadelMetadata(run);
  }

  async approvePayrollRun(id: string): Promise<PayrollRun> {
    await sleep();
    const run = payrollRuns.find((r) => String(r.id) === String(id));
    if (!run) throw new Error(`Payroll run ${id} not found.`);
    if (run.status !== 'pending_approval') throw new Error('Only pending payroll runs can be approved.');
    run.status = 'approved';
    run.approved_at = new Date().toISOString();
    saveStorage('payroll_runs', payrollRuns);
    return this.enrichRunWithCitadelMetadata(run);
  }

  async rejectPayrollRun(id: string, reason: string): Promise<PayrollRun> {
    await sleep();
    const run = payrollRuns.find((r) => String(r.id) === String(id));
    if (!run) throw new Error(`Payroll run ${id} not found.`);
    if (run.status !== 'pending_approval' && run.status !== 'approved') {
      throw new Error('Only pending or approved payroll runs can be returned to draft.');
    }
    run.status = 'draft';
    run.rejection_reason = reason;
    run.rejected_at = new Date().toISOString();
    saveStorage('payroll_runs', payrollRuns);
    return this.enrichRunWithCitadelMetadata(run);
  }

  async finalizePayrollRun(id: string): Promise<PayrollRun> {
    await sleep();
    const match = payrollRuns.find((r) => r.id === id);
    if (!match) {
      throw new Error(`Payroll run ${id} not found.`);
    }
    if (match.status !== 'draft' && match.status !== 'approved') {
      throw new Error(`Payroll run ${match.run_number || id} is already ${match.status}.`);
    }

    match.status = match.status === 'approved' ? 'processed' : 'approved';

    // Deduct monthly loan repayments and update remaining balances on active loans
    for (const loan of employeeLoans) {
      if (loan.status !== 'active') continue;
      const repay = calculateLoanRepayment({
        remainingBalance: Number(loan.remaining_balance ?? loan.principal_amount ?? 0),
        monthlyInstallment: Number(loan.monthly_installment ?? loan.installment_amount ?? 0),
        paidInstallments: Number(loan.paid_installments ?? 0),
        totalInstallments: Number(loan.total_installments ?? loan.installment_count ?? 1),
      });
      loan.remaining_balance = repay.remainingBalance;
      loan.paid_installments = repay.paidInstallments;
      if (repay.isFullyRepaid) {
        loan.status = 'completed';
      }
    }

    // Accrue employer + employee pension into provident fund balances
    const rates = loadStatutoryRates();
    for (const item of match.items || []) {
      const pf = providentFunds.find((p) => String(p.employee_id) === String(item.employee_id));
      if (pf) {
        const stat = calculateNigerianStatutoryDeductions(
          {
            basicSalary: Number(item.basic_salary || 0),
            allowances: Number(item.allowance_total || 0),
          },
          rates
        );
        pf.total_employee_contribution =
          Number(pf.total_employee_contribution || 0) + stat.pensionEmployee;
        pf.total_employer_contribution =
          Number(pf.total_employer_contribution || 0) + stat.pensionEmployer;
        pf.current_balance =
          Number(pf.current_balance || 0) + stat.pensionEmployee + stat.pensionEmployer;
      }
    }

    saveStorage('payroll_runs', payrollRuns);
    saveStorage('employee_loans', employeeLoans);
    saveStorage('provident_funds', providentFunds);
    return match;
  }

  async updatePayrollRun(
    id: string,
    data: {
      title?: string;
      period_label?: string;
      period_start?: string;
      period_end?: string;
      pay_date?: string;
      notes?: string;
    }
  ): Promise<PayrollRun> {
    await sleep();
    const match = payrollRuns.find((r) => r.id === id);
    if (!match) {
      throw new Error(`Payroll run ${id} not found.`);
    }
    if (match.status !== 'draft') {
      throw new Error('Only draft payroll runs can be edited. Finalized runs are immutable.');
    }
    if (data.period_start && data.period_end && data.period_end < data.period_start) {
      throw new Error('Period end date must be on or after the period start date.');
    }
    if (data.title !== undefined) match.title = data.title;
    if (data.period_label !== undefined) match.period_label = data.period_label;
    if (data.period_start !== undefined) match.period_start = data.period_start;
    if (data.period_end !== undefined) match.period_end = data.period_end;
    if (data.pay_date !== undefined) match.pay_date = data.pay_date;
    if (data.notes !== undefined) match.notes = data.notes;
    saveStorage('payroll_runs', payrollRuns);
    return { ...match };
  }

  async deletePayrollRun(id: string): Promise<void> {
    await sleep();
    const match = payrollRuns.find((r) => r.id === id);
    if (!match) {
      throw new Error(`Payroll run ${id} not found.`);
    }
    if (match.status !== 'draft') {
      throw new Error('Only draft payroll runs can be deleted. Finalized runs are immutable.');
    }
    payrollRuns = payrollRuns.filter((r) => r.id !== id);
    saveStorage('payroll_runs', payrollRuns);
  }

  async getPayslips(filter?: { employee_id?: string; payroll_run_id?: string }): Promise<PayrollItem[]> {
    await sleep();
    let allItems = payrollRuns.flatMap((rawRun) => {
      const r = this.enrichRunWithCitadelMetadata(rawRun);
      return (r.items || []).map((item) => ({
        ...item,
        payroll_run: item.payroll_run ?? {
          id: r.id,
          run_number: r.run_number,
          title: r.title,
          period_label: r.period_label || r.title,
          period_start: r.period_start,
          period_end: r.period_end,
          pay_date: r.pay_date,
          status: r.status,
        },
      }));
    });
    if (filter?.employee_id) {
      allItems = allItems.filter((i) => String(i.employee_id) === String(filter.employee_id));
    }
    if (filter?.payroll_run_id) {
      allItems = allItems.filter((i) => String(i.payroll_run_id) === String(filter.payroll_run_id));
    }
    return allItems;
  }

  async getPayslip(id: string): Promise<PayrollItem> {
    await sleep();
    const allItems = await this.getPayslips();
    const match = allItems.find((i) => i.id === id);
    if (match) return match;
    throw new Error(`Payslip ${id} not found.`);
  }

  async markPayslipPaid(id: string, paymentMethod?: string): Promise<PayrollItem> {
    await sleep();
    for (const r of payrollRuns) {
      if (r.items) {
        const item = r.items.find((i) => i.id === id);
        if (item) {
          item.payment_status = 'paid';
          item.payment_method = paymentMethod || 'Direct Bank Transfer';
          saveStorage('payroll_runs', payrollRuns);
          return item;
        }
      }
    }
    throw new Error(`Payslip ${id} not found.`);
  }

  async getLoans(filter?: { employee_id?: string; status?: string }): Promise<EmployeeLoan[]> {
    await sleep();
    let result = [...employeeLoans];
    if (filter?.employee_id) result = result.filter((l) => l.employee_id === filter.employee_id);
    if (filter?.status) result = result.filter((l) => l.status === filter.status);
    return result;
  }

  async createLoan(loan: {
    employee_id: string;
    loan_type: string;
    principal_amount: number;
    interest_rate?: number;
    monthly_installment: number;
    total_installments: number;
    disbursed_at?: string;
    notes?: string;
  }): Promise<EmployeeLoan> {
    await sleep();
    const matchedEmployee = employees.find((e) => e.id === loan.employee_id);
    const totalPayable = loan.principal_amount * (1 + (loan.interest_rate || 0) / 100);

    const newLoan: EmployeeLoan = {
      id: `loan-${Date.now()}`,
      employee_id: loan.employee_id,
      employee: matchedEmployee
        ? {
            id: matchedEmployee.id,
            name: `${matchedEmployee.firstName} ${matchedEmployee.lastName}`,
            staff_id: matchedEmployee.staffId,
            department_name: matchedEmployee.departmentName,
          }
        : undefined,
      loan_number: `LN-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`,
      loan_type: loan.loan_type,
      principal_amount: loan.principal_amount,
      interest_rate: loan.interest_rate || 0,
      total_payable: totalPayable,
      monthly_installment: loan.monthly_installment,
      total_installments: loan.total_installments,
      paid_installments: 0,
      remaining_balance: totalPayable,
      status: 'pending',
      disbursed_at: loan.disbursed_at,
      notes: loan.notes,
      created_at: new Date().toISOString(),
    };
    employeeLoans = [newLoan, ...employeeLoans];
    saveStorage('employee_loans', employeeLoans);
    return newLoan;
  }

  async approveLoan(id: string, step: 'supervisor' | 'final' = 'final'): Promise<EmployeeLoan> {
    await sleep();
    const loan = employeeLoans.find((l) => l.id === id);
    if (loan) {
      loan.status = step === 'supervisor' && (loan.status === 'pending' || (loan.status as string) === 'pending_supervisor')
        ? ('pending_final' as any)
        : 'active';
      saveStorage('employee_loans', employeeLoans);
      return loan;
    }
    throw new Error(`Loan ${id} not found.`);
  }

  async getDeductions(filter?: { employee_id?: string }): Promise<EmployeeDeduction[]> {
    await sleep();
    let result = [...employeeDeductions];
    if (filter?.employee_id) result = result.filter((d) => d.employee_id === filter.employee_id);
    return result;
  }

  async createDeduction(deduction: {
    employee_id: string;
    title: string;
    deduction_type: string;
    amount: number;
    is_percentage?: boolean;
    start_date: string;
    end_date?: string | null;
    is_recurring?: boolean;
    calculation_type?: 'fixed' | 'percent';
    frequency?: 'monthly' | 'weekly' | 'one_time';
  }): Promise<EmployeeDeduction> {
    await sleep();
    const newDed: EmployeeDeduction = {
      id: `ded-${Date.now()}`,
      employee_id: deduction.employee_id,
      title: deduction.title,
      deduction_type: deduction.deduction_type,
      calculation_type: deduction.calculation_type ?? 'fixed',
      amount: deduction.amount,
      is_percentage: !!deduction.is_percentage,
      start_date: deduction.start_date,
      end_date: deduction.end_date,
      frequency: deduction.frequency ?? 'monthly',
      is_recurring: deduction.is_recurring ?? true,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    employeeDeductions = [newDed, ...employeeDeductions];
    saveStorage('employee_deductions', employeeDeductions);
    return newDed;
  }

  async getProvidentFunds(): Promise<EmployeeProvidentFund[]> {
    await sleep();
    return [...providentFunds];
  }

  async createProvidentFund(data: {
    employee_id: string;
    employee_rate?: number;
    employer_rate?: number;
    status?: 'active' | 'inactive';
  }): Promise<EmployeeProvidentFund> {
    await sleep();
    const newPf: EmployeeProvidentFund = {
      id: `pf-${Date.now()}`,
      employee_id: data.employee_id,
      employee_rate: data.employee_rate ?? 8.0,
      employer_rate: data.employer_rate ?? 10.0,
      total_employee_contribution: 0,
      total_employer_contribution: 0,
      current_balance: 0,
      status: data.status || 'active',
      created_at: new Date().toISOString(),
    };
    providentFunds = [newPf, ...providentFunds];
    saveStorage('provident_funds', providentFunds);
    return newPf;
  }

  private mockBonuses: any[] = [];

  async getBonuses(filter?: { employee_id?: string }): Promise<any[]> {
    await sleep();
    if (filter?.employee_id) {
      return this.mockBonuses.filter((b) => String(b.employee_id) === String(filter.employee_id));
    }
    return [...this.mockBonuses];
  }

  async createBonus(data: {
    employee_id: string;
    bonus_name: string;
    amount: number;
    bonus_date: string;
    remarks?: string;
  }): Promise<any> {
    await sleep();
    const matchedEmp = employees.find((e) => String(e.id) === String(data.employee_id));
    const entry = {
      id: `bonus-${Date.now()}`,
      employee_id: data.employee_id,
      title: data.bonus_name,
      bonus_name: data.bonus_name,
      amount: data.amount,
      bonus_date: data.bonus_date,
      remarks: data.remarks || '',
      employee: matchedEmp
        ? { id: matchedEmp.id, staff_id: matchedEmp.staffId, full_name: matchedEmp.fullName }
        : undefined,
      created_at: new Date().toISOString(),
    };
    this.mockBonuses = [entry, ...this.mockBonuses];
    return entry;
  }

  async deleteBonus(id: string): Promise<void> {
    await sleep();
    this.mockBonuses = this.mockBonuses.filter((b) => String(b.id) !== String(id));
  }

  async getMonthlySummary(): Promise<PayrollMonthlySummaryRow[]> {
    await sleep();
    const rates = loadStatutoryRates();
    return employees
      .filter((e) => ['Active', 'Confirmed', 'Probation', 'On Leave'].includes(e.status))
      .map((e, idx) => {
        const assignment = payrollAssignments.find((a) => String(a.employee_id) === String(e.id));
        const tpl = assignment
          ? salaryTemplates.find((t) => String(t.id) === String(assignment.salary_template_id))
          : undefined;
        const basic = Number(assignment?.basic_salary ?? tpl?.basic_salary ?? 300000);
        const allowances = Number(
          (assignment as any)?.allowance_total ??
            (tpl?.allowances || []).reduce((sum, a) => sum + Number(a.amount || 0), 0) ??
            140000
        );
        const overtimeHours = idx % 3 === 0 ? 4 : 0;
        const overtimeAmount = overtimeHours * 3500;
        const leaveDays = e.status === 'On Leave' ? 2 : 0;
        const grossCalc = calculateEstimatedGross({
          basicSalary: basic,
          allowances,
          approvedOvertimeAmount: overtimeAmount,
          unpaidLeaveDays: 0,
          workingDaysPerMonth: rates.standardWorkingDaysPerMonth,
        });
        return {
          employeeId: e.id,
          staffId: e.staffId,
          employeeName: e.fullName,
          departmentName: e.departmentName,
          entityName: e.entityName,
          shiftName: e.shiftName ?? 'Standard Office Shift',
          basicSalary: grossCalc.basicSalary,
          allowanceTotal: grossCalc.allowances,
          overtimeHours,
          overtimeAmount: grossCalc.approvedOvertimeAmount,
          attendanceDays: Math.max(0, rates.standardWorkingDaysPerMonth - leaveDays),
          workDurationHours: Math.max(0, (rates.standardWorkingDaysPerMonth - leaveDays) * 8),
          leaveDays,
          estimatedGross: grossCalc.estimatedGross,
        };
      });
  }
}

export class MockClassificationRepository implements IClassificationRepository {
  private jobTitles: JobTitle[] = [
    { id: 1, title: 'Lead Software Architect', minExperienceYears: 8, isActive: true },
    { id: 2, title: 'Senior Systems Engineer', minExperienceYears: 5, isActive: true },
    { id: 3, title: 'HR Business Partner', minExperienceYears: 4, isActive: true },
    { id: 4, title: 'Chief Financial Officer', minExperienceYears: 12, isActive: true },
  ];

  private payGrades: PayGrade[] = [
    { id: 1, code: 'G1', name: 'Grade 1 - Executive / Director', currency: 'NGN', minSalary: 1200000, maxSalary: 2000000, isActive: true },
    { id: 2, code: 'G2', name: 'Grade 2 - Senior Manager / Department Head', currency: 'NGN', minSalary: 750000, maxSalary: 1100000, isActive: true },
    { id: 3, code: 'G3', name: 'Grade 3 - Specialist / Lead Officer', currency: 'NGN', minSalary: 450000, maxSalary: 700000, isActive: true },
    { id: 4, code: 'G4', name: 'Grade 4 - Associate / Operations Staff', currency: 'NGN', minSalary: 250000, maxSalary: 400000, isActive: true },
    { id: 5, code: 'G5', name: 'Grade 5 - Entry Level / Ministry Intern', currency: 'NGN', minSalary: 120000, maxSalary: 220000, isActive: true },
  ];

  async getJobTitles(activeOnly: boolean = true): Promise<JobTitle[]> {
    await sleep();
    return activeOnly ? this.jobTitles.filter((j) => j.isActive) : [...this.jobTitles];
  }

  async createJobTitle(title: Partial<JobTitle>): Promise<JobTitle> {
    await sleep();
    const newTitle: JobTitle = {
      id: Date.now(),
      title: title.title || 'Untitled',
      description: title.description,
      minExperienceYears: title.minExperienceYears ?? 0,
      isActive: title.isActive ?? true,
    };
    this.jobTitles.push(newTitle);
    return newTitle;
  }

  async getPayGrades(activeOnly: boolean = true): Promise<PayGrade[]> {
    await sleep();
    return activeOnly ? this.payGrades.filter((p) => p.isActive) : [...this.payGrades];
  }

  async createPayGrade(grade: Partial<PayGrade>): Promise<PayGrade> {
    await sleep();
    const newGrade: PayGrade = {
      id: Date.now(),
      name: grade.name || 'Untitled Grade',
      currency: grade.currency || 'NGN',
      minSalary: grade.minSalary ?? 0,
      maxSalary: grade.maxSalary ?? 0,
      isActive: grade.isActive ?? true,
    };
    this.payGrades.push(newGrade);
    return newGrade;
  }
}

export class MockTimesheetRepository implements ITimesheetRepository {
  private timesheets: Timesheet[] = [
    {
      id: 1,
      employeeId: 1,
      employeeName: 'Engr. Femi Olatunji',
      employeeStaffId: 'STF-001',
      periodStart: '2026-11-02',
      periodEnd: '2026-11-08',
      status: 'SUBMITTED',
      totalHours: 40,
      items: [
        { activityName: 'Platform Security Architecture', date: '2026-11-02', durationHours: 8 },
        { activityName: 'Core HRM Module Integration', date: '2026-11-03', durationHours: 8 },
        { activityName: 'Code Reviews & Sprint Planning', date: '2026-11-04', durationHours: 8 },
        { activityName: 'Biometric Integration Sync', date: '2026-11-05', durationHours: 8 },
        { activityName: 'System Testing & Optimization', date: '2026-11-06', durationHours: 8 },
      ],
    },
  ];

  async getTimesheets(filter?: { employeeId?: number; status?: string }): Promise<Timesheet[]> {
    await sleep();
    let res = [...this.timesheets];
    if (filter?.employeeId) res = res.filter((t) => t.employeeId === filter.employeeId);
    if (filter?.status) res = res.filter((t) => t.status === filter.status);
    return res;
  }

  async getTimesheetsPage(filter?: {
    employeeId?: number;
    status?: string;
    limit?: number;
    cursor?: number | null;
  }): Promise<CursorPage<Timesheet>> {
    await sleep();
    const limit = Math.max(1, filter?.limit ?? 25);
    const startIndex = Math.max(0, filter?.cursor ?? 0);
    let res = [...this.timesheets];
    if (filter?.employeeId) res = res.filter((t) => t.employeeId === filter.employeeId);
    if (filter?.status) res = res.filter((t) => t.status === filter.status);
    const slice = res.slice(startIndex, startIndex + limit);
    const hasMore = startIndex + limit < res.length;
    return {
      data: slice,
      hasMore,
      nextCursor: hasMore ? startIndex + limit : null,
      limit,
    };
  }

  async getTimesheet(id: number): Promise<Timesheet> {
    await sleep();
    const ts = this.timesheets.find((t) => t.id === id);
    if (!ts) throw new Error('Timesheet not found');
    return ts;
  }

  async saveDraftTimesheet(data: {
    employeeId: number;
    periodStart: string;
    periodEnd: string;
    items: TimesheetItem[];
  }): Promise<Timesheet> {
    await sleep();
    const totalHours = data.items.reduce((sum, item) => sum + (item.durationHours || 0), 0);
    const newTs: Timesheet = {
      id: Date.now(),
      employeeId: data.employeeId,
      periodStart: data.periodStart,
      periodEnd: data.periodEnd,
      status: 'DRAFT',
      totalHours,
      items: data.items,
    };
    this.timesheets.push(newTs);
    return newTs;
  }

  async submitTimesheet(id: number): Promise<Timesheet> {
    await sleep();
    const ts = await this.getTimesheet(id);
    ts.status = 'SUBMITTED';
    ts.submittedAt = new Date().toISOString();
    return ts;
  }

  async approveTimesheet(id: number, comments?: string): Promise<Timesheet> {
    await sleep();
    const ts = await this.getTimesheet(id);
    ts.status = 'APPROVED';
    ts.approvedAt = new Date().toISOString();
    ts.comments = comments;
    return ts;
  }

  async rejectTimesheet(id: number, comments: string): Promise<Timesheet> {
    await sleep();
    const ts = await this.getTimesheet(id);
    ts.status = 'REJECTED';
    ts.comments = comments;
    return ts;
  }

  async resetTimesheet(id: number): Promise<Timesheet> {
    await sleep();
    const ts = await this.getTimesheet(id);
    ts.status = 'DRAFT';
    return ts;
  }
}

const DEFAULT_PERFORMANCE_KPIS: Kpi[] = [
  { id: 1, indicator: 'Quarterly Sprint Delivery & Reliability', jobTitleId: 1, jobTitleName: 'Head of Technology', minRating: 1, maxRating: 5, weight: 40, isActive: true, version: 1 },
  { id: 2, indicator: 'Architecture Integrity & Code Review Coverage', jobTitleId: 1, jobTitleName: 'Head of Technology', minRating: 1, maxRating: 5, weight: 30, isActive: true, version: 1 },
  { id: 3, indicator: 'Mentorship & Engineering Governance', jobTitleId: undefined, jobTitleName: 'All Roles / General', minRating: 1, maxRating: 5, weight: 30, isActive: true, version: 1 },
];

const DEFAULT_PERFORMANCE_REVIEWS: PerformanceReview[] = [
  {
    id: 1,
    employeeId: 'emp-2' as any,
    employeeName: 'Femi Olatunji',
    employeeStaffId: 'CGCC/015',
    reviewerId: 'emp-1' as any,
    reviewerName: 'Dr. Bukola Adeleke',
    reviewPeriodStart: '2026-01-01',
    reviewPeriodEnd: '2026-06-30',
    dueDate: '2026-07-15',
    status: 'EVALUATED',
    finalRating: 4.91,
    reviewerComments: 'Exceeded strategic milestone commitments consistently.',
    version: 1,
    ratings: [
      { kpiId: 1, kpiTitle: 'Quarterly Sprint Delivery & Reliability', rating: 5, weight: 40, comment: 'Flawless execution' },
      { kpiId: 2, kpiTitle: 'Architecture Integrity & Code Review Coverage', rating: 4.8, weight: 30, comment: 'High quality standards' },
      { kpiId: 3, kpiTitle: 'Mentorship & Engineering Governance', rating: 4.9, weight: 30, comment: 'Strong team mentoring' },
    ],
  },
];

export class MockPerformanceRepository implements IPerformanceRepository {
  private kpis: Kpi[] = loadStorage('performance_kpis', [...DEFAULT_PERFORMANCE_KPIS]);
  private reviews: PerformanceReview[] = loadStorage('performance_reviews', [...DEFAULT_PERFORMANCE_REVIEWS]);

  private refreshKpis(): Kpi[] {
    this.kpis = loadStorage('performance_kpis', this.kpis);
    return this.kpis;
  }

  private refreshReviews(): PerformanceReview[] {
    this.reviews = loadStorage('performance_reviews', this.reviews);
    return this.reviews;
  }

  async getKpis(filter?: number | { jobTitleId?: number; activeOnly?: boolean }): Promise<Kpi[]> {
    await sleep();
    let list = [...this.refreshKpis()];
    const jobTitleId = typeof filter === 'number' ? filter : filter?.jobTitleId;
    const activeOnly = typeof filter === 'object' ? filter?.activeOnly : undefined;
    if (jobTitleId) {
      list = list.filter((k) => !k.jobTitleId || Number(k.jobTitleId) === Number(jobTitleId));
    }
    if (activeOnly) {
      list = list.filter((k) => k.isActive !== false);
    }
    return list;
  }

  async createKpi(kpi: Partial<Kpi>): Promise<Kpi> {
    await sleep();
    this.refreshKpis();
    const newKpi: Kpi = {
      id: Date.now(),
      indicator: kpi.indicator || 'Untitled KPI',
      jobTitleId: kpi.jobTitleId ?? undefined,
      jobTitleName: kpi.jobTitleName || (kpi.jobTitleId ? undefined : 'All Roles / General'),
      minRating: kpi.minRating ?? 1,
      maxRating: kpi.maxRating ?? 5,
      weight: kpi.weight ?? 100,
      isActive: kpi.isActive ?? true,
      version: 1,
    };
    this.kpis.push(newKpi);
    saveStorage('performance_kpis', this.kpis);
    return newKpi;
  }

  async updateKpi(id: number, kpi: Partial<Kpi>): Promise<Kpi> {
    await sleep();
    this.refreshKpis();
    const existing = this.kpis.find((k) => k.id === id);
    if (!existing) throw new Error('KPI not found');
    if (kpi.version !== undefined && (existing.version ?? 1) !== kpi.version) {
      throw new Error('Conflict (409): This KPI was modified by another user. Please refresh.');
    }
    Object.assign(existing, kpi, { version: (existing.version ?? 1) + 1 });
    saveStorage('performance_kpis', this.kpis);
    return { ...existing };
  }

  async deleteKpi(id: number): Promise<void> {
    await sleep();
    this.refreshKpis();
    this.kpis = this.kpis.filter((k) => k.id !== id);
    saveStorage('performance_kpis', this.kpis);
  }

  async getReviews(filter?: { employeeId?: number | string; status?: string }): Promise<PerformanceReview[]> {
    await sleep();
    let list = [...this.refreshReviews()];
    if (filter?.employeeId !== undefined && filter.employeeId !== null && filter.employeeId !== '') {
      list = list.filter((r) => String(r.employeeId) === String(filter.employeeId));
    }
    if (filter?.status) {
      list = list.filter((r) => r.status === filter.status);
    }
    return list;
  }

  async getReview(id: number): Promise<PerformanceReview> {
    await sleep();
    const rev = this.refreshReviews().find((r) => r.id === id);
    if (!rev) throw new Error('Review not found');
    return { ...rev };
  }

  async createReview(data: Partial<PerformanceReview> & { kpis?: Array<{ kpiId: number; title?: string; weight?: number }> }): Promise<PerformanceReview> {
    await sleep();
    this.refreshKpis();
    this.refreshReviews();
    const rawRatings: ReviewRating[] =
      data.ratings && data.ratings.length > 0
        ? data.ratings
        : (data.kpis || []).map((k) => {
            const linked = this.kpis.find((item) => item.id === k.kpiId);
            return {
              kpiId: k.kpiId,
              kpiTitle: k.title || linked?.indicator || `KPI #${k.kpiId}`,
              weight: k.weight ?? linked?.weight ?? 0,
              rating: 0,
            };
          });
    if (rawRatings.length > 0) {
      const sum = rawRatings.reduce((acc, r) => acc + Number(r.weight ?? 0), 0);
      if (Math.abs(sum - 100) > 0.01) {
        throw new Error(`Assigned KPI weights must total exactly 100% (currently ${sum.toFixed(2)}%).`);
      }
    }
    const allEmps = loadStorage('employees', employees);
    const emp = allEmps.find((e) => String(e.id) === String(data.employeeId));
    const rev = allEmps.find((e) => String(e.id) === String(data.reviewerId));
    const newRev: PerformanceReview = {
      id: Date.now(),
      employeeId: (data.employeeId ?? emp?.id ?? 'emp-1') as any,
      employeeName: data.employeeName || (emp ? `${emp.firstName} ${emp.lastName}` : undefined),
      employeeStaffId: data.employeeStaffId || emp?.staffId,
      reviewerId: (data.reviewerId ?? rev?.id ?? 'emp-0') as any,
      reviewerName: data.reviewerName || (rev ? `${rev.firstName} ${rev.lastName}` : undefined),
      reviewPeriodStart: data.reviewPeriodStart || '2026-01-01',
      reviewPeriodEnd: data.reviewPeriodEnd || '2026-06-30',
      dueDate: data.dueDate || '2026-07-15',
      status: 'IN_PROGRESS',
      ratings: rawRatings,
      version: 1,
    };
    this.reviews.unshift(newRev);
    saveStorage('performance_reviews', this.reviews);
    return newRev;
  }

  async evaluateReview(
    id: number,
    data: { ratings: ReviewRating[]; reviewerComments?: string; employeeComments?: string; version?: number }
  ): Promise<PerformanceReview> {
    await sleep();
    this.refreshKpis();
    this.refreshReviews();
    const rev = this.reviews.find((r) => r.id === id);
    if (!rev) throw new Error('Review not found');
    if (data.version !== undefined && (rev.version ?? 1) !== data.version) {
      throw new Error('Conflict (409): This appraisal was modified by another user. Please refresh.');
    }
    if (rev.status === 'APPROVED') {
      throw new Error('Finalized appraisals are locked and cannot be re-scored.');
    }

    const assignedKpiIds = (rev.ratings || [])
      .map((r) => r.kpiId)
      .filter((kid): kid is number => typeof kid === 'number' && kid > 0);
    if (assignedKpiIds.length > 0) {
      const submittedIds = new Set(
        data.ratings.map((r) => r.kpiId).filter((kid): kid is number => typeof kid === 'number' && kid > 0)
      );
      const missing = assignedKpiIds.filter((kid) => !submittedIds.has(kid));
      if (missing.length > 0) {
        throw new Error(`Incomplete appraisal submission: all ${assignedKpiIds.length} assigned KPIs must be scored.`);
      }
    }

    let totalWeight = 0;
    let totalWeighted = 0;
    const normalizedRatings: ReviewRating[] = data.ratings.map((r) => {
      const linkedKpi = r.kpiId ? this.kpis.find((k) => k.id === r.kpiId) : undefined;
      const existingRating = (rev.ratings || []).find(
        (er) =>
          (r.kpiId !== undefined && er.kpiId === r.kpiId) ||
          (r.kpiTitle !== undefined && er.kpiTitle === r.kpiTitle)
      );
      const minR = Number(linkedKpi?.minRating ?? 1);
      const maxR = Number(linkedKpi?.maxRating ?? 5);
      if (r.rating < minR || r.rating > maxR) {
        throw new Error(`Score for "${linkedKpi?.indicator || existingRating?.kpiTitle || r.kpiTitle}" must be between ${minR} and ${maxR}.`);
      }
      const w = Number(r.weight ?? existingRating?.weight ?? linkedKpi?.weight ?? 0);
      if (w <= 0) {
        throw new Error(`KPI "${linkedKpi?.indicator || existingRating?.kpiTitle || r.kpiTitle}" must have a weight greater than 0%.`);
      }
      totalWeight += w;
      totalWeighted += r.rating * w;
      return {
        ...r,
        kpiTitle: linkedKpi?.indicator || existingRating?.kpiTitle || r.kpiTitle,
        weight: w,
      };
    });

    if (Math.abs(totalWeight - 100) > 0.01) {
      throw new Error(`Total KPI weights across scored items must equal 100% (currently ${totalWeight.toFixed(2)}%).`);
    }

    rev.ratings = normalizedRatings;
    rev.reviewerComments = data.reviewerComments;
    rev.employeeComments = data.employeeComments;
    rev.finalRating = Number((totalWeighted / 100).toFixed(2));
    rev.status = 'EVALUATED';
    rev.version = (rev.version ?? 1) + 1;
    saveStorage('performance_reviews', this.reviews);
    return rev;
  }

  async submitSelfReflection(
    id: number,
    data: { employeeComments: string; submit?: boolean; version?: number }
  ): Promise<PerformanceReview> {
    await sleep();
    this.refreshReviews();
    const rev = this.reviews.find((r) => r.id === id);
    if (!rev) throw new Error('Review not found');
    rev.employeeComments = data.employeeComments;
    if (data.submit !== false && (rev.status === 'DRAFT' || rev.status === 'IN_PROGRESS')) {
      rev.status = 'SUBMITTED';
    }
    rev.version = (rev.version ?? 1) + 1;
    saveStorage('performance_reviews', this.reviews);
    return rev;
  }

  async approveReview(id: number, version?: number): Promise<PerformanceReview> {
    await sleep();
    this.refreshReviews();
    const rev = this.reviews.find((r) => r.id === id);
    if (!rev) throw new Error('Review not found');
    if (version !== undefined && (rev.version ?? 1) !== version) {
      throw new Error('Conflict (409): This appraisal was modified by another user. Please refresh.');
    }
    if (rev.status !== 'EVALUATED') {
      throw new Error('Only evaluated reviews can be finalized and approved.');
    }
    rev.status = 'APPROVED';
    rev.completedAt = new Date().toISOString();
    rev.version = (rev.version ?? 1) + 1;
    saveStorage('performance_reviews', this.reviews);
    return { ...rev };
  }
}

export class MockRecruitmentPipelineRepository implements IRecruitmentPipelineRepository {
  private vacancies: JobVacancy[] = loadStorage('recruitment_vacancies', [
    { id: 1, title: 'Lead Full-Stack Systems Architect', positionsCount: 2, status: 'Active', candidateCount: 8, createdAt: '2026-11-01' },
    { id: 2, title: 'Senior Talent Acquisition Manager', positionsCount: 1, status: 'Active', candidateCount: 4, createdAt: '2026-11-03' },
    { id: 3, title: 'Payroll & Treasury Specialist', positionsCount: 1, status: 'Active', candidateCount: 5, createdAt: '2026-11-05' },
  ]);

  private candidates: Candidate[] = loadStorage('recruitment_candidates', [
    {
      id: 1,
      vacancyId: 1,
      vacancyTitle: 'Lead Full-Stack Systems Architect',
      departmentName: 'ICT',
      firstName: 'Babatunde',
      lastName: 'Adegoke',
      fullName: 'Babatunde Adegoke',
      email: 'babatunde.adegoke@example.com',
      phone: '+234 803 111 2233',
      status: 'Shortlisted',
      appliedDate: '2026-11-05',
      notes: 'Strong enterprise systems architecture and API design experience.',
      interviews: [],
    },
    {
      id: 2,
      vacancyId: 1,
      vacancyTitle: 'Lead Full-Stack Systems Architect',
      departmentName: 'ICT',
      firstName: 'Amina',
      lastName: 'Bello',
      fullName: 'Amina Bello',
      email: 'amina.bello@example.com',
      phone: '+234 802 334 5566',
      status: 'Interview Scheduled',
      appliedDate: '2026-11-06',
      notes: 'High technical aptitude in backend scalability and microservices.',
      interviews: [
        {
          id: 101,
          title: 'Stage 1: Physical Technical Interview',
          interviewerName: 'Pastor Segun Bakare (ICT)',
          scheduledDate: '2026-11-28',
          scheduledTime: '10:00 AM',
          result: 'Pending',
          notes: 'Citadel Boardroom - Architecture whiteboard and system security.',
        },
      ],
    },
    {
      id: 3,
      vacancyId: 2,
      vacancyTitle: 'Senior Talent Acquisition Manager',
      departmentName: 'People, Culture & Change',
      firstName: 'Chidinma',
      lastName: 'Okafor',
      fullName: 'Chidinma Okafor',
      email: 'chidinma.okafor@example.com',
      phone: '+234 805 778 9900',
      status: 'Interview Passed',
      appliedDate: '2026-10-25',
      notes: 'Ex-Big4 HR recruiter. Passed both physical technical and virtual competency interviews.',
      interviews: [
        {
          id: 102,
          title: 'Stage 1: Technical Panel Assessment',
          interviewerName: 'Sussan Afuwape (PCCM)',
          scheduledDate: '2026-11-10',
          result: 'Passed',
          notes: 'Demonstrated exceptional knowledge of CGCC hiring workflows and talent acquisition metrics.',
        },
        {
          id: 103,
          title: 'Stage 2: Virtual Competency Assessment',
          interviewerName: 'Pastor Biola Adeyoola',
          scheduledDate: '2026-11-14',
          result: 'Passed',
          notes: 'Clear cultural alignment with CGCC faith and institutional values.',
        },
      ],
    },
    {
      id: 4,
      vacancyId: 3,
      vacancyTitle: 'Payroll & Treasury Specialist',
      departmentName: 'Finance',
      firstName: 'Olumide',
      lastName: 'Johnson',
      fullName: 'Olumide Johnson',
      email: 'olumide.johnson@example.com',
      phone: '+234 809 123 4567',
      status: 'Job Offered',
      appliedDate: '2026-10-20',
      notes: 'Formal offer extended following unanimous GEC approval.',
      interviews: [
        {
          id: 104,
          title: 'Stage 1: Physical Technical Interview',
          interviewerName: 'Stephen Anuforo (Finance & Accounts)',
          scheduledDate: '2026-11-04',
          result: 'Passed',
          notes: 'Verified mastery of Nigerian tax schedules, PAYE, and Pension Reform Act.',
        },
      ],
    },
    {
      id: 5,
      vacancyId: 1,
      vacancyTitle: 'Lead Full-Stack Systems Architect',
      departmentName: 'ICT',
      firstName: 'Emeka',
      lastName: 'Nnamdi',
      fullName: 'Emeka Nnamdi',
      email: 'emeka.nnamdi@example.com',
      phone: '+234 808 654 3210',
      status: 'Application Initiated',
      appliedDate: '2026-11-18',
      notes: 'Submitted resume via CGCC Careers Portal.',
      interviews: [],
    },
  ]);

  async getVacancies(): Promise<JobVacancy[]> {
    await sleep();
    return [...this.vacancies];
  }

  async createVacancy(data: Partial<JobVacancy>): Promise<JobVacancy> {
    await sleep();
    const newVac: JobVacancy = {
      id: Date.now(),
      title: data.title || 'Untitled Vacancy',
      positionsCount: data.positionsCount ?? 1,
      status: data.status || 'Active',
      candidateCount: 0,
      createdAt: new Date().toISOString(),
    };
    this.vacancies.push(newVac);
    saveStorage('recruitment_vacancies', this.vacancies);
    return newVac;
  }

  async getCandidates(): Promise<Candidate[]> {
    await sleep();
    return [...this.candidates];
  }

  async createCandidate(data: Partial<Candidate>): Promise<Candidate> {
    await sleep();
    const newCand: Candidate = {
      id: Date.now(),
      vacancyId: data.vacancyId || 1,
      vacancyTitle: data.vacancyTitle || 'General Vacancy',
      departmentName: data.departmentName || 'General',
      firstName: data.firstName || 'Candidate',
      lastName: data.lastName || 'Name',
      fullName: `${data.firstName || 'Candidate'} ${data.lastName || 'Name'}`,
      email: data.email || 'candidate@example.com',
      phone: data.phone || '',
      status: (data.status as any) || 'Application Initiated',
      appliedDate: data.appliedDate || new Date().toISOString().split('T')[0],
      notes: data.notes || '',
      interviews: [],
    };
    this.candidates.unshift(newCand);
    saveStorage('recruitment_candidates', this.candidates);
    return newCand;
  }

  async updateCandidateStatus(id: number, status: string, notes?: string): Promise<Candidate> {
    await sleep();
    const cand = this.candidates.find((c) => c.id === id);
    if (!cand) throw new Error('Candidate not found');
    const allowedTransitions: Record<string, string[]> = {
      'Application Initiated': ['Shortlisted', 'Rejected'],
      Shortlisted: ['Interview Scheduled', 'Rejected'],
      'Interview Scheduled': ['Interview Passed', 'Interview Failed', 'Rejected'],
      'Interview Passed': ['Job Offered', 'Interview Scheduled', 'Rejected'],
      'Interview Failed': ['Rejected', 'Interview Scheduled'],
      'Job Offered': ['Offer Accepted', 'Offer Declined', 'Rejected'],
      'Offer Accepted': ['Hired', 'Rejected'],
      'Offer Declined': ['Rejected'],
      Rejected: ['Application Initiated', 'Shortlisted'],
      Hired: [],
    };
    if (!allowedTransitions[cand.status]?.includes(status)) {
      throw new Error(`Cannot transition candidate from '${cand.status}' to '${status}'.`);
    }
    cand.status = status as any;
    if (notes) {
      cand.notes = cand.notes ? `${cand.notes}\n[${status}]: ${notes}` : `[${status}]: ${notes}`;
    }
    saveStorage('recruitment_candidates', this.candidates);
    return cand;
  }

  async scheduleInterview(candidateId: number, data: Partial<CandidateInterview>): Promise<CandidateInterview> {
    await sleep();
    const cand = this.candidates.find((c) => c.id === candidateId);
    if (!cand) throw new Error('Candidate not found');
    if (['Job Offered', 'Offer Accepted', 'Offer Declined', 'Hired', 'Rejected'].includes(cand.status)) {
      throw new Error(`Candidates in '${cand.status}' status cannot be scheduled for another interview.`);
    }

    const title = data.interviewTitle || data.title || 'Stage 1: Physical Technical Interview';
    const newInterview: CandidateInterview = {
      id: Date.now(),
      candidateId,
      title,
      interviewTitle: title,
      interviewerId: data.interviewerId ?? null,
      interviewerName: data.interviewerName || 'Hiring Manager',
      scheduledDate: data.scheduledDate || new Date().toISOString().split('T')[0],
      scheduledTime: data.scheduledTime || '10:00 AM',
      result: 'Pending',
      notes: data.notes || '',
    };
    cand.interviews = cand.interviews || [];
    cand.interviews.push(newInterview);
    cand.status = 'Interview Scheduled';
    saveStorage('recruitment_candidates', this.candidates);
    return newInterview;
  }

  async updateInterviewResult(interviewId: number, result: 'Passed' | 'Failed', notes?: string): Promise<CandidateInterview> {
    await sleep();
    for (const cand of this.candidates) {
      const interview = (cand.interviews || []).find((i) => i.id === interviewId);
      if (interview) {
        interview.result = result;
        if (notes) interview.notes = notes;
        cand.status = result === 'Passed' ? 'Interview Passed' : 'Interview Failed';
        saveStorage('recruitment_candidates', this.candidates);
        return interview;
      }
    }
    return {
      id: interviewId,
      title: 'Interview',
      scheduledDate: '2026-12-01',
      result,
      notes,
    };
  }
}

export class MockTrainingRepository implements ITrainingRepository {
  private courses: TrainingCourse[] = [
    { id: 1, title: 'Information Security & Data Privacy', code: 'SEC-101', durationHours: 12, isActive: true, sessionsCount: 2 },
    { id: 2, title: 'Enterprise Leadership & People Operations', code: 'LEAD-201', durationHours: 24, isActive: true, sessionsCount: 1 },
  ];

  private sessions: TrainingSession[] = [
    {
      id: 1,
      courseId: 1,
      courseTitle: 'Information Security & Data Privacy',
      sessionName: 'Q4 Citadel Security Workshop',
      startDate: '2026-12-05',
      endDate: '2026-12-06',
      deliveryMethod: 'Hybrid',
      maxCapacity: 25,
      enrolledCount: 18,
      status: 'Scheduled',
    },
  ];

  async getCourses(): Promise<TrainingCourse[]> {
    await sleep();
    return [...this.courses];
  }

  async createCourse(data: Partial<TrainingCourse>): Promise<TrainingCourse> {
    await sleep();
    const c: TrainingCourse = {
      id: Date.now(),
      title: data.title || 'Course',
      code: data.code || 'CRS-01',
      durationHours: data.durationHours ?? 10,
      isActive: data.isActive ?? true,
    };
    this.courses.push(c);
    return c;
  }

  async updateCourse(id: number, data: Partial<TrainingCourse>): Promise<TrainingCourse> {
    await sleep();
    const idx = this.courses.findIndex((c) => c.id === id);
    if (idx === -1) throw new Error('Course not found');
    this.courses[idx] = { ...this.courses[idx], ...data };
    return this.courses[idx];
  }

  async getSessions(): Promise<TrainingSession[]> {
    await sleep();
    return [...this.sessions];
  }

  async createSession(data: Partial<TrainingSession>): Promise<TrainingSession> {
    await sleep();
    const s: TrainingSession = {
      id: Date.now(),
      courseId: data.courseId || 1,
      sessionName: data.sessionName || 'Session',
      startDate: data.startDate || '2026-12-01',
      endDate: data.endDate || '2026-12-02',
      deliveryMethod: data.deliveryMethod || 'In-Person',
      maxCapacity: data.maxCapacity ?? 20,
      enrolledCount: 0,
      status: 'Scheduled',
    };
    this.sessions.push(s);
    return s;
  }

  async updateSession(id: number, data: Partial<TrainingSession>): Promise<TrainingSession> {
    await sleep();
    const idx = this.sessions.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error('Session not found');
    this.sessions[idx] = { ...this.sessions[idx], ...data };
    return this.sessions[idx];
  }

  async deleteSession(id: number): Promise<void> {
    await sleep();
    const idx = this.sessions.findIndex((s) => s.id === id);
    if (idx !== -1) {
      this.sessions[idx] = { ...this.sessions[idx], status: 'Cancelled' };
    }
  }

  async enrollEmployee(sessionId: number, employeeId: number): Promise<EmployeeTraining> {
    await sleep();
    return {
      id: Date.now(),
      employeeId,
      status: 'Enrolled',
    };
  }

  async updateEmployeeTraining(enrollmentId: number, data: Partial<EmployeeTraining>): Promise<EmployeeTraining> {
    await sleep();
    return {
      id: enrollmentId,
      employeeId: 1,
      status: data.status || 'Completed',
      score: data.score,
    };
  }
}

export class MockReportRepository implements IReportRepository {
  async getWorkforceReport(): Promise<WorkforceReport> {
    await sleep();
    return {
      totalEmployees: 45,
      totalActive: 42,
      byEntity: { CGCC: 22, CSOG: 14, 'Citadel Holdings': 9 },
      byDepartment: { Engineering: 15, 'People & Culture': 8, Finance: 7, Operations: 15 },
      byGender: { Male: 24, Female: 21 },
      byEmploymentType: { 'Full-Time': 38, Contract: 7 },
    };
  }

  async getLeaveReport(): Promise<LeaveReport> {
    await sleep();
    return {
      year: 2026,
      summary: { totalEntitled: 450, totalUsed: 120, totalPending: 35, totalRemaining: 295 },
      byCategory: [
        { category_name: 'Annual Leave', entitled: 300, used: 90, pending: 20, remaining: 190 },
        { category_name: 'Sick Leave', entitled: 100, used: 25, pending: 10, remaining: 65 },
        { category_name: 'Casual Leave', entitled: 50, used: 5, pending: 5, remaining: 40 },
      ],
      requestsByStatus: { Approved: 28, 'Pending Review': 6, Submitted: 4, Rejected: 2 },
    };
  }

  async getAttendanceReport(): Promise<AttendanceReport> {
    await sleep();
    return {
      totalAttendanceLogs: 840,
      statusBreakdown: { Present: 780, Late: 45, 'Half Day': 15 },
      totalHoursWorked: 6720,
      averageHoursPerLog: 8.0,
    };
  }

  async getRecruitmentReport(): Promise<RecruitmentReport> {
    await sleep();
    return {
      activeVacancies: 5,
      totalVacancies: 12,
      totalCandidates: 34,
      funnel: {
        'Application Initiated': 14,
        Shortlisted: 8,
        'Interview Scheduled': 5,
        'Interview Passed': 3,
        'Job Offered': 2,
        Hired: 2,
      },
    };
  }
}

let mockClaimEvents: import('../types').ClaimEvent[] = loadStorage('claim_events', [
  { id: 1, name: 'Ministry & Pastoral Outreach', code: 'EVT-OUTREACH', description: 'Outreach missions and pastoral field work', status: 'Active', is_active: true },
  { id: 2, name: 'Official Travel & Transport', code: 'EVT-TRAVEL', description: 'Interstate travel, flights and transit', status: 'Active', is_active: true },
  { id: 3, name: 'Medical & Health Reimbursement', code: 'EVT-MEDICAL', description: 'Emergency medical expenses and clinic care', status: 'Active', is_active: true },
  { id: 4, name: 'Facilities & Technical Maintenance', code: 'EVT-FACILITIES', description: 'Repairs and audio-visual hardware maintenance', status: 'Active', is_active: true },
  { id: 5, name: 'Staff Training & Education Sponsorship', code: 'EVT-TRAINING', description: 'Professional certifications and conferences', status: 'Active', is_active: true },
]);

let mockExpenseTypes: import('../types').ExpenseType[] = loadStorage('claim_expense_types', [
  { id: 1, name: 'Fuel & Vehicle Mileage', code: 'EXP-FUEL', description: 'Vehicle fuel and transit mileage', status: 'Active', is_active: true },
  { id: 2, name: 'Hotel & Accommodation', code: 'EXP-HOTEL', description: 'Hotel lodging during corporate duty', status: 'Active', is_active: true },
  { id: 3, name: 'Meals & Refreshment', code: 'EXP-MEAL', description: 'Field meals and hospitality', status: 'Active', is_active: true },
  { id: 4, name: 'Tools, Hardware & Equipment', code: 'EXP-EQUIP', description: 'Hardware parts, cables and tech gear', status: 'Active', is_active: true },
  { id: 5, name: 'Prescription & Clinical Care', code: 'EXP-MEDIC', description: 'Clinic visits and prescriptions', status: 'Active', is_active: true },
  { id: 6, name: 'Course Tuition & Exam Fees', code: 'EXP-TUITION', description: 'Accredited training fees and courses', status: 'Active', is_active: true },
  { id: 7, name: 'Administrative Consumables', code: 'EXP-ADMIN', description: 'Emergency stationery and office consumables', status: 'Active', is_active: true },
]);

let mockClaims: import('../types').ClaimRequest[] = loadStorage('claim_requests', [
  {
    id: 1,
    claim_number: 'CLM-2026-0001',
    employee_id: 1,
    employee: { id: 1, name: 'Dr. Bukola Adeleke', full_name: 'Dr. Bukola Adeleke', staff_id: 'CGCC-001', department_name: 'People, Culture & Change', job_title: 'Chief People Officer' },
    claim_event_id: 1,
    claim_event: { id: 1, name: 'Ministry & Pastoral Outreach', code: 'EVT-OUTREACH', status: 'Active' },
    currency: 'NGN',
    description: 'Outreach mission logistics and community seminar feeding',
    status: 'APPROVED',
    total_amount: 145000,
    submitted_at: '2026-11-10T10:00:00Z',
    approved_by: 1,
    approver: { id: 1, name: 'Dr. Bukola Adeleke', email: 'dr.adeleke@citadel.ng' },
    approved_at: '2026-11-12T14:30:00Z',
    expenses: [
      { id: 101, claim_request_id: 1, expense_type_id: 1, expense_type: { id: 1, name: 'Fuel & Vehicle Mileage', status: 'Active' }, expense_date: '2026-11-09', amount: 45000, note: 'Convoy bus fueling to Abeokuta' },
      { id: 102, claim_request_id: 1, expense_type_id: 3, expense_type: { id: 3, name: 'Meals & Refreshment', status: 'Active' }, expense_date: '2026-11-10', amount: 100000, note: 'Outreach volunteers packed lunches' },
    ],
    created_at: '2026-11-09T08:00:00Z',
  },
  {
    id: 2,
    claim_number: 'CLM-2026-0002',
    employee_id: 2,
    employee: { id: 2, name: 'Engr. Femi Olatunji', full_name: 'Engr. Femi Olatunji', staff_id: 'CGCC-002', department_name: 'ICT', job_title: 'Head of Technology' },
    claim_event_id: 4,
    claim_event: { id: 4, name: 'Facilities & Technical Maintenance', code: 'EVT-FACILITIES', status: 'Active' },
    currency: 'NGN',
    description: 'Emergency replacement of Cisco PoE core switch',
    status: 'PAID',
    total_amount: 280000,
    submitted_at: '2026-11-04T09:00:00Z',
    approved_by: 1,
    approver: { id: 1, name: 'Dr. Bukola Adeleke', email: 'dr.adeleke@citadel.ng' },
    approved_at: '2026-11-05T11:00:00Z',
    paid_by: 1,
    paid_at: '2026-11-06T15:00:00Z',
    expenses: [
      { id: 103, claim_request_id: 2, expense_type_id: 4, expense_type: { id: 4, name: 'Tools, Hardware & Equipment', status: 'Active' }, expense_date: '2026-11-04', amount: 280000, note: 'Gigabit 24-Port Switch purchase from Computer Village' },
    ],
    created_at: '2026-11-04T08:30:00Z',
  },
  {
    id: 3,
    claim_number: 'CLM-2026-0003',
    employee_id: 4,
    employee: { id: 4, name: 'Nadia Safitri', full_name: 'Nadia Safitri', staff_id: 'CGCC-003', department_name: 'ICT', job_title: 'Lead Product Designer' },
    claim_event_id: 5,
    claim_event: { id: 5, name: 'Staff Training & Education Sponsorship', code: 'EVT-TRAINING', status: 'Active' },
    currency: 'NGN',
    description: 'Advanced Design System certification registration',
    status: 'SUBMITTED',
    total_amount: 85000,
    submitted_at: '2026-11-18T16:00:00Z',
    expenses: [
      { id: 104, claim_request_id: 3, expense_type_id: 6, expense_type: { id: 6, name: 'Course Tuition & Exam Fees', status: 'Active' }, expense_date: '2026-11-18', amount: 85000, note: 'Figma Config & Design System Certification pass' },
    ],
    created_at: '2026-11-18T15:45:00Z',
  },
]);

export class MockClaimRepository implements IClaimRepository {
  async getClaimEvents(activeOnly = true): Promise<ClaimEvent[]> {
    await sleep();
    return activeOnly ? mockClaimEvents.filter((e) => e.is_active !== false) : [...mockClaimEvents];
  }

  async createClaimEvent(data: Partial<ClaimEvent>): Promise<ClaimEvent> {
    await sleep();
    const newEvent: ClaimEvent = {
      id: Date.now(),
      name: data.name || 'New Claim Event',
      code: data.code || `EVT-${Date.now().toString().slice(-4)}`,
      description: data.description || '',
      status: (data.status as any) || 'Active',
      is_active: data.status !== 'Inactive',
    };
    mockClaimEvents = [newEvent, ...mockClaimEvents];
    saveStorage('claim_events', mockClaimEvents);
    return newEvent;
  }

  async getExpenseTypes(activeOnly = true): Promise<ExpenseType[]> {
    await sleep();
    return activeOnly ? mockExpenseTypes.filter((t) => t.is_active !== false) : [...mockExpenseTypes];
  }

  async createExpenseType(data: Partial<ExpenseType>): Promise<ExpenseType> {
    await sleep();
    const newType: ExpenseType = {
      id: Date.now(),
      name: data.name || 'New Expense Type',
      code: data.code || `EXP-${Date.now().toString().slice(-4)}`,
      description: data.description || '',
      status: (data.status as any) || 'Active',
      is_active: data.status !== 'Inactive',
    };
    mockExpenseTypes = [newType, ...mockExpenseTypes];
    saveStorage('claim_expense_types', mockExpenseTypes);
    return newType;
  }

  async getClaims(filter?: { employeeId?: string | number; status?: string; search?: string }): Promise<ClaimRequest[]> {
    await sleep();
    let res = [...mockClaims];
    if (filter?.employeeId) {
      res = res.filter((c) => String(c.employee_id) === String(filter.employeeId));
    }
    if (filter?.status && filter.status !== 'all') {
      res = res.filter((c) => c.status.toLowerCase() === filter.status!.toLowerCase());
    }
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      res = res.filter((c) =>
        c.claim_number.toLowerCase().includes(q) ||
        (c.description || '').toLowerCase().includes(q) ||
        (c.employee?.name || '').toLowerCase().includes(q) ||
        (c.employee?.full_name || '').toLowerCase().includes(q)
      );
    }
    return res;
  }

  async getClaim(id: string | number): Promise<ClaimRequest> {
    await sleep();
    const match = mockClaims.find((c) => String(c.id) === String(id));
    if (!match) throw new Error(`Claim #${id} not found.`);
    return match;
  }

  async createClaim(data: CreateClaimRequestInput): Promise<ClaimRequest> {
    await sleep();
    const year = new Date().getFullYear();
    const num = `CLM-${year}-${String(mockClaims.length + 1).padStart(4, '0')}`;
    const event = mockClaimEvents.find((e) => String(e.id) === String(data.claim_event_id)) || mockClaimEvents[0];
    const initialStatus = data.status || 'SUBMITTED';

    const expenses: ClaimExpense[] = (data.expenses || []).map((exp, idx) => {
      const type = mockExpenseTypes.find((t) => String(t.id) === String(exp.expense_type_id)) || mockExpenseTypes[0];
      return {
        id: Date.now() + idx,
        expense_type_id: type.id,
        expense_type: type,
        expense_date: exp.expense_date || exp.expenseDate || new Date().toISOString().split('T')[0],
        amount: Number(exp.amount),
        currency: data.currency || 'NGN',
        note: exp.note,
        receipt_url: exp.receipt_url,
      };
    });

    const totalAmount = expenses.reduce((acc, item) => acc + item.amount, 0);

    const newClaim: ClaimRequest = {
      id: Date.now(),
      claim_number: num,
      employee_id: data.employee_id || 1,
      employee: {
        id: data.employee_id || 1,
        name: 'Dr. Bukola Adeleke',
        full_name: 'Dr. Bukola Adeleke',
        staff_id: 'CGCC-001',
        department_name: 'People, Culture & Change',
      },
      claim_event_id: event.id,
      claim_event: event,
      currency: data.currency || 'NGN',
      description: data.description,
      remarks: data.remarks,
      status: initialStatus,
      total_amount: totalAmount,
      submitted_at: initialStatus === 'SUBMITTED' ? new Date().toISOString() : null,
      expenses,
      created_at: new Date().toISOString(),
    };

    mockClaims = [newClaim, ...mockClaims];
    saveStorage('claim_requests', mockClaims);
    return newClaim;
  }

  async addExpense(claimId: string | number, data: CreateExpenseItemInput): Promise<ClaimRequest> {
    await sleep();
    const claim = mockClaims.find((c) => String(c.id) === String(claimId));
    if (!claim) throw new Error(`Claim #${claimId} not found.`);

    const type = mockExpenseTypes.find((t) => String(t.id) === String(data.expense_type_id)) || mockExpenseTypes[0];
    const newExp: ClaimExpense = {
      id: Date.now(),
      claim_request_id: claim.id,
      expense_type_id: type.id,
      expense_type: type,
      expense_date: data.expense_date || data.expenseDate || new Date().toISOString().split('T')[0],
      amount: Number(data.amount),
      currency: claim.currency,
      note: data.note,
      receipt_url: data.receipt_url,
    };

    claim.expenses = [...claim.expenses, newExp];
    claim.total_amount = claim.expenses.reduce((acc, x) => acc + x.amount, 0);
    saveStorage('claim_requests', mockClaims);
    return claim;
  }

  async deleteExpense(expenseId: string | number): Promise<ClaimRequest> {
    await sleep();
    let parentClaim: ClaimRequest | undefined;
    for (const c of mockClaims) {
      if (c.expenses.some((e) => String(e.id) === String(expenseId))) {
        c.expenses = c.expenses.filter((e) => String(e.id) !== String(expenseId));
        c.total_amount = c.expenses.reduce((acc, x) => acc + x.amount, 0);
        parentClaim = c;
        break;
      }
    }
    if (!parentClaim) throw new Error(`Expense item #${expenseId} not found.`);
    saveStorage('claim_requests', mockClaims);
    return parentClaim;
  }

  async performAction(claimId: string | number, action: ClaimAction, reason?: string): Promise<ClaimRequest> {
    await sleep();
    const claim = mockClaims.find((c) => String(c.id) === String(claimId));
    if (!claim) throw new Error(`Claim #${claimId} not found.`);

    switch (action) {
      case 'SUBMIT':
        claim.status = 'SUBMITTED';
        claim.submitted_at = new Date().toISOString();
        break;
      case 'APPROVE':
        claim.status = 'APPROVED';
        claim.approved_at = new Date().toISOString();
        claim.approved_by = 1;
        claim.approver = { id: 1, name: 'Dr. Bukola Adeleke', email: 'dr.adeleke@citadel.ng' };
        break;
      case 'REJECT':
        claim.status = 'REJECTED';
        claim.rejection_reason = reason || 'Claim rejected by manager';
        break;
      case 'CANCEL':
        claim.status = 'CANCELLED';
        break;
      case 'PAY':
        claim.status = 'PAID';
        claim.paid_at = new Date().toISOString();
        claim.paid_by = 1;
        claim.payer = { id: 1, name: 'Finance Settlement Officer', email: 'finance@citadel.ng' };
        break;
    }

    saveStorage('claim_requests', mockClaims);
    return claim;
  }
}

let exitRequestsStore: ExitRequest[] = loadStorage<ExitRequest[]>('exit_requests', [
  {
    id: 'exit-001',
    employeeId: '4',
    employeeName: 'Adaobi Nwosu',
    staffId: 'CSOG-002',
    departmentName: 'Academy & Programmes',
    entityName: 'Citadel School of Government',
    resignationDate: '2026-11-20',
    proposedLastDay: '2026-12-25',
    noticePeriodDays: 35,
    noticeCompliant: true,
    reason: 'Relocation & Personal Family Transition',
    managerId: '3',
    managerName: 'Omoaholo Omoakhalen',
    managerEndorsed: false,
    hrVerified: false,
    status: 'SUBMITTED',
    clearances: { it: false, facilities: false, finance: false, hr: false },
    clearanceNotes: {},
    blockingLoans: [],
    version: 1,
  },
]);

export class MockOffboardingRepository implements IOffboardingRepository {
  private getBlockingLoans(employeeId: string): string[] {
    return employeeLoans
      .filter((l) => String(l.employee_id) === String(employeeId) && !['paid', 'closed', 'rejected', 'cancelled'].includes(String(l.status || '').toLowerCase()))
      .filter((l) => {
        const rem = Number(l.remaining_balance ?? l.principal_amount ?? 0);
        return rem > 0.01;
      })
      .map((l) => `${l.loan_type || 'Staff Loan'} (₦${Number(l.remaining_balance ?? l.principal_amount ?? 0).toLocaleString()} outstanding)`);
  }

  private enrich(req: ExitRequest): ExitRequest {
    return {
      ...req,
      blockingLoans: this.getBlockingLoans(req.employeeId),
    };
  }

  private findOrThrow(id: string, version?: number): number {
    this.refreshExitRequests();
    const idx = exitRequestsStore.findIndex((r) => r.id === id);
    if (idx < 0) throw new Error('Offboarding request not found.');
    if (version !== undefined && (exitRequestsStore[idx].version ?? 1) !== version) {
      throw new Error('Conflict (409): This offboarding record was updated by another user. Please refresh.');
    }
    return idx;
  }

  private refreshExitRequests(): ExitRequest[] {
    exitRequestsStore = loadStorage('exit_requests', exitRequestsStore);
    return exitRequestsStore;
  }

  async getAll(): Promise<ExitRequest[]> {
    await sleep();
    return this.refreshExitRequests().map((r) => this.enrich(r));
  }

  async create(payload: {
    employeeId: string;
    resignationDate: string;
    proposedLastDay: string;
    reason: string;
    managerId?: string;
  }): Promise<ExitRequest> {
    await sleep();
    this.refreshExitRequests();
    const allEmps = loadStorage('employees', employees);
    const emp = allEmps.find((e) => String(e.id) === String(payload.employeeId));
    if (!emp) throw new Error('Employee not found.');
    const existingActive = exitRequestsStore.find((r) => String(r.employeeId) === String(emp.id) && r.status !== 'OFFBOARDED');
    if (existingActive) throw new Error(`${emp.firstName} ${emp.lastName} already has an active offboarding workflow.`);
    const resDate = new Date(payload.resignationDate);
    const lastDate = new Date(payload.proposedLastDay);
    if (Number.isNaN(resDate.getTime()) || Number.isNaN(lastDate.getTime()) || lastDate <= resDate) {
      throw new Error('Proposed last working day must be after the resignation submission date.');
    }
    const diffDays = Math.ceil((lastDate.getTime() - resDate.getTime()) / (1000 * 60 * 60 * 24));
    const supervisor = payload.managerId
      ? employees.find((e) => String(e.id) === String(payload.managerId))
      : emp.managerId
      ? employees.find((e) => String(e.id) === String(emp.managerId))
      : undefined;

    const req: ExitRequest = {
      id: `exit-${Date.now()}`,
      employeeId: String(emp.id),
      employeeName: `${emp.firstName} ${emp.lastName}`,
      staffId: emp.staffId,
      departmentName: emp.departmentName || '',
      entityName: emp.entityName || '',
      resignationDate: payload.resignationDate,
      proposedLastDay: payload.proposedLastDay,
      noticePeriodDays: diffDays,
      noticeCompliant: diffDays >= 30,
      reason: payload.reason,
      managerId: supervisor?.id ?? emp.managerId ?? null,
      managerName: supervisor ? `${supervisor.firstName} ${supervisor.lastName}` : emp.managerName || 'PCCM Direct Review',
      managerEndorsed: false,
      hrVerified: false,
      status: 'SUBMITTED',
      clearances: { it: false, facilities: false, finance: false, hr: false },
      clearanceNotes: {},
      version: 1,
      updatedAt: new Date().toISOString(),
    };
    exitRequestsStore = [req, ...exitRequestsStore];
    saveStorage('exit_requests', exitRequestsStore);
    return this.enrich(req);
  }

  async endorseByManager(id: string, payload?: { comments?: string; version?: number }): Promise<ExitRequest> {
    await sleep();
    const idx = this.findOrThrow(id, payload?.version);
    const req = exitRequestsStore[idx];
    if (req.status !== 'SUBMITTED') {
      throw new Error(`Stage 2 endorsement requires status SUBMITTED (currently ${req.status}).`);
    }
    const updated: ExitRequest = {
      ...req,
      managerEndorsed: true,
      managerEndorsedAt: new Date().toISOString(),
      managerComments: payload?.comments || req.managerComments || null,
      status: 'MANAGER_REVIEWED',
      version: (req.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    exitRequestsStore[idx] = updated;
    saveStorage('exit_requests', exitRequestsStore);
    return this.enrich(updated);
  }

  async verifyNotice(
    id: string,
    payload?: { noticeCompliant?: boolean; contractNotes?: string; version?: number }
  ): Promise<ExitRequest> {
    await sleep();
    const idx = this.findOrThrow(id, payload?.version);
    const req = exitRequestsStore[idx];
    if (req.status !== 'MANAGER_REVIEWED' || !req.managerEndorsed) {
      throw new Error('Stage 3 requires Stage 2 Manager Endorsement to be completed first.');
    }
    const updated: ExitRequest = {
      ...req,
      hrVerified: true,
      hrVerifiedAt: new Date().toISOString(),
      noticeCompliant: payload?.noticeCompliant ?? req.noticeCompliant,
      contractNotes: payload?.contractNotes ?? req.contractNotes ?? null,
      status: 'NOTICE_VERIFIED',
      version: (req.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    exitRequestsStore[idx] = updated;
    saveStorage('exit_requests', exitRequestsStore);
    return this.enrich(updated);
  }

  async scheduleInterview(id: string, payload: ExitInterviewDetails & { version?: number }): Promise<ExitRequest> {
    await sleep();
    const idx = this.findOrThrow(id, payload.version);
    const req = exitRequestsStore[idx];
    if (!['NOTICE_VERIFIED', 'INTERVIEW_SCHEDULED'].includes(req.status) || !req.hrVerified) {
      throw new Error('Stage 4 requires Stage 3 HR Notice & Contract Verification first.');
    }
    const updated: ExitRequest = {
      ...req,
      exitInterview: {
        date: payload.date,
        time: payload.time,
        interviewer: payload.interviewer,
        mode: payload.mode,
        feedback: payload.feedback,
      },
      status: 'INTERVIEW_SCHEDULED',
      version: (req.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    exitRequestsStore[idx] = updated;
    saveStorage('exit_requests', exitRequestsStore);
    return this.enrich(updated);
  }

  async updateClearance(
    id: string,
    department: keyof ExitClearances,
    cleared: boolean,
    payload?: { note?: string; version?: number }
  ): Promise<ExitRequest> {
    await sleep();
    const idx = this.findOrThrow(id, payload?.version);
    const req = exitRequestsStore[idx];
    if (!['INTERVIEW_SCHEDULED', 'CLEARANCE_IN_PROGRESS'].includes(req.status)) {
      throw new Error('Stage 5 Departmental Clearances require Stage 4 Exit Interview scheduling first.');
    }
    if (department === 'finance' && cleared) {
      const loans = this.getBlockingLoans(req.employeeId);
      if (loans.length > 0) {
        throw new Error(`Finance clearance blocked: settle outstanding staff loans first (${loans.join('; ')}).`);
      }
    }
    const nextClearances: ExitClearances = { ...req.clearances, [department]: cleared };
    const nextNotes = { ...(req.clearanceNotes || {}) };
    if (payload?.note) nextNotes[department] = payload.note;

    const updated: ExitRequest = {
      ...req,
      clearances: nextClearances,
      clearanceNotes: nextNotes,
      status: 'CLEARANCE_IN_PROGRESS',
      version: (req.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    exitRequestsStore[idx] = updated;
    saveStorage('exit_requests', exitRequestsStore);
    return this.enrich(updated);
  }

  async finalize(id: string, payload?: { settlementNotes?: string; version?: number }): Promise<ExitRequest> {
    await sleep();
    const idx = this.findOrThrow(id, payload?.version);
    const req = exitRequestsStore[idx];
    if (!['INTERVIEW_SCHEDULED', 'CLEARANCE_IN_PROGRESS'].includes(req.status)) {
      throw new Error('Cannot finalize settlement before Stages 2, 3, and 4 are completed.');
    }
    const pending = (Object.keys(req.clearances) as (keyof ExitClearances)[]).filter((k) => !req.clearances[k]);
    if (pending.length > 0) {
      throw new Error(`Cannot finalize settlement until all clearances complete: ${pending.join(', ')}.`);
    }
    const loans = this.getBlockingLoans(req.employeeId);
    if (loans.length > 0) {
      throw new Error(`Final settlement blocked by unpaid staff loans: ${loans.join('; ')}.`);
    }
    const updated: ExitRequest = {
      ...req,
      status: 'OFFBOARDED',
      finalSettledAt: new Date().toISOString(),
      settlementNotes: payload?.settlementNotes || null,
      version: (req.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    };
    exitRequestsStore[idx] = updated;
    saveStorage('exit_requests', exitRequestsStore);
    return this.enrich(updated);
  }
}

export class MockShiftRepository implements IShiftRepository {
  private store: ShiftRecord[] = [
    { id: '1', name: 'Standard Office Shift', startTime: '09:00', endTime: '17:00', graceIn: 10, graceOut: 0, totalHours: 8, isActive: true, employeesCount: 8 },
    { id: '2', name: 'Facilities & Early Operations Shift', startTime: '07:00', endTime: '15:00', graceIn: 10, graceOut: 0, totalHours: 8, isActive: true, employeesCount: 2 },
  ];

  async getAll(): Promise<ShiftRecord[]> {
    await sleep();
    return this.store.filter((s) => s.isActive);
  }

  async create(payload: Omit<ShiftRecord, 'id' | 'isActive' | 'employeesCount' | 'totalHours'> & { totalHours?: number }): Promise<ShiftRecord> {
    await sleep();
    const created: ShiftRecord = {
      id: String(Date.now()),
      name: payload.name,
      startTime: payload.startTime,
      endTime: payload.endTime,
      graceIn: payload.graceIn ?? 0,
      graceOut: payload.graceOut ?? 0,
      totalHours: payload.totalHours ?? 8,
      isActive: true,
      employeesCount: 0,
    };
    this.store = [...this.store, created];
    return created;
  }

  async update(id: string, payload: Partial<ShiftRecord>): Promise<ShiftRecord> {
    await sleep();
    const idx = this.store.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error('Shift not found');
    this.store[idx] = { ...this.store[idx], ...payload };
    return this.store[idx];
  }

  async delete(id: string): Promise<void> {
    await sleep();
    this.store = this.store.filter((s) => s.id !== id);
  }
}

export class MockOvertimeRepository implements IOvertimeRepository {
  private store: OvertimeRecord[] = [];

  async getAll(filter?: { employeeId?: string; status?: string }): Promise<OvertimeRecord[]> {
    await sleep();
    return this.store.filter((o) => {
      if (filter?.employeeId && o.employeeId !== filter.employeeId) return false;
      if (filter?.status && o.status !== filter.status) return false;
      return true;
    });
  }

  async create(payload: { employeeId: string; date: string; hours: number; rate: number; notes?: string; status?: string }): Promise<OvertimeRecord> {
    await sleep();
    const emp = employees.find((e) => String(e.id) === String(payload.employeeId));
    const created: OvertimeRecord = {
      id: String(Date.now()),
      employeeId: payload.employeeId,
      employeeStaffId: emp?.staffId || '',
      employeeName: emp?.fullName || 'Staff Member',
      departmentName: emp?.departmentName || '',
      date: payload.date,
      hours: payload.hours,
      rate: payload.rate,
      amount: Math.round(payload.hours * payload.rate * 100) / 100,
      status: (payload.status as any) || 'pending',
      notes: payload.notes ?? null,
    };
    this.store = [created, ...this.store];
    return created;
  }

  async update(id: string, payload: Partial<OvertimeRecord>): Promise<OvertimeRecord> {
    await sleep();
    const idx = this.store.findIndex((o) => o.id === id);
    if (idx === -1) throw new Error('Overtime record not found');
    const merged = { ...this.store[idx], ...payload };
    merged.amount = Math.round(Number(merged.hours) * Number(merged.rate) * 100) / 100;
    this.store[idx] = merged;
    return merged;
  }

  async delete(id: string): Promise<void> {
    await sleep();
    this.store = this.store.filter((o) => o.id !== id);
  }
}

export class MockHolidayRepository implements IHolidayRepository {
  private store: HolidayRecord[] = [
    {
      id: '1',
      title: 'Christmas Day Observance',
      fromDate: `${new Date().getFullYear()}-12-25`,
      toDate: `${new Date().getFullYear()}-12-25`,
      note: 'Statutory public holiday and campus administrative recess.',
      recurring: true,
      region: 'All Entities',
      isApproved: true,
      createdBy: 'PCCM Admin',
    },
    {
      id: '2',
      title: 'New Year Statutory Holiday',
      fromDate: `${new Date().getFullYear() + 1}-01-01`,
      toDate: `${new Date().getFullYear() + 1}-01-01`,
      note: 'Campus recess for New Year celebration and spiritual reflection.',
      recurring: true,
      region: 'All Entities',
      isApproved: true,
      createdBy: 'PCCM Admin',
    },
  ];

  async getAll(_filter?: { year?: number; month?: number; region?: string; approvedOnly?: boolean }): Promise<HolidayRecord[]> {
    await sleep();
    return [...this.store];
  }

  async create(payload: { title?: string; fromDate: string; toDate: string; note?: string; recurring?: boolean; region?: string }): Promise<HolidayRecord> {
    await sleep();
    const created: HolidayRecord = {
      id: String(Date.now()),
      title: payload.title || payload.note || 'Holiday',
      fromDate: payload.fromDate,
      toDate: payload.toDate,
      note: payload.note || '',
      recurring: Boolean(payload.recurring),
      region: payload.region || 'All Entities',
      isApproved: true,
      createdBy: 'HR Admin',
    };
    this.store = [...this.store, created];
    return created;
  }

  async update(id: string, payload: Partial<HolidayRecord>): Promise<HolidayRecord> {
    await sleep();
    const idx = this.store.findIndex((h) => h.id === id);
    if (idx === -1) throw new Error('Holiday not found');
    this.store[idx] = { ...this.store[idx], ...payload };
    return this.store[idx];
  }

  async approve(id: string): Promise<HolidayRecord> {
    return this.update(id, { isApproved: true });
  }

  async delete(id: string): Promise<void> {
    await sleep();
    this.store = this.store.filter((h) => h.id !== id);
  }
}

export class MockHrmSettingRepository implements IHrmSettingRepository {
  private setting: HrmSettingRecord = { checkin: '09:00', checkout: '17:00' };

  async get(): Promise<HrmSettingRecord> {
    await sleep();
    return { ...this.setting };
  }

  async save(payload: HrmSettingRecord): Promise<HrmSettingRecord> {
    await sleep();
    this.setting = { ...payload };
    return { ...this.setting };
  }
}

export const ACCESS_CONTROL_STORAGE_KEY = 'citadel_access_control_users_v1';
const ACCESS_CONTROL_PENDING_KEY = 'citadel_access_control_pending_v1';
const ACCESS_CONTROL_INVITES_KEY = 'citadel_access_control_invites_v1';

interface StoredMockAccessUser extends ManagedUserAccount {
  password?: string;
}

function buildInitialMockAccessUsers(): StoredMockAccessUser[] {
  const nowIso = new Date().toISOString();
  const baseUsers: Array<{
    id: string;
    staffId: string;
    name: string;
    email: string;
    role: AssignableUserRole | 'PCCM_SUPER_ADMIN';
    entityId: string;
    entityName: string;
    departmentId: string;
    departmentName: string;
    jobTitle: string;
    activeSessionsCount?: number;
  }> = [
    {
      id: 'emp-admin',
      staffId: 'CGCC-000A',
      name: 'Engr. Tunde Afolabi',
      email: 'sysadmin@citadel.ng',
      role: 'ADMIN',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Enterprise Systems Administrator',
      activeSessionsCount: 2,
    },
    {
      id: 'emp-1',
      staffId: 'CGCC-001',
      name: 'Dr. Bukola Adeleke',
      email: 'dr.adeleke@citadel.ng',
      role: 'HR_STAFF',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-pccm',
      departmentName: 'People, Culture & Change',
      jobTitle: 'Chief People Officer',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-hr-2',
      staffId: 'CGCC-012',
      name: 'Mrs. Sussan Afuwape',
      email: 's.afuwape@thecitadelglobal.org',
      role: 'HR_STAFF',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-pccm',
      departmentName: 'People, Culture & Change',
      jobTitle: 'People, Culture & Change Manager',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-0',
      staffId: 'CGCC-000',
      name: 'Pastor Tunde Bakare',
      email: 'pastor.bakare@citadel.ng',
      role: 'BUSINESS_HEAD',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-so',
      departmentName: "S.O.'s Office / Admin",
      jobTitle: 'President & General Overseer',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-2',
      staffId: 'CGCC-002',
      name: 'Engr. Femi Olatunji',
      email: 'femi.olatunji@citadel.ng',
      role: 'MANAGER',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Head of Technology',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-csog-1',
      staffId: 'CSOG-001',
      name: 'Mr. Omoaholo Omoakhalen',
      email: 'omoaholo@citadel.ng',
      role: 'DEPARTMENT_HEAD',
      entityId: 'entity-csog',
      entityName: 'Citadel School of Government',
      departmentId: 'dept-csog-acad',
      departmentName: 'Academy & Programmes',
      jobTitle: 'Director School of Government',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-3',
      staffId: 'CGCC-003',
      name: 'Nadia Safitri',
      email: 'nadia@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Lead Product Designer',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-4',
      staffId: 'CGCC-004',
      name: 'Bayu Wirawan',
      email: 'bayu@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Senior Android Engineer',
      activeSessionsCount: 1,
    },
    {
      id: 'emp-6',
      staffId: 'CGCC-006',
      name: 'Jonathan Tan',
      email: 'jonathan@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Backend & Offline Systems Lead',
      activeSessionsCount: 0,
    },
    {
      id: 'emp-8',
      staffId: 'CGCC-008',
      name: 'Grace Okafor',
      email: 'grace.okafor@citadel.ng',
      role: 'VIEWER',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-fin',
      departmentName: 'Finance',
      jobTitle: 'Compliance Auditor (Viewer)',
      activeSessionsCount: 1,
    },
  ];

  return baseUsers.map((u) => {
    const customPermissions = { grant: [], revoke: [] };
    return {
      ...u,
      userId: u.id,
      employeeId: u.id,
      canonicalRole: normalizeRole(u.role) || 'EMPLOYEE',
      avatarUrl: '',
      isActive: true,
      registrationStatus: 'active',
      customPermissions,
      permissions: getEffectivePermissionsForRoleAndOverrides(u.role, customPermissions),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  });
}

function loadMockAccessUsers(): StoredMockAccessUser[] {
  if (typeof window === 'undefined') return buildInitialMockAccessUsers();
  try {
    const raw = window.localStorage.getItem(ACCESS_CONTROL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {}
  const initial = buildInitialMockAccessUsers();
  saveMockAccessUsers(initial);
  return initial;
}

function saveMockAccessUsers(users: StoredMockAccessUser[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACCESS_CONTROL_STORAGE_KEY, JSON.stringify(users));
    window.dispatchEvent(new CustomEvent('citadel:access-control-updated', { detail: users }));
  } catch {}
}

function loadMockPendingRegistrations(): PendingRegistrationRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ACCESS_CONTROL_PENDING_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  const seeded: PendingRegistrationRecord[] = [
    {
      id: 'pending-reg-1',
      name: 'Kemi Adeyinka',
      email: 'k.adeyinka@external-partner.org',
      registrationStatus: 'pending_approval',
      requestedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
    },
  ];
  try {
    window.localStorage.setItem(ACCESS_CONTROL_PENDING_KEY, JSON.stringify(seeded));
  } catch {}
  return seeded;
}

function saveMockPendingRegistrations(items: PendingRegistrationRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACCESS_CONTROL_PENDING_KEY, JSON.stringify(items));
  } catch {}
}

function loadMockInvitations(): WorkspaceInvitationRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ACCESS_CONTROL_INVITES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function saveMockInvitations(items: WorkspaceInvitationRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACCESS_CONTROL_INVITES_KEY, JSON.stringify(items));
  } catch {}
}

function stripPassword(user: StoredMockAccessUser): ManagedUserAccount {
  const { password: _pw, ...publicAccount } = user;
  return publicAccount;
}

export class MockAccessControlRepository implements IAccessControlRepository {
  async getMetadata(): Promise<AccessControlMetadata> {
    await sleep(import.meta.env.MODE === 'test' ? 0 : 40);
    const users = loadMockAccessUsers();
    const pending = loadMockPendingRegistrations();
    const tierCounts = {
      VIEWER: 0,
      EMPLOYEE: 0,
      MANAGER: 0,
      HR_STAFF: 0,
      ADMIN: 0,
    };
    let activeUsers = 0;
    let inactiveUsers = 0;
    let customOverridesCount = 0;

    for (const u of users) {
      if (u.isActive) activeUsers++;
      else inactiveUsers++;
      const canonical = normalizeRole(u.role) || 'EMPLOYEE';
      tierCounts[canonical]++;
      if ((u.customPermissions?.grant?.length || 0) > 0 || (u.customPermissions?.revoke?.length || 0) > 0) {
        customOverridesCount++;
      }
    }

    return {
      roles: ROLE_BLUEPRINTS,
      permissions: PERMISSION_CATALOG,
      summary: {
        totalUsers: users.length,
        activeUsers,
        inactiveUsers,
        pendingApprovals: pending.length,
        customOverridesCount,
        tierCounts,
      },
    };
  }

  async getUsers(filter?: {
    search?: string;
    role?: string;
    status?: string;
    entityId?: string;
  }): Promise<ManagedUserAccount[]> {
    await sleep(import.meta.env.MODE === 'test' ? 0 : 40);
    let list = loadMockAccessUsers().map(stripPassword);

    if (filter?.search && filter.search.trim()) {
      const q = filter.search.trim().toLowerCase();
      list = list.filter(
        (u) =>
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.staffId.toLowerCase().includes(q) ||
          u.jobTitle.toLowerCase().includes(q) ||
          u.departmentName.toLowerCase().includes(q)
      );
    }

    if (filter?.role && filter.role !== 'ALL') {
      const target = filter.role.toUpperCase();
      list = list.filter(
        (u) => u.role.toUpperCase() === target || u.canonicalRole.toUpperCase() === target
      );
    }

    if (filter?.status && filter.status !== 'all') {
      list = list.filter((u) => {
        if (filter.status === 'active') return u.isActive && u.registrationStatus === 'active';
        if (filter.status === 'inactive' || filter.status === 'suspended') return !u.isActive;
        if (filter.status === 'custom') {
          return u.customPermissions.grant.length > 0 || u.customPermissions.revoke.length > 0;
        }
        return true;
      });
    }

    if (filter?.entityId && filter.entityId !== 'all') {
      list = list.filter((u) => matchesEntityId(u.entityId, filter.entityId!));
    }

    return list;
  }

  async createUser(payload: CreateManagedUserPayload): Promise<ManagedUserAccount> {
    await sleep(import.meta.env.MODE === 'test' ? 0 : 50);
    const cleanEmail = payload.email.trim().toLowerCase();
    const cleanName = payload.name.trim();
    if (cleanName.length < 2) {
      throw new Error('Full name must be at least 2 characters.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please provide a valid corporate email address.');
    }
    if (!payload.password || payload.password.length < 8 || !/[A-Za-z]/.test(payload.password) || !/\d/.test(payload.password)) {
      throw new Error('Password must be at least 8 characters and include at least one letter and one number.');
    }

    const users = loadMockAccessUsers();
    if (users.some((u) => u.email.toLowerCase() === cleanEmail)) {
      throw new Error('A workspace user account with this email already exists.');
    }

    const entity = payload.entityId
      ? findEntityById(entities, payload.entityId) || entities[0]
      : entities[0];
    const dept = payload.departmentId
      ? departments.find((d) => String(d.id) === String(payload.departmentId))
      : departments.find((d) => entity && matchesEntityId(d.entityId, entity.id));

    const customPermissions = normalizeCustomPermissions(payload.customPermissions, payload.role);
    const nowIso = new Date().toISOString();
    const id = `usr-${Date.now()}`;
    const staffId =
      payload.staffId?.trim() ||
      `${(entity?.shortCode || 'CGCC').toUpperCase()}-${String(100 + users.length + 1).padStart(3, '0')}`;

    const created: StoredMockAccessUser = {
      id,
      userId: id,
      employeeId: id,
      staffId,
      name: cleanName,
      email: cleanEmail,
      password: payload.password,
      role: payload.role,
      canonicalRole: normalizeRole(payload.role) || 'EMPLOYEE',
      entityId: entity?.id || 'entity-cgcc',
      entityName: entity?.name || 'Citadel Global Community Church (CGCC)',
      departmentId: dept?.id || '',
      departmentName: dept?.name || 'General Operations',
      jobTitle: payload.jobTitle?.trim() || 'Staff Member',
      avatarUrl: '',
      isActive: payload.isActive ?? true,
      registrationStatus: 'active',
      customPermissions,
      permissions: getEffectivePermissionsForRoleAndOverrides(payload.role, customPermissions),
      activeSessionsCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    saveMockAccessUsers([created, ...users]);
    return stripPassword(created);
  }

  async updateUser(id: string, payload: UpdateManagedUserPayload): Promise<ManagedUserAccount> {
    await sleep(import.meta.env.MODE === 'test' ? 0 : 50);
    const users = loadMockAccessUsers();
    const idx = users.findIndex((u) => String(u.id) === String(id));
    if (idx === -1) {
      throw new Error('User account not found.');
    }
    const existing = users[idx];

    if (payload.email) {
      const cleanEmail = payload.email.trim().toLowerCase();
      if (users.some((u, i) => i !== idx && u.email.toLowerCase() === cleanEmail)) {
        throw new Error('Another workspace account is already using this email address.');
      }
    }

    if (payload.password) {
      if (payload.password.length < 8 || !/[A-Za-z]/.test(payload.password) || !/\d/.test(payload.password)) {
        throw new Error('Password must be at least 8 characters and include at least one letter and one number.');
      }
    }

    const nextRole = payload.role ?? existing.role;
    const nextActive = payload.isActive !== undefined ? payload.isActive : existing.isActive;
    const wasActiveAdmin = existing.isActive && normalizeRole(existing.role) === 'ADMIN';
    const remainsActiveAdmin = nextActive && normalizeRole(nextRole) === 'ADMIN';

    if (wasActiveAdmin && !remainsActiveAdmin) {
      const otherAdmins = users.filter(
        (u, i) => i !== idx && u.isActive && normalizeRole(u.role) === 'ADMIN'
      );
      if (otherAdmins.length === 0) {
        throw new Error('Cannot demote or deactivate the last active System Administrator. Assign another Admin first.');
      }
    }

    const entity =
      payload.entityId !== undefined
        ? findEntityById(entities, payload.entityId || '') || undefined
        : undefined;
    const dept =
      payload.departmentId !== undefined
        ? departments.find((d) => String(d.id) === String(payload.departmentId))
        : undefined;

    const rawOverrides =
      payload.customPermissions !== undefined ? payload.customPermissions : existing.customPermissions;
    const customPermissions = normalizeCustomPermissions(rawOverrides, nextRole);

    const updated: StoredMockAccessUser = {
      ...existing,
      name: payload.name !== undefined ? payload.name.trim() : existing.name,
      email: payload.email !== undefined ? payload.email.trim().toLowerCase() : existing.email,
      role: nextRole,
      canonicalRole: normalizeRole(nextRole) || 'EMPLOYEE',
      entityId: payload.entityId !== undefined ? entity?.id || payload.entityId || '' : existing.entityId,
      entityName: payload.entityId !== undefined ? entity?.name || existing.entityName : existing.entityName,
      departmentId:
        payload.departmentId !== undefined ? dept?.id || payload.departmentId || '' : existing.departmentId,
      departmentName:
        payload.departmentId !== undefined ? dept?.name || existing.departmentName : existing.departmentName,
      jobTitle: payload.jobTitle !== undefined ? (payload.jobTitle || '').trim() : existing.jobTitle,
      isActive: nextActive,
      password: payload.password ? payload.password : existing.password,
      customPermissions,
      permissions: getEffectivePermissionsForRoleAndOverrides(nextRole, customPermissions),
      activeSessionsCount: !nextActive || payload.password ? 0 : existing.activeSessionsCount,
      updatedAt: new Date().toISOString(),
    };

    const nextUsers = [...users];
    nextUsers[idx] = updated;
    saveMockAccessUsers(nextUsers);
    return stripPassword(updated);
  }

  async toggleUserStatus(id: string, isActive: boolean): Promise<ManagedUserAccount> {
    return this.updateUser(id, { isActive });
  }

  async getPendingRegistrations(): Promise<PendingRegistrationRecord[]> {
    await sleep(import.meta.env.MODE === 'test' ? 0 : 30);
    return loadMockPendingRegistrations();
  }

  async approvePendingRegistration(
    userId: string,
    payload?: {
      role?: AssignableUserRole;
      entityId?: string | null;
      departmentId?: string | null;
      jobTitle?: string | null;
    }
  ): Promise<ManagedUserAccount> {
    await sleep(80);
    const pending = loadMockPendingRegistrations();
    const match = pending.find((p) => String(p.id) === String(userId));
    if (!match) {
      throw new Error('Pending registration request not found.');
    }

    const created = await this.createUser({
      name: match.name,
      email: match.email,
      password: 'Password123!',
      role: payload?.role || 'EMPLOYEE',
      entityId: payload?.entityId || 'entity-cgcc',
      departmentId: payload?.departmentId || null,
      jobTitle: payload?.jobTitle || 'Staff Member',
      isActive: true,
    });

    saveMockPendingRegistrations(pending.filter((p) => String(p.id) !== String(userId)));
    return created;
  }

  async rejectPendingRegistration(userId: string, reason: string): Promise<void> {
    await sleep(60);
    if (!reason || reason.trim().length < 3) {
      throw new Error('Please provide a brief rejection reason.');
    }
    const pending = loadMockPendingRegistrations();
    saveMockPendingRegistrations(pending.filter((p) => String(p.id) !== String(userId)));
  }

  async getInvitations(): Promise<WorkspaceInvitationRecord[]> {
    await sleep(import.meta.env.MODE === 'test' ? 0 : 30);
    return loadMockInvitations();
  }

  async createInvitation(payload: {
    email: string;
    role?: AssignableUserRole;
    entityId?: string | null;
    departmentId?: string | null;
    jobTitle?: string | null;
    expiresInHours?: number;
  }): Promise<WorkspaceInvitationRecord> {
    await sleep(70);
    const email = payload.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Please enter a valid work email address.');
    }
    const token = `inv_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
    const ttlHours = payload.expiresInHours ?? 72;
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://citadelhr.vercel.app';

    const record: WorkspaceInvitationRecord = {
      id: `inv-${Date.now()}`,
      email,
      role: payload.role || 'EMPLOYEE',
      entityId: payload.entityId || 'entity-cgcc',
      departmentId: payload.departmentId || null,
      jobTitle: payload.jobTitle || 'Staff Member',
      status: 'pending',
      inviteToken: token,
      inviteUrl: `${origin}/?mode=register&email=${encodeURIComponent(email)}&invite=${encodeURIComponent(token)}`,
      expiresAt,
      createdAt: new Date().toISOString(),
    };

    const existing = loadMockInvitations();
    saveMockInvitations([record, ...existing]);
    return record;
  }
}


