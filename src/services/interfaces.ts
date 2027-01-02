/**
 * Data Access Layer Interfaces
 * Citadel People Hub
 * 
 * These interfaces isolate view components from local demo storage or Laravel.
 */

import {
  Employee,
  EmployeeHierarchy,
  CitadelEntity,
  CitadelDepartment,
  LeaveRequest,
  LeaveBalanceRecord,
  LeaveCategoryRecord,
  HolidayRecord,
  TeamCalendarLeaveEvent,
  AttendanceRecord,
  ShiftRecord,
  OvertimeRecord,
  HrmSettingRecord,
  PayrollMonthlySummaryRow,
  WorkflowRequest,
  WorkflowActionRecord,
  WorkflowStatus,
  WorkflowActionType,
  AuditLogEntry,
  HubDocument,
  EmployeeDocumentInput,
  SystemNotification,
  OnboardingJourney,
  OnboardingTask,
  OnboardingChecklistTemplate,
  ExitRequest,
  ExitClearances,
  ExitInterviewDetails,
  RecruitmentRequisition,
  SalaryTemplate,
  EmployeeSalaryAssignment,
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
} from '../types';
import { AttendanceImportSnapshot, BiometricPunch, UnmatchedDeviceRecord } from '../features/attendance-import';

export interface CursorPage<T> {
  data: T[];
  hasMore: boolean;
  nextCursor: number | null;
  limit?: number;
  counts?: Record<string, number>;
  availableDates?: string[];
}

export interface BiometricImportBatchResult {
  totalRecords: number;
  matchedRecords: number;
  unmatchedRecords: number;
  duplicateRecords: number;
  storedPunchCount: number;
  unmatchedDeviceIds: UnmatchedDeviceRecord[];
  importedAt: string;
  fileName: string;
}

export interface IEmployeeRepository {
  getAll(filter?: { entityId?: string; departmentId?: string; search?: string }): Promise<Employee[]>;
  getDirectory?(filter?: { entityId?: string; departmentId?: string; search?: string }): Promise<Employee[]>;
  getById(id: string): Promise<Employee | null>;
  getHierarchy(id: string): Promise<EmployeeHierarchy | null>;
  getDirectoryHierarchy?(id: string): Promise<EmployeeHierarchy | null>;
  create(employee: Omit<Employee, 'id'>): Promise<Employee>;
  update(id: string, updates: Partial<Employee>): Promise<Employee>;
  delete(id: string): Promise<boolean>;
  uploadAvatar(employeeId: string, file: File): Promise<{ url: string }>;
}

export interface IOrganizationRepository {
  getEntities(): Promise<CitadelEntity[]>;
  getDepartments(entityId?: string): Promise<CitadelDepartment[]>;
  createDepartment(dept: Omit<CitadelDepartment, 'id'>): Promise<CitadelDepartment>;
  updateDepartment(id: string, updates: Partial<CitadelDepartment>): Promise<CitadelDepartment>;
  toggleDepartmentStatus(id: string, isActive: boolean): Promise<CitadelDepartment>;
  createEntity(entity: Omit<CitadelEntity, 'id'>): Promise<CitadelEntity>;
}

export interface ILeaveRepository {
  getAll(): Promise<LeaveRequest[]>;
  getPage?(filter?: {
    limit?: number;
    cursor?: number | null;
    status?: string;
    search?: string;
  }): Promise<CursorPage<LeaveRequest>>;
  getByEmployee(employeeId: string): Promise<LeaveRequest[]>;
  getCategories(): Promise<LeaveCategoryRecord[]>;
  createCategory?(payload: {
    name: string;
    code?: string;
    isPaid?: boolean;
    annualQuota: number;
    encashable: boolean;
    carryForwardLimit: number;
    description?: string;
  }): Promise<LeaveCategoryRecord>;
  updateCategory?(id: string | number, payload: Partial<{
    name: string;
    code: string;
    isPaid: boolean;
    annualQuota: number;
    encashable: boolean;
    carryForwardLimit: number;
    description: string;
  }>): Promise<LeaveCategoryRecord>;
  deleteCategory?(id: string | number): Promise<void>;
  getBalances(employeeId?: string): Promise<LeaveBalanceRecord[]>;
  getTeamCalendar(params?: { startDate?: string; endDate?: string }): Promise<TeamCalendarLeaveEvent[]>;
  submitRequest(request: Omit<LeaveRequest, 'id' | 'appliedDate' | 'status'>): Promise<LeaveRequest>;
  resubmitRequest?(requestId: string, payload: {
    leaveType?: string;
    startDate?: string;
    endDate?: string;
    totalDays?: number;
    reason?: string;
    relievingStaffId?: string | null;
    relievingStaffName?: string | null;
    handoverColleague?: string | null;
  }): Promise<LeaveRequest>;
  downloadAttachment?(requestId: string): Promise<Blob>;
  updateStatus(
    requestId: string,
    status: WorkflowStatus,
    actorName: string,
    comments?: string,
    options?: { overridePayrollLock?: boolean }
  ): Promise<LeaveRequest>;
}

export interface IAttendanceRepository {
  getTodaySummary(): Promise<any>;
  getRecentLogs(limit?: number): Promise<AttendanceRecord[]>;
  getRecentLogsPage?(filter?: {
    limit?: number;
    cursor?: number | null;
    date?: string;
    search?: string;
  }): Promise<CursorPage<AttendanceRecord>>;
  recordClockIn(employeeId: string, employeeName: string, staffId: string, entity: string, dept: string): Promise<AttendanceRecord>;
  recordClockOut(recordId: string): Promise<AttendanceRecord>;
  getBiometricPunchSnapshot?(employees: Employee[]): Promise<AttendanceImportSnapshot>;
  getBiometricImportStats?(): Promise<{
    punchCount: number;
    lastFileName: string | null;
    lastImportedAt: string | null;
  }>;
  importBiometricPunches?(fileName: string, punches: BiometricPunch[]): Promise<BiometricImportBatchResult>;
}

export interface IWorkflowRepository {
  getPendingWorkflows(role?: string, entityId?: string): Promise<WorkflowRequest[]>;
  executeAction(
    workflowId: string,
    action: WorkflowActionType,
    actorId: string,
    actorName: string,
    actorRole: string,
    comments: string
  ): Promise<WorkflowRequest>;
}

export interface IAuditRepository {
  getLogs(filter?: { module?: string; userId?: string; limit?: number }): Promise<AuditLogEntry[]>;
  getLogsPage?(filter?: { module?: string; userId?: string; limit?: number; cursor?: number | null }): Promise<CursorPage<AuditLogEntry>>;
  logAction(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<void | AuditLogEntry>;
}

export interface IDocumentRepository {
  getAll(filter?: { category?: string; accessLevel?: string }): Promise<HubDocument[]>;
  uploadDocument(doc: Omit<HubDocument, 'id' | 'uploadedDate'>, file?: File): Promise<HubDocument>;
  getEmployeeDocuments(employeeId: string, filter?: { category?: string }): Promise<HubDocument[]>;
  uploadEmployeeDocument(employeeId: string, doc: EmployeeDocumentInput, file: File): Promise<HubDocument>;
  replaceEmployeeDocument(employeeId: string, documentId: string, doc: EmployeeDocumentInput, file: File): Promise<HubDocument>;
  deleteEmployeeDocument(employeeId: string, documentId: string): Promise<void>;
  downloadEmployeeDocument(employeeId: string, documentId: string): Promise<Blob>;
}

export interface INotificationRepository {
  getAll(): Promise<SystemNotification[]>;
  markAsRead(id: string): Promise<void>;
  markAllAsRead(): Promise<void>;
}

export interface ITalentRepository {
  getOnboardingJourneys(): Promise<OnboardingJourney[]>;
  toggleTaskCompletion(journeyId: string, taskId: string, isCompleted: boolean, version?: number): Promise<OnboardingJourney>;
  createOnboardingTask?(journeyId: string, task: Omit<OnboardingTask, 'id' | 'isCompleted'>, version?: number): Promise<OnboardingJourney>;
  reorderOnboardingTasks?(journeyId: string, taskIds: string[], version?: number): Promise<OnboardingJourney>;
  sendTaskReminder?(journeyId: string, taskId: string): Promise<OnboardingJourney | boolean>;
  sendBulkTaskReminders?(journeyId: string): Promise<{ remindedCount: number; journey: OnboardingJourney }>;
  completeOnboardingJourney?(journeyId: string, version?: number): Promise<OnboardingJourney>;
  decideProbation?(
    journeyId: string,
    payload: {
      decision: 'CONFIRM' | 'EXTEND' | 'REJECT';
      notes: string;
      confirmationDate?: string;
      extensionMonths?: number;
      extendDays?: number;
      version?: number;
    }
  ): Promise<OnboardingJourney>;
  toggleDocumentSubmission?(journeyId: string, docId: string, isSubmitted: boolean, version?: number): Promise<OnboardingJourney>;
  toggleOrientationItem?(journeyId: string, itemId: string, isCompleted: boolean, version?: number): Promise<OnboardingJourney>;
  getRequisitions(): Promise<RecruitmentRequisition[]>;
  createRequisition?(requisition: RecruitmentRequisition): Promise<RecruitmentRequisition>;
  updateRequisitionStatus?(id: string, status: RecruitmentRequisition['status']): Promise<RecruitmentRequisition>;
  createOnboardingJourney?(journey: OnboardingJourney): Promise<OnboardingJourney>;
  getChecklistTemplates?(): Promise<OnboardingChecklistTemplate[]>;
  createChecklistTemplate?(template: OnboardingChecklistTemplate): Promise<OnboardingChecklistTemplate>;
  updateChecklistTemplate?(id: string, template: OnboardingChecklistTemplate, version?: number): Promise<OnboardingChecklistTemplate>;
}

export interface IPayrollRepository {
  // Salary Templates
  getSalaryTemplates(): Promise<SalaryTemplate[]>;
  createSalaryTemplate(template: Omit<SalaryTemplate, 'id' | 'created_at' | 'updated_at'>): Promise<SalaryTemplate>;

  // Employee Assignments
  getAssignments(): Promise<EmployeeSalaryAssignment[]>;
  assignSalaryTemplate(assignment: {
    employee_id: string;
    salary_template_id: string;
    effective_date: string;
    override_basic_salary?: number | null;
    custom_allowances?: any[];
    custom_deductions?: any[];
    notes?: string;
  }): Promise<EmployeeSalaryAssignment>;

  // Payroll Runs
  getPayrollRuns(): Promise<PayrollRun[]>;
  getPayrollRun(id: string): Promise<PayrollRun>;
  generatePayrollRun(data: {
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
  }): Promise<PayrollRun>;
  updatePayrollRunItem?(
    runId: string,
    itemId: string,
    payload: import('../types/payroll').UpdatePayrollRunItemPayload
  ): Promise<{ item: PayrollItem; run?: PayrollRun }>;
  addPayrollRunItem?(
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
  ): Promise<{ item: PayrollItem; run?: PayrollRun }>;
  removePayrollRunItem?(runId: string, itemId: string): Promise<{ run?: PayrollRun }>;
  updatePayrollRun?(id: string, data: {
    title?: string;
    period_label?: string;
    period_start?: string;
    period_end?: string;
    pay_date?: string;
    notes?: string;
  }): Promise<PayrollRun>;
  deletePayrollRun?(id: string): Promise<void>;
  submitPayrollRun?(id: string): Promise<PayrollRun>;
  approvePayrollRun?(id: string): Promise<PayrollRun>;
  rejectPayrollRun?(id: string, reason: string): Promise<PayrollRun>;
  createAdjustmentRun?(
    id: string,
    payload: {
      reason: string;
      pay_date?: string;
      adjustments: Array<{
        employee_id: number | string;
        basic_salary?: number;
        allowance_total?: number;
        bonus_total?: number;
        overtime_amount?: number;
        tax_deduction?: number;
        provident_fund_deduction?: number;
        other_deduction?: number;
      }>;
    }
  ): Promise<PayrollRun>;
  finalizePayrollRun(id: string, options?: { allowUnverifiedRuleException?: boolean; exceptionReason?: string }): Promise<PayrollRun>;

  // Payslips
  getPayslips(filter?: { employee_id?: string; payroll_run_id?: string }): Promise<PayrollItem[]>;
  getPayslip(id: string): Promise<PayrollItem>;
  markPayslipPaid(id: string, paymentMethod?: string): Promise<PayrollItem>;

  // Loans
  getLoans(filter?: { employee_id?: string; status?: string }): Promise<EmployeeLoan[]>;
  createLoan(loan: {
    employee_id: string;
    loan_type: string;
    principal_amount: number;
    interest_rate?: number;
    monthly_installment: number;
    total_installments: number;
    disbursed_at?: string;
    first_installment_date?: string;
    notes?: string;
  }): Promise<EmployeeLoan>;
  approveLoan(id: string, step?: 'supervisor' | 'final', remarks?: string): Promise<EmployeeLoan>;
  settleLoan?(id: string, payload?: { settlement_reference?: string; remarks?: string }): Promise<EmployeeLoan>;

  // Deductions
  getDeductions(filter?: { employee_id?: string }): Promise<EmployeeDeduction[]>;
  createDeduction(deduction: {
    employee_id: string;
    title: string;
    deduction_type: string;
    amount: number;
    is_percentage?: boolean;
    start_date: string;
    end_date?: string | null;
    is_recurring?: boolean;
  }): Promise<EmployeeDeduction>;

  // Provident Funds
  getProvidentFunds(): Promise<EmployeeProvidentFund[]>;
  createProvidentFund(data: {
    employee_id: string;
    employee_rate?: number;
    employer_rate?: number;
    opening_balance?: number;
    status?: 'active' | 'inactive';
  }): Promise<EmployeeProvidentFund>;

  // Bonuses
  getBonuses?(filter?: { employee_id?: string }): Promise<any[]>;
  createBonus?(data: {
    employee_id: string;
    bonus_name: string;
    amount: number;
    bonus_date: string;
    remarks?: string;
  }): Promise<any>;
  deleteBonus?(id: string): Promise<void>;
  getMonthlySummary?(params?: {
    month?: string;
    period_start?: string;
    period_end?: string;
    employee_id?: string;
    entity_id?: string;
    department_id?: string;
  }): Promise<PayrollMonthlySummaryRow[]>;
}

export interface IShiftRepository {
  getAll(includeInactive?: boolean): Promise<ShiftRecord[]>;
  create(payload: Omit<ShiftRecord, 'id' | 'isActive' | 'employeesCount' | 'totalHours'> & { totalHours?: number }): Promise<ShiftRecord>;
  update(id: string, payload: Partial<ShiftRecord>): Promise<ShiftRecord>;
  delete(id: string): Promise<void>;
}

export interface IOvertimeRepository {
  getAll(filter?: { employeeId?: string; status?: string; month?: string }): Promise<OvertimeRecord[]>;
  create(payload: { employeeId: string; date: string; hours: number; rate: number; currency?: string; notes?: string; status?: string }): Promise<OvertimeRecord>;
  update(id: string, payload: Partial<OvertimeRecord>): Promise<OvertimeRecord>;
  delete(id: string): Promise<void>;
}

export interface IHolidayRepository {
  getAll(filter?: { year?: number; month?: number; region?: string; approvedOnly?: boolean }): Promise<HolidayRecord[]>;
  create(payload: { title?: string; fromDate: string; toDate: string; note?: string; recurring?: boolean; region?: string }): Promise<HolidayRecord>;
  update(id: string, payload: Partial<HolidayRecord>): Promise<HolidayRecord>;
  approve(id: string): Promise<HolidayRecord>;
  delete(id: string): Promise<void>;
}

export interface IHrmSettingRepository {
  get(): Promise<HrmSettingRecord>;
  save(payload: HrmSettingRecord): Promise<HrmSettingRecord>;
}

export interface IClassificationRepository {
  getJobTitles(activeOnly?: boolean): Promise<import('../types').JobTitle[]>;
  createJobTitle(title: Partial<import('../types').JobTitle>): Promise<import('../types').JobTitle>;
  getPayGrades(activeOnly?: boolean): Promise<import('../types').PayGrade[]>;
  createPayGrade(grade: Partial<import('../types').PayGrade>): Promise<import('../types').PayGrade>;
}

export interface ITimesheetRepository {
  getTimesheets(filter?: { employeeId?: number; status?: string }): Promise<import('../types').Timesheet[]>;
  getTimesheetsPage?(filter?: {
    employeeId?: number;
    status?: string;
    limit?: number;
    cursor?: number | null;
  }): Promise<CursorPage<import('../types').Timesheet>>;
  getTimesheet(id: number): Promise<import('../types').Timesheet>;
  saveDraftTimesheet(data: {
    employeeId: number;
    periodStart: string;
    periodEnd: string;
    items: import('../types').TimesheetItem[];
  }): Promise<import('../types').Timesheet>;
  submitTimesheet(id: number): Promise<import('../types').Timesheet>;
  approveTimesheet(id: number, comments?: string): Promise<import('../types').Timesheet>;
  rejectTimesheet(id: number, comments: string): Promise<import('../types').Timesheet>;
  resetTimesheet(id: number): Promise<import('../types').Timesheet>;
}

export interface IPerformanceRepository {
  getKpis(jobTitleId?: number): Promise<import('../types').Kpi[]>;
  createKpi(kpi: Partial<import('../types').Kpi>): Promise<import('../types').Kpi>;
  updateKpi(id: number, kpi: Partial<import('../types').Kpi>): Promise<import('../types').Kpi>;
  deleteKpi(id: number): Promise<void>;
  getReviews(filter?: { employeeId?: number; status?: string }): Promise<import('../types').PerformanceReview[]>;
  getReview(id: number): Promise<import('../types').PerformanceReview>;
  createReview(data: Partial<import('../types').PerformanceReview>): Promise<import('../types').PerformanceReview>;
  evaluateReview(
    id: number,
    data: {
      ratings: import('../types').ReviewRating[];
      reviewerComments?: string;
      employeeComments?: string;
      version?: number;
    }
  ): Promise<import('../types').PerformanceReview>;
  submitSelfReflection?(
    id: number,
    data: {
      employeeComments: string;
      submit?: boolean;
      version?: number;
    }
  ): Promise<import('../types').PerformanceReview>;
  approveReview(id: number, version?: number): Promise<import('../types').PerformanceReview>;
  returnForCalibration?(
    id: number,
    data: { reason: string; version?: number }
  ): Promise<import('../types').PerformanceReview>;
  recommendAction?(
    id: number,
    data: { eventType: string; notes: string }
  ): Promise<any>;
}

export interface IOffboardingRepository {
  getAll(): Promise<ExitRequest[]>;
  create(payload: {
    employeeId: string;
    resignationDate: string;
    proposedLastDay: string;
    reason: string;
    managerId?: string;
  }): Promise<ExitRequest>;
  endorseByManager(id: string, payload?: { comments?: string; version?: number }): Promise<ExitRequest>;
  verifyNotice(id: string, payload?: { noticeCompliant?: boolean; contractNotes?: string; version?: number }): Promise<ExitRequest>;
  scheduleInterview(id: string, payload: ExitInterviewDetails & { version?: number }): Promise<ExitRequest>;
  updateClearance(
    id: string,
    department: keyof ExitClearances,
    cleared: boolean,
    payload?: { note?: string; version?: number }
  ): Promise<ExitRequest>;
  finalize(id: string, payload?: { settlementNotes?: string; version?: number }): Promise<ExitRequest>;
}

export interface IRecruitmentPipelineRepository {
  getVacancies(filter?: { activeOnly?: boolean; departmentId?: number }): Promise<import('../types').JobVacancy[]>;
  createVacancy(data: Partial<import('../types').JobVacancy>): Promise<import('../types').JobVacancy>;
  getCandidates(filter?: { vacancyId?: number; status?: string }): Promise<import('../types').Candidate[]>;
  createCandidate(data: Partial<import('../types').Candidate>): Promise<import('../types').Candidate>;
  updateCandidateStatus(id: number, status: string, notes?: string): Promise<import('../types').Candidate>;
  scheduleInterview(candidateId: number, data: Partial<import('../types').CandidateInterview>): Promise<import('../types').CandidateInterview>;
  updateInterviewResult(interviewId: number, result: 'Passed' | 'Failed', notes?: string): Promise<import('../types').CandidateInterview>;
}

export interface ITrainingRepository {
  getCourses(activeOnly?: boolean): Promise<import('../types').TrainingCourse[]>;
  createCourse(data: Partial<import('../types').TrainingCourse>): Promise<import('../types').TrainingCourse>;
  updateCourse?(id: number, data: Partial<import('../types').TrainingCourse>): Promise<import('../types').TrainingCourse>;
  getSessions(filter?: { courseId?: number; status?: string }): Promise<import('../types').TrainingSession[]>;
  createSession(data: Partial<import('../types').TrainingSession>): Promise<import('../types').TrainingSession>;
  updateSession?(id: number, data: Partial<import('../types').TrainingSession>): Promise<import('../types').TrainingSession>;
  deleteSession?(id: number): Promise<void>;
  enrollEmployee(sessionId: number, employeeId: number): Promise<import('../types').EmployeeTraining>;
  updateEmployeeTraining(enrollmentId: number, data: Partial<import('../types').EmployeeTraining>): Promise<import('../types').EmployeeTraining>;
}

export interface IReportRepository {
  getWorkforceReport(): Promise<import('../types').WorkforceReport>;
  getLeaveReport(year?: number): Promise<import('../types').LeaveReport>;
  getAttendanceReport(params?: { startDate?: string; endDate?: string }): Promise<import('../types').AttendanceReport>;
  getRecruitmentReport(): Promise<import('../types').RecruitmentReport>;
}

export interface IClaimRepository {
  getClaimEvents(activeOnly?: boolean): Promise<import('../types').ClaimEvent[]>;
  createClaimEvent(data: Partial<import('../types').ClaimEvent>): Promise<import('../types').ClaimEvent>;
  getExpenseTypes(activeOnly?: boolean): Promise<import('../types').ExpenseType[]>;
  createExpenseType(data: Partial<import('../types').ExpenseType>): Promise<import('../types').ExpenseType>;
  getClaims(filter?: { employeeId?: string | number; status?: string; search?: string }): Promise<import('../types').ClaimRequest[]>;
  getClaim(id: string | number): Promise<import('../types').ClaimRequest>;
  createClaim(data: import('../types').CreateClaimRequestInput): Promise<import('../types').ClaimRequest>;
  addExpense(claimId: string | number, data: import('../types').CreateExpenseItemInput): Promise<import('../types').ClaimRequest>;
  deleteExpense(expenseId: string | number): Promise<import('../types').ClaimRequest>;
  performAction(claimId: string | number, action: import('../types').ClaimAction, reason?: string): Promise<import('../types').ClaimRequest>;
}

export interface IAccessControlRepository {
  getMetadata(): Promise<import('../types').AccessControlMetadata>;
  getUsers(filter?: {
    search?: string;
    role?: string;
    status?: string;
    entityId?: string;
  }): Promise<import('../types').ManagedUserAccount[]>;
  createUser(payload: import('../types').CreateManagedUserPayload): Promise<import('../types').ManagedUserAccount>;
  updateUser(id: string, payload: import('../types').UpdateManagedUserPayload): Promise<import('../types').ManagedUserAccount>;
  toggleUserStatus(id: string, isActive: boolean): Promise<import('../types').ManagedUserAccount>;
  getPendingRegistrations(): Promise<import('../types').PendingRegistrationRecord[]>;
  approvePendingRegistration(
    userId: string,
    payload?: {
      role?: import('../types').AssignableUserRole;
      entityId?: string | null;
      departmentId?: string | null;
      jobTitle?: string | null;
    }
  ): Promise<import('../types').ManagedUserAccount>;
  rejectPendingRegistration(userId: string, reason: string): Promise<void>;
  getInvitations(): Promise<import('../types').WorkspaceInvitationRecord[]>;
  createInvitation(payload: {
    email: string;
    role?: import('../types').AssignableUserRole;
    entityId?: string | null;
    departmentId?: string | null;
    jobTitle?: string | null;
    expiresInHours?: number;
  }): Promise<import('../types').WorkspaceInvitationRecord>;
}


