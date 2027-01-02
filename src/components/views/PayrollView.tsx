import React, { useState, useEffect, useMemo } from 'react';
import {
  Banknote,
  Plus,
  Calendar,
  DollarSign,
  TrendingUp,
  CreditCard,
  Users,
  ShieldCheck,
  CheckCircle2,
  Clock,
  AlertCircle,
  Search,
  Filter,
  Download,
  Upload,
  FileSpreadsheet,
  Sparkles,
  AlertTriangle,
  ChevronRight,
  ArrowRight,
  X,
  Building,
  Briefcase,
  HelpCircle,
  Check,
  Eye,
  RefreshCw,
  Edit2,
  Trash2,
  Sliders,
  Printer,
  FileText,
} from 'lucide-react';
import {
  calculateEstimatedGross,
  calculateNigerianStatutoryDeductions,
  buildBankDisbursementCsv,
  validateStatutoryRates,
  formatNaira,
  type StatutoryRateSettings,
} from '../../domain/payroll/statutoryCalculator';
import {
  buildCitadelWorksheetRows,
  CITADEL_PROFILE_SPLITS,
  computeCitadelPayrollSummary,
  exportCitadelPayrollXlsx,
  parseCitadelPayrollFile,
  recalculateCitadelPayrollRow,
  type CitadelPayrollRow,
  type CitadelTemplateProfile,
} from '../../domain/payroll/citadelWorkbook';
import {
  loadStatutoryRates,
  persistStatutoryRatesToServer,
  syncStatutoryRatesFromServer,
  resetStatutoryRates,
  lookupStaffBankDetails,
  fetchTaxRuleVerificationStatus,
  verifyTaxRuleOnServer,
  type TaxRuleVerificationRecord,
} from '../../services/payrollStorage';
import { isLaravelApiConfigured } from '../../services/laravelClient';
import { CitadelPayrollScheduleModal } from '../payroll/CitadelPayrollScheduleModal';
import {
  payrollRepository,
  employeeRepository,
  auditRepository,
} from '../../services';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import {
  SalaryTemplate,
  EmployeeSalaryAssignment,
  PayrollRun,
  PayrollItem,
  PayrollMonthlySummaryRow,
  EmployeeLoan,
  EmployeeDeduction,
  EmployeeProvidentFund,
  Employee,
} from '../../types';
import { ChevronStepper, StepItem } from '../common/ChevronStepper';
import { StatusPill } from '../common/StatusPill';
import { calculatePayrollDraftSummary, resolveEmployeeBankDetails } from '../../utils/hrisHelpers';
import { getPayrollUiPermissions, type PayrollTabKey } from '../../utils/hrisAuditHelpers';

export const PayrollView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();

  const payrollPerms = useMemo(() => getPayrollUiPermissions(currentUser), [currentUser]);

  // Active Tab (self-service lands on Payslips tab; HR lands on Pay Runs)
  type TabKey = PayrollTabKey;
  const effectiveDefaultTab: TabKey = payrollPerms.defaultTab;
  const renderedTabs = useMemo<TabKey[]>(
    () =>
      payrollPerms.canManagePayroll
        ? ['runs', 'payslips', 'worksheet', 'structures', 'assignments', 'loans', 'deductions']
        : ['payslips', 'loans'],
    [payrollPerms.canManagePayroll]
  );
  const [activeTab, setActiveTab] = useState<TabKey>(() => effectiveDefaultTab);

  useEffect(() => {
    setActiveTab((prev) => (renderedTabs.includes(prev) ? prev : effectiveDefaultTab));
  }, [renderedTabs, effectiveDefaultTab]);

  // Core Data States
  const [loading, setLoading] = useState(true);
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [payslips, setPayslips] = useState<PayrollItem[]>([]);
  const [templates, setTemplates] = useState<SalaryTemplate[]>([]);
  const [assignments, setAssignments] = useState<EmployeeSalaryAssignment[]>([]);
  const [loans, setLoans] = useState<EmployeeLoan[]>([]);
  const [deductions, setDeductions] = useState<EmployeeDeduction[]>([]);
  const [providentFunds, setProvidentFunds] = useState<EmployeeProvidentFund[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<PayrollMonthlySummaryRow[]>([]);
  const [summaryMonth, setSummaryMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [selectedRun, setSelectedRun] = useState<PayrollRun | null>(null);
  const [runPayslips, setRunPayslips] = useState<PayrollItem[]>([]);
  const [loadingRunPayslips, setLoadingRunPayslips] = useState(false);

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('all');

  // Modals
  const [isPayRunModalOpen, setIsPayRunModalOpen] = useState(false);
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [isAssignmentModalOpen, setIsAssignmentModalOpen] = useState(false);
  const [isLoanModalOpen, setIsLoanModalOpen] = useState(false);
  const [bonuses, setBonuses] = useState<any[]>([]);
  const [isDeductionModalOpen, setIsDeductionModalOpen] = useState(false);
  const [isBonusModalOpen, setIsBonusModalOpen] = useState(false);
  const [deductionForm, setDeductionForm] = useState({
    employee_id: '',
    title: '',
    deduction_type: 'other',
    amount: 5000,
    is_percentage: false,
    start_date: new Date().toISOString().split('T')[0],
    end_date: '',
    is_recurring: true,
  });
  const [bonusForm, setBonusForm] = useState({
    employee_id: '',
    bonus_name: '',
    amount: 25000,
    bonus_date: new Date().toISOString().split('T')[0],
    remarks: '',
  });
  const [actionSuccessMessage, setActionSuccessMessage] = useState<string | null>(null);
  const [actionErrorMessage, setActionErrorMessage] = useState<string | null>(null);
  const [dataLoadError, setDataLoadError] = useState<string | null>(null);

  // Statutory Rate Settings (DB-backed via Laravel API when connected; local cache fallback offline)
  const [statutoryRates, setStatutoryRates] = useState<StatutoryRateSettings>(() => loadStatutoryRates());
  const [isStatutoryModalOpen, setIsStatutoryModalOpen] = useState(false);
  const [statutoryDraft, setStatutoryDraft] = useState<StatutoryRateSettings>(() => loadStatutoryRates());
  const [statutoryErrors, setStatutoryErrors] = useState<string[]>([]);

  useEffect(() => {
    if (!isLaravelApiConfigured()) {
      return;
    }
    let active = true;
    syncStatutoryRatesFromServer()
      .then((serverRates) => {
        if (!active) return;
        setStatutoryRates(serverRates);
        setStatutoryDraft((prev) => (isStatutoryModalOpen ? prev : serverRates));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Pay Run Edit & Delete Confirmation Modals
  const [editingRun, setEditingRun] = useState<PayrollRun | null>(null);
  const [editRunForm, setEditRunForm] = useState({
    title: '',
    period_start: '',
    period_end: '',
    pay_date: '',
  });
  const [editRunError, setEditRunError] = useState<string | null>(null);
  const [deletingRun, setDeletingRun] = useState<PayrollRun | null>(null);
  const [isDeletingRun, setIsDeletingRun] = useState(false);

  // Payslip Detail Viewer & Bank Disbursement Filter
  const [viewingPayslip, setViewingPayslip] = useState<PayrollItem | null>(null);
  const [selectedPayslipRunId, setSelectedPayslipRunId] = useState<string>('all');

  // Inline form validation errors
  const [structureFormError, setStructureFormError] = useState<string | null>(null);
  const [assignmentFormError, setAssignmentFormError] = useState<string | null>(null);
  const [loanFormError, setLoanFormError] = useState<string | null>(null);

  const showError = (msg: string) => {
    setActionErrorMessage(msg);
    setTimeout(() => setActionErrorMessage(null), 6000);
  };

  const [showStatutoryDetails, setShowStatutoryDetails] = useState(true);
  const [taxRuleVerification, setTaxRuleVerification] = useState<TaxRuleVerificationRecord | null>(null);
  const [verifyingTaxRule, setVerifyingTaxRule] = useState(false);

  useEffect(() => {
    if (!payrollPerms.canManagePayroll || !isLaravelApiConfigured()) return;
    let active = true;
    void fetchTaxRuleVerificationStatus('NG-PITA-2020').then((rec) => {
      if (active) setTaxRuleVerification(rec);
    });
    return () => {
      active = false;
    };
  }, [payrollPerms.canManagePayroll]);

  const buildDefaultWizardData = (monthIso?: string) => {
    const now = new Date();
    const [yStr, mStr] = (monthIso || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`).split('-');
    const y = Number(yStr) || now.getFullYear();
    const m = Number(mStr) || now.getMonth() + 1;
    const lastDay = new Date(y, m, 0).getDate();
    const monthLabel = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
    return {
      title: `${monthLabel} Monthly Payroll Run`,
      period_start: `${y}-${String(m).padStart(2, '0')}-01`,
      period_end: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
      pay_date: `${y}-${String(m).padStart(2, '0')}-${String(Math.min(28, lastDay)).padStart(2, '0')}`,
      days_in_month: lastDay,
      notes: 'Monthly payroll cycle using the approved Citadel payroll schedule.',
    };
  };

  // Stepper state for Pay Run Generation Wizard
  const [wizardStep, setWizardStep] = useState(1);
  const [wizardData, setWizardData] = useState(() => buildDefaultWizardData());
  const [wizardScopeMode, setWizardScopeMode] = useState<'all' | 'single'>('all');
  const [wizardSingleEmployeeId, setWizardSingleEmployeeId] = useState<string>('');
  const [wizardStaffSearch, setWizardStaffSearch] = useState<string>('');
  const [wizardExcludedIds, setWizardExcludedIds] = useState<string[]>([]);
  const [wizardCustomDaysWorked, setWizardCustomDaysWorked] = useState<Record<string, number>>({});

  // Structure Form State (default Citadel 40% Basic / 30% Housing / 30% Transport split on ₦300,000 Gross)
  const [structureGrossInput, setStructureGrossInput] = useState<number>(300000);
  const [structureForm, setStructureForm] = useState<{
    name: string;
    basic_salary: number;
    description: string;
    allowances: Array<{ name: string; amount: number; is_percentage?: boolean }>;
    deductions: Array<{ name: string; amount: number; is_percentage?: boolean }>;
  }>({
    name: '',
    basic_salary: 120000,
    description: '',
    allowances: [
      { name: 'Housing Allowance (30%)', amount: 90000 },
      { name: 'Transport Allowance (30%)', amount: 90000 },
    ],
    deductions: [
      { name: 'Employee Pension Contribution (8%)', amount: 8, is_percentage: true },
    ],
  });

  const applyCitadelGrossSplit = (monthlyGross: number) => {
    const cleanGross = Math.max(0, Math.round(monthlyGross * 100) / 100);
    const basic = Math.round(cleanGross * 0.4 * 100) / 100;
    const housing = Math.round(cleanGross * 0.3 * 100) / 100;
    const transport = Math.round((cleanGross - basic - housing) * 100) / 100;
    setStructureGrossInput(cleanGross);
    setStructureForm((prev) => ({
      ...prev,
      basic_salary: basic,
      allowances: [
        { name: 'Housing Allowance (30%)', amount: housing },
        { name: 'Transport Allowance (30%)', amount: transport },
      ],
      deductions: [{ name: 'Employee Pension Contribution (8%)', amount: 8, is_percentage: true }],
    }));
  };

  // Assignment Form State
  const [assignmentForm, setAssignmentForm] = useState({
    employee_id: '',
    salary_template_id: '',
    effective_date: new Date().toISOString().split('T')[0],
    override_basic_salary: '',
    notes: '',
  });

  // Loan Form State
  const [loanForm, setLoanForm] = useState({
    employee_id: '',
    loan_type: 'Staff Personal Advance',
    principal_amount: 200000,
    interest_rate: 0,
    total_installments: 10,
    monthly_installment: 20000,
    first_installment_date: new Date().toISOString().split('T')[0],
    notes: '',
  });

  // Official Citadel Multi-Entity Payroll Workbook State (Summary + 31-Col Payroll Sheet)
  const [worksheetProfile, setWorksheetProfile] = useState<CitadelTemplateProfile>('CSOG');
  const [worksheetData, setWorksheetData] = useState<CitadelPayrollRow[]>([]);
  const [worksheetFilename, setWorksheetFilename] = useState<string | null>(null);
  const [worksheetWarnings, setWorksheetWarnings] = useState<string[]>([]);
  const [uploadedWorksheetFile, setUploadedWorksheetFile] = useState<File | null>(null);
  const [isCommittingWorksheet, setIsCommittingWorksheet] = useState(false);

  const worksheetSummary = useMemo(
    () => computeCitadelPayrollSummary(worksheetData),
    [worksheetData]
  );

  // Load payroll data scoped to user permissions (prevents 403 calls for self-service staff)
  const loadData = async () => {
    setLoading(true);
    try {
      const toArr = (val: any) => {
        if (Array.isArray(val)) return val;
        if (val && Array.isArray(val.data)) return val.data;
        if (val && val.data && Array.isArray(val.data.data)) return val.data.data;
        return [];
      };

      if (payrollPerms.canManagePayroll) {
        const [rList, pList, tList, aList, lList, dList, pfList, empList, summaryRes, bonusRes] = await Promise.allSettled([
          payrollRepository.getPayrollRuns(),
          payrollRepository.getPayslips(),
          payrollRepository.getSalaryTemplates(),
          payrollRepository.getAssignments(),
          payrollRepository.getLoans(),
          payrollRepository.getDeductions(),
          payrollRepository.getProvidentFunds(),
          employeeRepository.getAll(),
          payrollRepository.getMonthlySummary
            ? payrollRepository.getMonthlySummary({ month: summaryMonth })
            : Promise.resolve([]),
          payrollRepository.getBonuses ? payrollRepository.getBonuses() : Promise.resolve([]),
        ]);

        const failed = [rList, pList, tList, aList, lList, dList, pfList, empList]
          .filter((r) => r.status === 'rejected')
          .map((r) => (r as PromiseRejectedResult).reason?.message || 'Unknown error');

        if (rList.status === 'fulfilled') setRuns(toArr(rList.value));
        if (pList.status === 'fulfilled') setPayslips(toArr(pList.value));
        if (tList.status === 'fulfilled') setTemplates(toArr(tList.value));
        if (aList.status === 'fulfilled') setAssignments(toArr(aList.value));
        if (lList.status === 'fulfilled') setLoans(toArr(lList.value));
        if (dList.status === 'fulfilled') setDeductions(toArr(dList.value));
        if (pfList.status === 'fulfilled') setProvidentFunds(toArr(pfList.value));
        if (empList.status === 'fulfilled') setEmployees(toArr(empList.value));
        if (summaryRes.status === 'fulfilled') setMonthlySummary(toArr(summaryRes.value));
        if (bonusRes.status === 'fulfilled') setBonuses(toArr(bonusRes.value));
        if (failed.length > 0) setDataLoadError(failed.join('; '));
        else setDataLoadError(null);
      } else {
        const [pList, lList, empList] = await Promise.allSettled([
          payrollRepository.getPayslips(),
          payrollRepository.getLoans(),
          employeeRepository.getAll(),
        ]);
        const actorId = String(currentUser.employeeId || currentUser.id || '');
        const staffId = currentUser.staffId;
        const failed: string[] = [];
        if (pList.status === 'fulfilled') {
          const allPayslips = toArr(pList.value) as PayrollItem[];
          setPayslips(
            allPayslips.filter(
              (item) =>
                String(item.employee_id) === actorId ||
                (staffId && item.employee?.staff_id === staffId)
            )
          );
        } else {
          failed.push((pList as PromiseRejectedResult).reason?.message || 'Failed to load payslips');
        }
        if (lList.status === 'fulfilled') {
          const allLoans = toArr(lList.value) as EmployeeLoan[];
          setLoans(
            allLoans.filter(
              (loan) =>
                String(loan.employee_id) === actorId ||
                (staffId && loan.employee?.staff_id === staffId)
            )
          );
        } else {
          failed.push((lList as PromiseRejectedResult).reason?.message || 'Failed to load loans');
        }
        if (empList.status === 'fulfilled') setEmployees(toArr(empList.value));
        else failed.push((empList as PromiseRejectedResult).reason?.message || 'Failed to load employees');
        setRuns([]);
        setTemplates([]);
        setAssignments([]);
        setDeductions([]);
        setProvidentFunds([]);
        if (failed.length > 0) setDataLoadError(failed.join('; '));
        else setDataLoadError(null);
      }
    } catch (err: any) {
      console.error('Error fetching payroll data:', err);
      setDataLoadError(err?.message || 'Failed to load payroll data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [payrollPerms.canManagePayroll, currentUser.id, currentUser.employeeId, currentUser.staffId]);

  useRealtimeTable('payroll_runs', () => {
    void loadData();
  });
  useRealtimeTable('payroll_items', () => {
    void loadData();
  });
  useRealtimeTable('employee_loans', () => {
    void loadData();
  });
  useRealtimeTable('salary_templates', () => {
    void loadData();
  });

  const showNotification = (msg: string) => {
    setActionSuccessMessage(msg);
    setTimeout(() => setActionSuccessMessage(null), 4000);
  };

  // Format currency
  const formatMoney = (amount?: number | null) => formatNaira(amount);

  // Enriched Monthly Preview rows & totals (Estimated Gross = Basic + Allowances + Overtime - Unpaid Leave Deduction)
  const previewModel = useMemo(() => {
    const rows = monthlySummary.map((row) => {
      const unpaidLeaveDays = Number((row as any).unpaidLeaveDays || 0);
      const calc = calculateEstimatedGross({
        basicSalary: Number(row.basicSalary || 0),
        allowances: Number(row.allowanceTotal || 0),
        approvedOvertimeAmount: Number(row.overtimeAmount || 0),
        unpaidLeaveDays,
        unpaidLeaveDeduction:
          typeof (row as any).unpaidLeaveDeduction === 'number'
            ? (row as any).unpaidLeaveDeduction
            : undefined,
        workingDaysPerMonth: statutoryRates.standardWorkingDaysPerMonth,
      });
      return {
        ...row,
        unpaidLeaveDeduction: calc.unpaidLeaveDeduction,
        computedEstimatedGross: calc.estimatedGross,
      };
    });

    const totals = rows.reduce(
      (acc, r) => ({
        basicSalary: acc.basicSalary + Number(r.basicSalary || 0),
        allowanceTotal: acc.allowanceTotal + Number(r.allowanceTotal || 0),
        attendanceDays: acc.attendanceDays + Number(r.attendanceDays || 0),
        workDurationHours: acc.workDurationHours + Number(r.workDurationHours || 0),
        leaveDays: acc.leaveDays + Number(r.leaveDays || 0),
        overtimeHours: acc.overtimeHours + Number(r.overtimeHours || 0),
        overtimeAmount: acc.overtimeAmount + Number(r.overtimeAmount || 0),
        unpaidLeaveDeduction: acc.unpaidLeaveDeduction + Number(r.unpaidLeaveDeduction || 0),
        estimatedGross: acc.estimatedGross + Number(r.computedEstimatedGross || 0),
      }),
      {
        basicSalary: 0,
        allowanceTotal: 0,
        attendanceDays: 0,
        workDurationHours: 0,
        leaveDays: 0,
        overtimeHours: 0,
        overtimeAmount: 0,
        unpaidLeaveDeduction: 0,
        estimatedGross: 0,
      }
    );

    return { rows, totals };
  }, [monthlySummary, statutoryRates.standardWorkingDaysPerMonth]);

  // Summary KPI Metrics
  const metrics = useMemo(() => {
    const totalGrossYtd = runs.reduce((acc, r) => acc + (Number(r.total_gross ?? r.gross_total) || 0), 0);
    const latestRun = runs[0];
    const latestNet = latestRun
      ? Number(latestRun.total_net ?? latestRun.net_total) || 0
      : 0;
    const activeLoans = loans.filter((l) => l.status === 'active' || l.status === 'approved');
    const totalLoanRemaining = activeLoans.reduce((acc, l) => acc + (Number(l.remaining_balance) || 0), 0);
    const pfReserve = providentFunds.reduce((acc, pf) => acc + (Number(pf.current_balance) || 0), 0);
    const uniqueAssignedIds = new Set(
      assignments.filter((a) => a.is_active !== false).map((a) => String(a.employee_id))
    );
    const assignedStaffCount = uniqueAssignedIds.size;
    const coveragePct =
      employees.length > 0 ? Math.min(100, Math.round((assignedStaffCount / employees.length) * 100)) : 0;

    return {
      totalGrossYtd,
      latestNet,
      structuresCount: templates.length,
      assignedStaffCount,
      coveragePct,
      activeLoansCount: activeLoans.length,
      totalLoanRemaining,
      pfReserve,
    };
  }, [runs, templates, assignments, loans, providentFunds, employees.length]);

  const wizardEligibleEmployees = useMemo(() => {
    const activeAssignedIds = new Set(
      assignments.filter((a) => a.is_active !== false).map((a) => String(a.employee_id))
    );
    return employees.filter((e) => activeAssignedIds.has(String(e.id)));
  }, [employees, assignments]);

  const wizardSelectedEmployees = useMemo(() => {
    if (wizardScopeMode === 'single') {
      const targetId = wizardSingleEmployeeId || wizardEligibleEmployees[0]?.id || '';
      return targetId ? wizardEligibleEmployees.filter((e) => String(e.id) === String(targetId)) : [];
    }
    const excluded = new Set(wizardExcludedIds.map(String));
    return wizardEligibleEmployees.filter((e) => !excluded.has(String(e.id)));
  }, [wizardEligibleEmployees, wizardExcludedIds, wizardScopeMode, wizardSingleEmployeeId]);

  const wizardSummary = useMemo(() => {
    const selectedIds =
      wizardScopeMode === 'single' || wizardExcludedIds.length > 0
        ? wizardSelectedEmployees.map((e) => String(e.id))
        : undefined;
    return calculatePayrollDraftSummary({
      employees,
      assignments,
      templates,
      loans,
      deductions,
      selectedEmployeeIds: selectedIds,
      daysInMonth: wizardData.days_in_month,
      customDaysWorked: wizardCustomDaysWorked,
    });
  }, [
    employees,
    wizardSelectedEmployees,
    wizardScopeMode,
    wizardExcludedIds.length,
    wizardData.days_in_month,
    wizardCustomDaysWorked,
    assignments,
    templates,
    loans,
    deductions,
  ]);

  // Stepper Items for Pay Run Modal
  const wizardSteps: StepItem[] = [
    { id: '1', title: 'Select Period', subtitle: 'Month & Days' },
    { id: '2', title: 'Details', subtitle: 'Staff & Days Worked' },
    { id: '3', title: 'Verify', subtitle: 'Preview Totals' },
    { id: '4', title: 'Finish', subtitle: 'Create Draft' },
  ];

  // Handle Pay Run Draft Generation
  const handleGeneratePayRun = async () => {
    try {
      const daysInMonth = Math.max(1, Math.min(31, Number(wizardData.days_in_month) || 30));
      const hasUnassignedActiveStaff =
        wizardEligibleEmployees.length > 0 && wizardEligibleEmployees.length < employees.length;
      const hasCustomSelection =
        (wizardScopeMode === 'single' || wizardExcludedIds.length > 0 || hasUnassignedActiveStaff) &&
        wizardEligibleEmployees.length > 0;
      const selectedEmployeeIds = hasCustomSelection
        ? wizardSelectedEmployees.map((e) => e.id)
        : undefined;

      if (hasCustomSelection && (!selectedEmployeeIds || selectedEmployeeIds.length === 0)) {
        showError('Please select at least one employee to include in this pay run.');
        return;
      }

      const employeeOverrides = Object.entries(wizardCustomDaysWorked)
        .filter(([empId, dw]) => {
          if (selectedEmployeeIds && !selectedEmployeeIds.map(String).includes(String(empId))) {
            return false;
          }
          return Number.isFinite(dw) && dw >= 0 && dw <= daysInMonth && dw !== daysInMonth;
        })
        .map(([empId, dw]) => ({
          employee_id: empId,
          days_in_month: daysInMonth,
          days_worked: Math.round(dw),
        }));

      const created = await payrollRepository.generatePayrollRun({
        title: wizardData.title,
        period_label: wizardData.title,
        pay_frequency: 'monthly',
        run_type: wizardScopeMode === 'single' ? 'off_cycle' : 'regular',
        calculation_mode: 'citadel_template',
        days_in_month: daysInMonth,
        period_start: wizardData.period_start,
        period_end: wizardData.period_end,
        pay_date: wizardData.pay_date,
        notes: wizardData.notes,
        ...(selectedEmployeeIds && selectedEmployeeIds.length > 0 ? { employee_ids: selectedEmployeeIds } : {}),
        ...(employeeOverrides.length > 0 ? { employee_overrides: employeeOverrides } : {}),
      } as any);

      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'GENERATE_PAY_RUN',
        recordAffectedId: created.id,
        recordAffectedTitle: `Pay Run ${created.run_number} (${created.title})`,
        severity: 'Info',
      });

      setIsPayRunModalOpen(false);
      setWizardStep(1);
      setWizardScopeMode('all');
      setWizardSingleEmployeeId('');
      setWizardStaffSearch('');
      setWizardExcludedIds([]);
      setWizardCustomDaysWorked({});
      showNotification(`Pay run ${created.run_number} draft created — opening the 18-column schedule so you can edit Days Worked, Leave Allowance, and ETR %.`);
      void loadData();
      void handleOpenRunBreakdown(created);
    } catch (err: any) {
      showError(`Failed to generate pay run: ${err?.message || 'Unknown error'}`);
    }
  };

  // Handle Pay Run Maker-Checker Submission (Draft -> Pending Approval)
  const handleSubmitRun = async (runId: string) => {
    if (!('submitPayrollRun' in payrollRepository) || typeof payrollRepository.submitPayrollRun !== 'function') {
      showError('Pay run submission is unavailable in this adapter.');
      return;
    }
    try {
      const submitted = await payrollRepository.submitPayrollRun(runId);
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'SUBMIT_PAY_RUN',
        recordAffectedId: submitted.id,
        recordAffectedTitle: `Submitted pay run ${submitted.run_number || submitted.id} for checker approval`,
        severity: 'Info',
      });
      showNotification(`Pay run ${submitted.run_number || submitted.id} submitted for independent Finance/HR approval.`);
      loadData();
    } catch (err: any) {
      showError(`Could not submit run: ${err?.message || 'Unknown error'}`);
      throw err;
    }
  };

  // Handle Pay Run Checker Approval (Pending Approval -> Approved; server blocks self-approval)
  const handleApproveRun = async (runId: string) => {
    if (!('approvePayrollRun' in payrollRepository) || typeof payrollRepository.approvePayrollRun !== 'function') {
      showError('Pay run approval is unavailable in this adapter.');
      return;
    }
    try {
      const approved = await payrollRepository.approvePayrollRun(runId);
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'APPROVE_PAY_RUN',
        recordAffectedId: approved.id,
        recordAffectedTitle: `Approved pay run ${approved.run_number || approved.id}`,
        severity: 'Info',
      });
      showNotification(`Pay run ${approved.run_number || approved.id} approved and ready for finalization.`);
      loadData();
    } catch (err: any) {
      showError(`Could not approve run: ${err?.message || 'Unknown error'}`);
      throw err;
    }
  };

  // Handle Pay Run Return to Draft (Pending Approval -> Draft)
  const handleRejectRun = async (runId: string, customReason?: string) => {
    if (!('rejectPayrollRun' in payrollRepository) || typeof payrollRepository.rejectPayrollRun !== 'function') {
      showError('Pay run rejection is unavailable in this adapter.');
      return;
    }
    try {
      const returned = await payrollRepository.rejectPayrollRun(
        runId,
        customReason || 'Returned for payroll verification before approval'
      );
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'REJECT_PAY_RUN',
        recordAffectedId: returned.id,
        recordAffectedTitle: `Returned pay run ${returned.run_number || returned.id} to draft`,
        severity: 'Warning',
      });
      if (selectedRun?.id === runId) {
        setSelectedRun((prev) => (prev ? { ...prev, ...returned } : prev));
      }
      showNotification(`Pay run ${returned.run_number || returned.id} returned to draft.`);
      loadData();
    } catch (err: any) {
      showError(`Could not return run to draft: ${err?.message || 'Unknown error'}`);
      throw err;
    }
  };

  // Handle Pay Run Finalization
  const handleFinalizeRun = async (runId: string) => {
    try {
      const finalized = await payrollRepository.finalizePayrollRun(runId);
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'FINALIZE_PAY_RUN',
        recordAffectedId: finalized.id,
        recordAffectedTitle: `Approved pay run ${finalized.run_number}`,
        severity: 'Info',
      });
      showNotification(`Pay run ${finalized.run_number} has been finalized and approved!`);
      loadData();
    } catch (err: any) {
      showError(`Could not finalize run: ${err?.message || 'Unknown error'}`);
      throw err;
    }
  };

  // Open Edit Pay Run Modal (Draft Runs Only)
  const handleOpenEditRun = (run: PayrollRun) => {
    setEditRunError(null);
    setEditingRun(run);
    setEditRunForm({
      title: run.title || run.period_label || '',
      period_start: run.period_start || '',
      period_end: run.period_end || '',
      pay_date: run.pay_date || '',
    });
  };

  // Save Edited Draft Pay Run
  const handleSaveEditRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRun) return;
    if (!editRunForm.title.trim()) {
      setEditRunError('Pay run title is required.');
      return;
    }
    if (!editRunForm.period_start || !editRunForm.period_end) {
      setEditRunError('Both period start and period end dates are required.');
      return;
    }
    if (editRunForm.period_end < editRunForm.period_start) {
      setEditRunError('Period end date must be on or after the period start date.');
      return;
    }
    try {
      if (!payrollRepository.updatePayrollRun) {
        throw new Error('Pay run editing is unavailable in this adapter.');
      }
      const updated = await payrollRepository.updatePayrollRun(editingRun.id, {
        title: editRunForm.title.trim(),
        period_label: editRunForm.title.trim(),
        period_start: editRunForm.period_start,
        period_end: editRunForm.period_end,
        pay_date: editRunForm.pay_date || undefined,
      });
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'UPDATE_PAY_RUN',
        recordAffectedId: updated.id,
        recordAffectedTitle: `Updated draft pay run ${updated.run_number}`,
        severity: 'Info',
      });
      setEditingRun(null);
      showNotification(`Draft pay run ${updated.run_number} updated.`);
      await loadData();
    } catch (err: any) {
      setEditRunError(err?.message || 'Unable to update pay run.');
    }
  };

  // Confirm & Delete Draft Pay Run
  const handleConfirmDeleteRun = async () => {
    if (!deletingRun) return;
    setIsDeletingRun(true);
    try {
      if (!payrollRepository.deletePayrollRun) {
        throw new Error('Pay run deletion is unavailable in this adapter.');
      }
      await payrollRepository.deletePayrollRun(deletingRun.id);
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'DELETE_PAY_RUN',
        recordAffectedId: deletingRun.id,
        recordAffectedTitle: `Deleted draft pay run ${deletingRun.run_number}`,
        severity: 'Warning',
      });
      const deletedCode = deletingRun.run_number || deletingRun.id;
      setDeletingRun(null);
      if (selectedRun?.id === deletingRun.id) setSelectedRun(null);
      showNotification(`Draft pay run ${deletedCode} permanently deleted.`);
      await loadData();
    } catch (err: any) {
      showError(err?.message || 'Unable to delete pay run.');
    } finally {
      setIsDeletingRun(false);
    }
  };

  // Save & Reset Editable Statutory Rates (DB-backed via Laravel API when connected)
  const handleSaveStatutoryRates = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs = validateStatutoryRates(statutoryDraft);
    if (errs.length > 0) {
      setStatutoryErrors(errs);
      return;
    }
    try {
      const saved = await persistStatutoryRatesToServer(statutoryDraft);
      setStatutoryRates(saved);
      setStatutoryErrors([]);
      setIsStatutoryModalOpen(false);
      showNotification('Statutory payroll tax rules saved (PAYE, Pension, NHF).');
    } catch (err: any) {
      setStatutoryErrors([err?.message || 'Unable to save statutory rates.']);
    }
  };

  const handleResetStatutoryRates = async () => {
    const defaults = resetStatutoryRates();
    try {
      await persistStatutoryRatesToServer(defaults);
      setStatutoryRates(defaults);
      setStatutoryDraft(defaults);
      setStatutoryErrors([]);
      showNotification('Statutory rates restored to standard Nigerian defaults.');
    } catch (err: any) {
      setStatutoryErrors([err?.message || 'Unable to reset statutory rates on server.']);
    }
  };

  // Export Bank Disbursement CSV for a Pay Run
  const handleExportBankDisbursementCsv = async (run: PayrollRun, itemsOverride?: PayrollItem[]) => {
    try {
      let items = itemsOverride;
      if (!items || items.length === 0) {
        const fetched = await payrollRepository.getPayslips({ payroll_run_id: run.id });
        items = Array.isArray(fetched) ? fetched : [];
      }
      if (items.length === 0) {
        showError(`No payslip rows available to export for ${run.run_number || run.id}.`);
        return;
      }

      const bankRows = items.map((item) => {
        const empName =
          item.employee?.full_name ||
          item.employee?.name ||
          `${item.employee?.first_name || ''} ${item.employee?.last_name || ''}`.trim() ||
          String(item.employee_id);
        const staffId = item.employee?.staff_id || String(item.employee_id);
        const resolved = resolveEmployeeBankDetails(item.employee, employees, String(item.employee_id));
        const fallbackDemo = !isLaravelApiConfigured() ? lookupStaffBankDetails(staffId) : null;
        const bankName = resolved.hasBankDetails
          ? resolved.bankName
          : fallbackDemo?.bankName || resolved.bankName;
        const accountNumber = resolved.hasBankDetails
          ? resolved.accountNumber
          : fallbackDemo?.accountNumber || resolved.accountNumber;
        const gross = Number(
          item.total_gross_with_leave ||
            item.gross_salary ||
            Number(item.basic_salary || 0) + Number(item.allowance_total || 0) + Number(item.bonus_total || 0) + Number(item.overtime_amount || 0)
        );
        const totalDed = Number(item.total_deduction ?? item.deduction_total ?? 0);
        const net = Number(item.net_salary ?? item.net_payable ?? Math.max(0, gross - totalDed));
        return {
          runNumber: run.run_number || `PR-${run.id}`,
          payDate: run.pay_date || run.period_end || new Date().toISOString().split('T')[0],
          staffId,
          employeeName: empName,
          department: item.employee?.department_name || 'Citadel Staff',
          bankName,
          accountNumber,
          grossPay: gross,
          totalDeductions: totalDed,
          netPay: net,
          narration: `${run.run_number || 'PAYROLL'} Salary — ${run.title || run.period_label || run.period_start}`,
        };
      });

      const csv = buildBankDisbursementCsv(bankRows);
      if (
        typeof window !== 'undefined' &&
        typeof window.Blob !== 'undefined' &&
        typeof window.URL?.createObjectURL === 'function'
      ) {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Citadel_Bank_Disbursement_${(run.run_number || run.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }

      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'EXPORT_BANK_DISBURSEMENT_CSV',
        recordAffectedId: run.id,
        recordAffectedTitle: `Bank Disbursement CSV (${run.run_number}, ${bankRows.length} staff)`,
        severity: 'Info',
      });

      showNotification(`Bank disbursement CSV exported for ${run.run_number} (${bankRows.length} staff).`);
    } catch (err: any) {
      showError(err?.message || 'Unable to export bank disbursement CSV.');
    }
  };

  // Refresh Monthly Overtime/Attendance/Leave Preview
  const handleRefreshMonthlySummary = async (monthValue = summaryMonth) => {
    if (!payrollPerms.canManagePayroll || !payrollRepository.getMonthlySummary) return;
    setLoadingSummary(true);
    try {
      const rows = await payrollRepository.getMonthlySummary({ month: monthValue });
      setMonthlySummary(Array.isArray(rows) ? rows : []);
    } catch (err: any) {
      showError(`Failed to load monthly summary: ${err?.message || 'Unknown error'}`);
    } finally {
      setLoadingSummary(false);
    }
  };

  // Open Run Breakdown Modal (Citadel 18-Column Editable Payroll Schedule)
  const handleOpenRunBreakdown = async (run: PayrollRun) => {
    setSelectedRun(run);
    setLoadingRunPayslips(true);
    try {
      const [detailedRun, fallbackItems] = await Promise.all([
        typeof payrollRepository.getPayrollRun === 'function'
          ? payrollRepository.getPayrollRun(run.id).catch(() => null)
          : Promise.resolve(null),
        payrollRepository.getPayslips({ payroll_run_id: run.id }).catch(() => []),
      ]);
      if (detailedRun) {
        setSelectedRun(detailedRun);
      }
      const items =
        Array.isArray(detailedRun?.items) && detailedRun.items.length > 0
          ? detailedRun.items
          : Array.isArray(fallbackItems)
            ? fallbackItems
            : [];
      setRunPayslips(items);
    } catch (err: any) {
      showError(`Failed to load run items: ${err?.message || 'Unknown error'}`);
      setRunPayslips([]);
    } finally {
      setLoadingRunPayslips(false);
    }
  };

  // Persist HR-edited Citadel Schedule row (days worked, leave allowance, ETR, voluntary pension, dev levy)
  const handleSaveScheduleItem = async (
    runId: string,
    itemId: string,
    payload: import('../../types/payroll').UpdatePayrollRunItemPayload
  ) => {
    if (!payrollRepository.updatePayrollRunItem) {
      throw new Error('Payroll schedule item editing is unavailable in this adapter.');
    }
    const res = await payrollRepository.updatePayrollRunItem(runId, itemId, payload);
    setRunPayslips((prev) => prev.map((it) => (it.id === itemId ? { ...it, ...res.item } : it)));
    if (res.run) {
      setSelectedRun((prev) => (prev && prev.id === runId ? { ...prev, ...res.run } : prev));
      setRuns((prev) => prev.map((r) => (r.id === runId ? { ...r, ...res.run } : r)));
    }
    return res;
  };

  // Add an eligible employee into a draft payroll run
  const handleAddScheduleEmployee = async (
    runId: string,
    payload: { employee_id: string; days_worked?: number; days_in_month?: number }
  ) => {
    if (!payrollRepository.addPayrollRunItem) {
      throw new Error('Adding employees to a draft run is unavailable in this adapter.');
    }
    const res = await payrollRepository.addPayrollRunItem(runId, payload);
    setRunPayslips((prev) => [...prev, res.item]);
    if (res.run) {
      setSelectedRun((prev) => (prev && prev.id === runId ? { ...prev, ...res.run } : prev));
      setRuns((prev) => prev.map((r) => (r.id === runId ? { ...r, ...res.run } : r)));
    }
    return res;
  };

  // Remove an employee from a draft payroll run
  const handleRemoveScheduleItem = async (runId: string, itemId: string) => {
    if (!payrollRepository.removePayrollRunItem) {
      throw new Error('Removing employees from a draft run is unavailable in this adapter.');
    }
    const res = await payrollRepository.removePayrollRunItem(runId, itemId);
    setRunPayslips((prev) => prev.filter((it) => it.id !== itemId));
    if (res.run) {
      setSelectedRun((prev) => (prev && prev.id === runId ? { ...prev, ...res.run } : prev));
      setRuns((prev) => prev.map((r) => (r.id === runId ? { ...r, ...res.run } : r)));
    }
    return res;
  };

  // Mark individual payroll item paid
  const handleMarkPayslipPaid = async (itemId: string) => {
    try {
      await payrollRepository.markPayslipPaid(itemId, 'bank_transfer');
      if (selectedRun) {
        const [refreshedRun, items] = await Promise.all([
          typeof payrollRepository.getPayrollRun === 'function'
            ? payrollRepository.getPayrollRun(selectedRun.id).catch(() => null)
            : Promise.resolve(null),
          payrollRepository.getPayslips({ payroll_run_id: selectedRun.id }),
        ]);
        if (refreshedRun) {
          setSelectedRun(refreshedRun);
        }
        setRunPayslips(Array.isArray(items) ? items : []);
      }
      showNotification('Payslip marked as paid.');
      loadData();
    } catch (err: any) {
      showError(`Could not mark payslip paid: ${err?.message || 'Unknown error'}`);
    }
  };

  // Early settlement of an active staff loan (e.g. direct payoff or offboarding clearance)
  const handleSettleLoan = async (loan: EmployeeLoan) => {
    if (!payrollRepository.settleLoan) {
      showError('Early loan settlement is unavailable in this adapter.');
      return;
    }
    try {
      const settled = await payrollRepository.settleLoan(loan.id, {
        remarks: `Settled by ${currentUser?.name || 'HR/Finance'}`,
      });
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'SETTLE_LOAN',
        recordAffectedId: settled.id,
        recordAffectedTitle: `Settled Loan ${settled.loan_number || settled.id}`,
        severity: 'Info',
      });
      showNotification(`Loan ${settled.loan_number || settled.id} marked as paid off and closed.`);
      loadData();
    } catch (err: any) {
      showError(`Could not settle loan: ${err?.message || 'Unknown error'}`);
    }
  };

  // Open Pay Run Wizard pre-populated with summaryMonth dates
  const openPayRunWizardForMonth = (monthStr = summaryMonth) => {
    setWizardData(buildDefaultWizardData(monthStr));
    setWizardScopeMode('all');
    setWizardSingleEmployeeId('');
    setWizardStaffSearch('');
    setWizardExcludedIds([]);
    setWizardCustomDaysWorked({});
    setWizardStep(1);
    setIsPayRunModalOpen(true);
  };

  // Handle Loan Approval (multi-stage: supervisor -> final)
  const handleApproveLoan = async (loanId: string, step: 'supervisor' | 'final' = 'final') => {
    try {
      const approved = await payrollRepository.approveLoan(loanId, step);
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'APPROVE_LOAN',
        recordAffectedId: approved.id,
        recordAffectedTitle: `Loan ${approved.loan_number} (${step})`,
        severity: 'Info',
      });
      showNotification(
        step === 'supervisor'
          ? `Loan ${approved.loan_number} received supervisor approval.`
          : `Loan ${approved.loan_number} approved and activated.`
      );
      loadData();
    } catch (err: any) {
      showError(`Error approving loan: ${err?.message || 'Unknown error'}`);
    }
  };

  // Download single payslip summary CSV
  const handleDownloadPayslipCsv = (item: PayrollItem) => {
    const empName =
      item.employee?.full_name ||
      item.employee?.name ||
      `${item.employee?.first_name || ''} ${item.employee?.last_name || ''}`.trim() ||
      item.employee_id;
    const rawBasicM = Number(item.basic_monthly ?? 0);
    const rawHouseM = Number(item.housing_monthly ?? 0);
    const rawTransM = Number(item.transport_monthly ?? 0);
    const legacyBasic = Number(item.basic_salary || 0);
    const legacyAllow = Number(item.allowance_total || 0);
    const isLegacyZeroed = rawBasicM === 0 && rawHouseM === 0 && rawTransM === 0 && (legacyBasic > 0 || legacyAllow > 0);
    const effBasic = isLegacyZeroed ? legacyBasic : Number(item.basic_monthly ?? legacyBasic);
    const effMonthGross = isLegacyZeroed
      ? legacyBasic + legacyAllow
      : Number(item.month_gross ?? item.gross_salary ?? legacyBasic + legacyAllow);
    const effTotalGross = isLegacyZeroed
      ? legacyBasic + legacyAllow + Number(item.bonus_total || 0) + Number(item.overtime_amount || 0)
      : Number(item.total_gross_with_leave ?? item.gross_salary ?? effMonthGross);
    const rows = [
      ['Field', 'Amount (NGN)'],
      ['Employee', empName],
      ['Staff ID', item.employee?.staff_id || '—'],
      ['Pay Run', item.payroll_run?.run_number || item.payroll_run?.period_label || item.payroll_run_id],
      ...(item.days_in_month ? [['Days Worked', `${item.days_worked ?? item.days_in_month} of ${item.days_in_month} days`]] : []),
      ...(item.earning_per_day !== undefined && !isLegacyZeroed ? [['Earning per Day', String(Number(item.earning_per_day || 0))]] : []),
      ['Basic Salary', String(effBasic)],
      ...(!isLegacyZeroed && item.housing_monthly !== undefined ? [['Housing (30%)', String(rawHouseM)]] : []),
      ...(!isLegacyZeroed && item.transport_monthly !== undefined ? [['Transport (30%)', String(rawTransM)]] : []),
      ...(isLegacyZeroed && legacyAllow > 0 ? [['Allowances', String(legacyAllow)]] : []),
      ...(Number(item.other_monthly_allowance || 0) > 0 ? [['Other Allowances', String(Number(item.other_monthly_allowance || 0))]] : []),
      ...(Number(item.bonus_total || 0) > 0 ? [['Bonuses', String(Number(item.bonus_total || 0))]] : []),
      ...(Number(item.overtime_amount || 0) > 0 ? [['Overtime', String(Number(item.overtime_amount || 0))]] : []),
      ['Month Gross', String(effMonthGross)],
      ['Leave Allowance', String(Number(item.leave_allowance ?? 0))],
      ['Total Gross (with Leave)', String(effTotalGross)],
      ['Pension Contribution (8%)', String(Number(item.provident_fund_amount ?? item.provident_fund_deduction ?? 0))],
      ['Voluntary Pension', String(Number(item.voluntary_pension_deduction ?? 0))],
      ...(Number(item.nhf_deduction || 0) > 0 ? [['NHF Deduction', String(Number(item.nhf_deduction || 0))]] : []),
      ['PAYE Effective Tax Rate (%)', String(Number(item.paye_etr ?? 0))],
      ['PAYE Tax', String(Number(item.tax_amount ?? item.tax_deduction ?? 0))],
      ['Loan Deduction', String(Number(item.loan_repayment_amount ?? item.loan_deduction ?? 0))],
      ['Development Levy', String(Number(item.development_levy_deduction ?? 0))],
      ['Other Deductions', String(Number(item.other_deduction || 0))],
      ['Total Deductions', String(Number(item.total_deduction ?? item.deduction_total ?? 0))],
      ['Monthly Net Pay', String(Number(item.net_salary ?? item.net_payable ?? 0))],
      ['Employer Pension Benefit (Not Deducted)', String(Number(item.employer_pf_contribution ?? 0))],
      ['NSITF Benefit (Not Deducted)', String(Number(item.nsitf_contribution ?? 0))],
      ['Payment Status', item.payment_status || 'pending'],
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    if (typeof window !== 'undefined' && typeof window.Blob !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Payslip_${item.employee?.staff_id || item.employee_id}_${item.id}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
    showNotification('Payslip downloaded.');
  };

  // Handle Create Salary Structure
  const handleCreateStructure = async (e: React.FormEvent) => {
    e.preventDefault();
    setStructureFormError(null);
    if (!structureForm.name.trim()) {
      setStructureFormError('Please enter a salary structure name.');
      return;
    }
    if (!Number.isFinite(Number(structureForm.basic_salary)) || Number(structureForm.basic_salary) <= 0) {
      setStructureFormError('Basic salary must be greater than ₦0.00.');
      return;
    }
    try {
      const created = await payrollRepository.createSalaryTemplate({
        name: structureForm.name.trim(),
        basic_salary: Number(structureForm.basic_salary),
        allowances: structureForm.allowances,
        deductions: structureForm.deductions,
        description: structureForm.description,
        is_active: true,
      });
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'CREATE_SALARY_STRUCTURE',
        recordAffectedId: created.id,
        recordAffectedTitle: `Salary Structure ${created.name}`,
        severity: 'Info',
      });
      setIsTemplateModalOpen(false);
      setStructureFormError(null);
      showNotification(`Salary structure "${created.name}" created successfully.`);
      loadData();
    } catch (err: any) {
      setStructureFormError(err?.message || 'Failed to save salary structure.');
    }
  };

  // Handle Assign Structure
  const handleAssignStructure = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssignmentFormError(null);
    if (!assignmentForm.employee_id || !assignmentForm.salary_template_id) {
      setAssignmentFormError('Please select both an employee and a salary structure.');
      return;
    }
    if (
      assignmentForm.override_basic_salary &&
      Number(assignmentForm.override_basic_salary) <= 0
    ) {
      setAssignmentFormError('Override basic salary must be greater than ₦0.00.');
      return;
    }
    try {
      const res = await payrollRepository.assignSalaryTemplate({
        employee_id: assignmentForm.employee_id,
        salary_template_id: assignmentForm.salary_template_id,
        effective_date: assignmentForm.effective_date,
        override_basic_salary: assignmentForm.override_basic_salary
          ? Number(assignmentForm.override_basic_salary)
          : null,
        notes: assignmentForm.notes,
      });
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'ASSIGN_SALARY_STRUCTURE',
        recordAffectedId: res.id,
        recordAffectedTitle: `Assignment for employee ${res.employee_id}`,
        severity: 'Info',
      });
      setIsAssignmentModalOpen(false);
      setAssignmentFormError(null);
      showNotification('Employee salary structure assigned successfully.');
      loadData();
    } catch (err: any) {
      setAssignmentFormError(err?.message || 'Failed to assign salary structure.');
    }
  };

  // Handle Create Loan
  const handleCreateLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoanFormError(null);
    const selfEmp = employees.find(
      (emp) =>
        String(emp.id) === String(currentUser?.employeeId || currentUser?.id) ||
        (currentUser?.staffId && emp.staffId === currentUser.staffId)
    );
    const targetEmployeeId = payrollPerms.canManagePayroll
      ? loanForm.employee_id
      : String(selfEmp?.id || currentUser?.employeeId || currentUser?.id || '');
    if (!targetEmployeeId) {
      setLoanFormError('Please select a staff member for the loan.');
      return;
    }
    if (Number(loanForm.principal_amount) <= 0 || Number(loanForm.total_installments) < 1) {
      setLoanFormError('Principal amount and installment tenure must be positive numbers.');
      return;
    }
    try {
      const res = await payrollRepository.createLoan({
        employee_id: targetEmployeeId,
        loan_type: loanForm.loan_type,
        principal_amount: Number(loanForm.principal_amount),
        interest_rate: Number(loanForm.interest_rate),
        monthly_installment: Number(loanForm.monthly_installment),
        total_installments: Number(loanForm.total_installments),
        disbursed_at: new Date().toISOString().split('T')[0],
        first_installment_date: loanForm.first_installment_date || new Date().toISOString().split('T')[0],
        notes: loanForm.notes,
      });
      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'CREATE_LOAN_APPLICATION',
        recordAffectedId: res.id,
        recordAffectedTitle: `Loan Application ${res.loan_number}`,
        severity: 'Info',
      });
      setIsLoanModalOpen(false);
      setLoanFormError(null);
      showNotification(`Loan application ${res.loan_number} created.`);
      loadData();
    } catch (err: any) {
      setLoanFormError(err?.message || 'Failed to create loan.');
    }
  };

  // Handle Create Custom Deduction
  const handleCreateDeduction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deductionForm.employee_id || !deductionForm.title.trim()) {
      showError('Please select an employee and enter a deduction title.');
      return;
    }
    try {
      await payrollRepository.createDeduction({
        employee_id: deductionForm.employee_id,
        title: deductionForm.title.trim(),
        deduction_type:
          deductionForm.deduction_type && deductionForm.deduction_type !== 'other'
            ? deductionForm.deduction_type
            : deductionForm.title.trim(),
        amount: Number(deductionForm.amount),
        is_percentage: deductionForm.is_percentage,
        start_date: deductionForm.start_date,
        end_date: deductionForm.end_date ? deductionForm.end_date : null,
        is_recurring: deductionForm.is_recurring,
      });
      setIsDeductionModalOpen(false);
      setDeductionForm({
        employee_id: '',
        title: '',
        deduction_type: 'other',
        amount: 5000,
        is_percentage: false,
        start_date: new Date().toISOString().split('T')[0],
        end_date: '',
        is_recurring: true,
      });
      showNotification('Custom staff deduction recorded.');
      loadData();
    } catch (err: any) {
      showError(`Failed to create deduction: ${err?.message || 'Unknown error'}`);
    }
  };

  // Handle Create Bonus
  const handleCreateBonus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bonusForm.employee_id || !bonusForm.bonus_name.trim() || !payrollRepository.createBonus) {
      showError('Please select an employee and enter a bonus title.');
      return;
    }
    try {
      await payrollRepository.createBonus({
        employee_id: bonusForm.employee_id,
        bonus_name: bonusForm.bonus_name.trim(),
        amount: Number(bonusForm.amount),
        bonus_date: bonusForm.bonus_date,
        remarks: bonusForm.remarks || undefined,
      });
      setIsBonusModalOpen(false);
      setBonusForm({
        employee_id: '',
        bonus_name: '',
        amount: 25000,
        bonus_date: new Date().toISOString().split('T')[0],
        remarks: '',
      });
      showNotification('Employee bonus recorded for payroll accrual.');
      loadData();
    } catch (err: any) {
      showError(`Failed to save bonus: ${err?.message || 'Unknown error'}`);
    }
  };

  // Handle Delete Bonus
  const handleDeleteBonus = async (bonusId: string) => {
    if (!payrollRepository.deleteBonus) return;
    try {
      await payrollRepository.deleteBonus(bonusId);
      showNotification('Bonus entry deleted.');
      loadData();
    } catch (err: any) {
      showError(`Failed to delete bonus: ${err?.message || 'Unknown error'}`);
    }
  };

  // Download genuine 2-sheet Excel (.xlsx) Citadel Payroll Workbook (Summary + <Month> Payroll, 31 cols)
  const handleDownloadTemplate = (profileOverride?: CitadelTemplateProfile) => {
    try {
      const activeProfile = profileOverride || worksheetProfile;
      const staffSource =
        employees.length > 0
          ? employees.map((emp) => {
              const asgn = assignments.find((a) => String(a.employee_id) === String(emp.id));
              const tpl = asgn
                ? templates.find((t) => String(t.id) === String(asgn.salary_template_id))
                : undefined;
              const monthlyGross = asgn
                ? Number(asgn.gross_salary || 0) ||
                  Number(asgn.basic_salary || 0) +
                    (tpl?.allowances || []).reduce((acc, a) => acc + Number(a.amount || 0), 0)
                : undefined;
              return {
                id: emp.id,
                staffId: emp.staffId,
                firstName: emp.firstName,
                lastName: emp.lastName,
                fullName: emp.fullName,
                jobTitle: emp.jobTitle,
                departmentName: emp.departmentName,
                monthlyGross,
              };
            })
          : [
              { staffId: 'CGCC-001', firstName: 'Bukola', lastName: 'Adeleke', jobTitle: 'Chief People Officer', departmentName: 'People, Culture & Change', monthlyGross: 1200000 },
              { staffId: 'CGCC-002', firstName: 'Femi', lastName: 'Olatunji', jobTitle: 'Head of ICT', departmentName: 'ICT', monthlyGross: 940000 },
              { staffId: 'CSOG-001', firstName: 'Omoaholo', lastName: 'Omoakhalen', jobTitle: 'Director of Programmes', departmentName: 'Academy & Programmes', monthlyGross: 1010000 },
              { staffId: 'CSOG-002', firstName: 'Adaobi', lastName: 'Nwosu', jobTitle: 'Academic Coordinator', departmentName: 'Academy & Programmes', monthlyGross: 570000 },
            ];

      const exportRows =
        worksheetData.length > 0
          ? worksheetData
          : buildCitadelWorksheetRows(staffSource, activeProfile, statutoryRates);

      const bytes = exportCitadelPayrollXlsx(exportRows, { profile: activeProfile });
      if (typeof window !== 'undefined' && typeof window.Blob !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
        const blob = new Blob([bytes as BlobPart], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Citadel_${activeProfile}_Payroll_Workbook_${new Date().toISOString().split('T')[0]}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      showNotification(`Official Citadel ${activeProfile} 2-sheet Excel (.xlsx) workbook generated.`);
    } catch (e: any) {
      showError(`Could not download workbook: ${e?.message || 'Unknown error'}`);
    }
  };

  // Pre-load active Citadel personnel into interactive 31-column worksheet preview
  const handleLoadSampleWorksheet = (profileOverride?: CitadelTemplateProfile) => {
    const activeProfile = profileOverride || worksheetProfile;
    const staffSource =
      employees.length > 0
        ? employees.map((emp) => {
            const asgn = assignments.find((a) => String(a.employee_id) === String(emp.id));
            const tpl = asgn
              ? templates.find((t) => String(t.id) === String(asgn.salary_template_id))
              : undefined;
            const monthlyGross = asgn
              ? Number(asgn.gross_salary || 0) ||
                Number(asgn.basic_salary || 0) +
                  (tpl?.allowances || []).reduce((acc, a) => acc + Number(a.amount || 0), 0)
              : undefined;
            const activeLoan = loans
              .filter((l) => String(l.employee_id) === String(emp.id) && l.status === 'active')
              .reduce((sum, l) => sum + Number(l.monthly_installment || 0), 0);
            return {
              id: emp.id,
              staffId: emp.staffId,
              firstName: emp.firstName,
              lastName: emp.lastName,
              fullName: emp.fullName,
              jobTitle: emp.jobTitle,
              departmentName: emp.departmentName,
              monthlyGross,
              loanDeduction: activeLoan,
            };
          })
        : [
            { id: '1', staffId: 'CGCC-001', firstName: 'Bukola', lastName: 'Adeleke', jobTitle: 'Chief People Officer', departmentName: 'People, Culture & Change', monthlyGross: 1200000 },
            { id: '2', staffId: 'CGCC-002', firstName: 'Femi', lastName: 'Olatunji', jobTitle: 'Head of ICT', departmentName: 'ICT', monthlyGross: 940000, loanDeduction: 25000 },
            { id: '3', staffId: 'CSOG-001', firstName: 'Omoaholo', lastName: 'Omoakhalen', jobTitle: 'Director of Programmes', departmentName: 'Academy & Programmes', monthlyGross: 1010000 },
            { id: '4', staffId: 'CSOG-002', firstName: 'Adaobi', lastName: 'Nwosu', jobTitle: 'Academic Coordinator', departmentName: 'Academy & Programmes', monthlyGross: 570000 },
          ];

    const list = buildCitadelWorksheetRows(staffSource, activeProfile, statutoryRates);
    setWorksheetData(list);
    setWorksheetWarnings([]);
    setWorksheetFilename(`Citadel_${activeProfile}_Official_Monthly_Payroll.xlsx`);
    showNotification(`Loaded ${list.length} active Citadel personnel into the ${activeProfile} 31-column payroll workbook.`);
  };

  // Inline cell edit inside the Citadel Payroll Worksheet (recalculates PAYE ETR, Pension, NSITF, Net Pay live)
  const handleWorksheetCellChange = (
    rowIndex: number,
    field: 'daysWorked' | 'leaveAllowance' | 'loanDeduction' | 'developmentLevy' | 'rentPaid',
    rawValue: number
  ) => {
    setWorksheetData((prev) =>
      prev.map((row, idx) =>
        idx === rowIndex
          ? recalculateCitadelPayrollRow(
              { ...row, [field]: Number.isFinite(rawValue) ? rawValue : 0 },
              statutoryRates
            )
          : row
      )
    );
  };

  // Upload and parse HR's Excel (.xlsx / .xls) or CSV Citadel Payroll Workbook
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setWorksheetFilename(file.name);
    setUploadedWorksheetFile(file);
    try {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const input = ext === 'xlsx' || ext === 'xls' ? await file.arrayBuffer() : await file.text();
      const parsed = parseCitadelPayrollFile(input, file.name, employees, statutoryRates);
      setWorksheetProfile(parsed.profile);
      setWorksheetData(parsed.rows);
      setWorksheetWarnings(parsed.warnings);
      showNotification(
        `Parsed ${parsed.rows.length} staff row(s) from ${file.name} (${parsed.profile} template).` +
          (parsed.repairedFormulaCount > 0
            ? ` Auto-repaired ${parsed.repairedFormulaCount} broken Excel formula cell(s).`
            : '')
      );
    } catch (err: any) {
      showError(`Failed to parse payroll workbook: ${err?.message || 'Unknown error'}`);
    }
  };

  // Commit verified worksheet into a formal Pay Run (preserves exact uploaded/computed figures)
  const handleCommitWorksheet = async () => {
    if (worksheetData.length === 0) {
      showError('No worksheet data to commit. Please load or upload worksheet rows first.');
      return;
    }
    setIsCommittingWorksheet(true);
    try {
      const now = new Date();
      const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const monthStr = monthNames[now.getMonth()];
      const yearStr = now.getFullYear();
      const lastDay = new Date(yearStr, now.getMonth() + 1, 0).getDate();
      const periodStart = `${yearStr}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      const periodEnd = `${yearStr}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      const payDate = `${yearStr}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(Math.min(28, lastDay)).padStart(2, '0')}`;
      const periodLabel = `${monthStr} ${yearStr} Citadel ${worksheetProfile} Official Worksheet Pay Run`;

      let createdRunId = '';
      let createdRunLabel = periodLabel;

      if (
        'importExcelPayroll' in payrollRepository &&
        typeof payrollRepository.importExcelPayroll === 'function' &&
        'processImportBatch' in payrollRepository &&
        typeof payrollRepository.processImportBatch === 'function'
      ) {
        let fileToImport: File | null = null;
        if (worksheetData.length > 0 && typeof File !== 'undefined') {
          const csvHeaders = [
            'Staff ID',
            'Full Name',
            'Department',
            'Basic Salary',
            'Housing Allowance',
            'Transport Allowance',
            'Medical Allowance',
            'Other Allowance',
            'Leave Allowance',
            'Gross Salary',
            'PAYE Tax',
            'Pension Employee (8%)',
            'NHF',
            'Loan Deduction',
            'Development Levy',
            'Total Deductions',
            'Net Take-Home',
            'Employer Pension',
            'NSITF',
          ];
          const csvRows = worksheetData.map((r) =>
            [
              r.staffId,
              `"${String(r.fullName).replace(/"/g, '""')}"`,
              `"${String(r.department).replace(/"/g, '""')}"`,
              r.basic,
              r.housing,
              r.transport,
              r.medical,
              r.otherAllowance + r.benefitInKind,
              r.leaveAllowance,
              r.totalGrossWithLeave,
              r.monthlyTax,
              r.monthlyPension,
              r.nhf,
              r.loanDeduction,
              r.developmentLevy + r.attendancePenalty,
              r.totalDeductions,
              r.monthlyNetSalary,
              r.employerPension,
              r.nsitf,
            ].join(',')
          );
          fileToImport = new File(
            [[csvHeaders.join(','), ...csvRows].join('\n')],
            (worksheetFilename || `Citadel_${worksheetProfile}_Worksheet.csv`).replace(/\.xlsx?$/i, '.csv'),
            { type: 'text/csv' }
          );
        }

        if (fileToImport) {
          const mappings = [
            { excel_column: 'Staff ID', payroll_field: 'staff_id', field_type: 'identifier', is_required: true, is_identifier: true },
            { excel_column: 'Basic Salary', payroll_field: 'basic_salary', field_type: 'earning' },
            { excel_column: 'Housing Allowance', payroll_field: 'house_rent', field_type: 'earning' },
            { excel_column: 'Transport Allowance', payroll_field: 'conveyance_allowance', field_type: 'earning' },
            { excel_column: 'Medical Allowance', payroll_field: 'medical_allowance', field_type: 'earning' },
            { excel_column: 'Other Allowance', payroll_field: 'other_allowance', field_type: 'earning' },
            { excel_column: 'Leave Allowance', payroll_field: 'leave_allowance', field_type: 'earning' },
            { excel_column: 'PAYE Tax', payroll_field: 'tax_deduction', field_type: 'deduction' },
            { excel_column: 'Pension Employee (8%)', payroll_field: 'provident_fund_deduction', field_type: 'deduction' },
            { excel_column: 'NHF', payroll_field: 'nhf_deduction', field_type: 'deduction' },
            { excel_column: 'Loan Deduction', payroll_field: 'loan_deduction', field_type: 'deduction' },
            { excel_column: 'Development Levy', payroll_field: 'attendance_penalty', field_type: 'deduction' },
            { excel_column: 'Employer Pension', payroll_field: 'employer_pf_contribution', field_type: 'info' },
            { excel_column: 'NSITF', payroll_field: 'nsitf_contribution', field_type: 'info' },
          ];
          const batch = await payrollRepository.importExcelPayroll({
            file: fileToImport,
            mappings,
            import_options: { pay_frequency: 'monthly', entity_id: worksheetProfile },
          });
          const processed = await payrollRepository.processImportBatch(String(batch.id), {
            create_payroll_run: true,
            entity_id: worksheetProfile,
            period_start: periodStart,
            period_end: periodEnd,
            pay_date: payDate,
            pay_frequency: 'monthly',
            period_label: periodLabel,
          });
          createdRunId = String(processed?.payroll_run?.id ?? batch.payroll_run_id ?? batch.id);
          createdRunLabel = processed?.payroll_run?.period_label || periodLabel;
        }
      }

      if (!createdRunId) {
        const created = await payrollRepository.generatePayrollRun({
          title: periodLabel,
          period_label: periodLabel,
          pay_frequency: 'monthly',
          period_start: periodStart,
          period_end: periodEnd,
          pay_date: payDate,
          notes: `Imported from Citadel ${worksheetProfile} worksheet: ${worksheetFilename || 'Citadel_Payroll_Workbook.xlsx'} (${worksheetData.length} personnel).`,
        });
        createdRunId = created.id;
        createdRunLabel = created.run_number || periodLabel;
      }
      setUploadedWorksheetFile(null);

      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Payroll',
        action: 'IMPORT_PAYROLL_WORKSHEET',
        recordAffectedId: createdRunId,
        recordAffectedTitle: `Imported Pay Run ${createdRunLabel}`,
        severity: 'Info',
      });

      showNotification(`Pay run ${createdRunLabel} draft successfully created from worksheet!`);
      setActiveTab('runs');
      loadData();
    } catch (err: any) {
      showError(`Failed to commit worksheet: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsCommittingWorksheet(false);
    }
  };

  return (
    <div className="space-y-4 animate-fade-in text-slate-900">
      {/* Loading State */}
      {loading && (
        <div role="status" className="rounded-2xl border border-slate-200/90 bg-white px-5 py-4 text-xs font-semibold text-slate-600 flex items-center gap-3 shadow-[0_2px_10px_rgba(15,23,42,0.03)]">
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-[#174EA6]"></div>
          <span>Loading payroll workspace...</span>
        </div>
      )}

      {/* Data Load Error */}
      {dataLoadError && !loading && (
        <div role="alert" className="bg-rose-50 border border-rose-200 text-rose-800 px-5 py-4 rounded-2xl text-sm">
          <p className="font-semibold">Unable to load some payroll data</p>
          <p className="mt-1 text-xs">{dataLoadError}</p>
          <button
            onClick={() => void loadData()}
            className="mt-3 text-xs text-rose-900 underline hover:text-[#174EA6] cursor-pointer font-semibold"
          >
            Retry
          </button>
        </div>
      )}

      {/* Toast Notification */}
      {actionSuccessMessage && (
        <div className="fixed top-5 right-5 z-50 flex items-center gap-3 bg-[#0B1F3A] text-white px-5 py-3 rounded-xl shadow-xl border border-blue-400/40 animate-slide-in">
          <CheckCircle2 className="w-4 h-4 text-blue-300 shrink-0" />
          <span className="text-xs font-medium">{actionSuccessMessage}</span>
          <button
            onClick={() => setActionSuccessMessage(null)}
            className="text-slate-300 hover:text-white ml-2 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Error Toast Notification */}
      {actionErrorMessage && (
        <div
          role="alert"
          className="fixed top-20 right-5 z-50 flex items-center gap-3 bg-rose-700 text-white px-5 py-3 rounded-xl shadow-xl border border-rose-500 animate-slide-in"
        >
          <AlertCircle className="w-4 h-4 text-rose-200 shrink-0" />
          <span className="text-xs font-medium">{actionErrorMessage}</span>
          <button
            type="button"
            onClick={() => setActionErrorMessage(null)}
            className="text-white/70 hover:text-white ml-2 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Clean Elevated White Header Card (Project/Task Visual Language) */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] p-5 space-y-4">
        {/* Top Utility Bar: Breadcrumb & Primary Actions */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="min-w-0">
            <ChevronStepper
              variant="breadcrumb"
              ariaLabel="Payroll navigation trail"
              currentStep={4}
              steps={[
                { id: 'citadel', title: 'Citadel' },
                { id: 'people-hub', title: 'People Hub' },
                { id: 'payroll', title: 'Payroll' },
                { id: 'compensation-runs', title: 'Compensation & Pay Runs' },
              ]}
              onStepClick={(stepIndex) => {
                if (stepIndex === 3 || stepIndex === 4) {
                  setActiveTab('runs');
                }
              }}
            />
          </div>

          {/* Global Action Buttons */}
          {payrollPerms.canManagePayroll && (
            <div className="flex items-center flex-wrap gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setStatutoryDraft({ ...statutoryRates, payeBrackets: statutoryRates.payeBrackets.map((b) => ({ ...b })) });
                  setStatutoryErrors([]);
                  setIsStatutoryModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
              >
                <Sliders className="w-3.5 h-3.5 text-slate-500" />
                <span>Statutory Rates</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setStructureFormError(null);
                  setIsTemplateModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
              >
                <Building className="w-3.5 h-3.5 text-slate-500" />
                <span>New Structure</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setAssignmentFormError(null);
                  setIsAssignmentModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
              >
                <Users className="w-3.5 h-3.5 text-slate-500" />
                <span>Assign Staff</span>
              </button>

              <button
                type="button"
                onClick={() => openPayRunWizardForMonth(summaryMonth)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold shadow-xs transition active:scale-95 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                <span>Generate Pay Run</span>
              </button>
            </div>
          )}
        </div>

        {/* Title, Subtitle, Schedule Chip & Segmented Summary Capsule */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-0.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-base sm:text-xl font-bold text-slate-900 tracking-tight leading-snug">
                Payroll & Compensation Management
              </h1>
              <span className="text-[11px] font-semibold text-[#174EA6] bg-[#EFF6FF] border border-blue-200 px-2.5 py-0.5 rounded-full shrink-0">
                40/30/30 Schedule
              </span>
            </div>
            <p className="text-xs text-slate-500 font-medium mt-1 leading-relaxed max-w-2xl">
              Set staff salaries, run monthly or partial-month payroll, edit Days Worked, Leave Allowance, and ETR % per employee, and submit for approval.
            </p>
          </div>

          {payrollPerms.canManagePayroll && (
          <div className="flex items-center gap-5 text-center text-xs self-start md:self-center bg-slate-50 border border-slate-100 px-4 py-2.5 rounded-xl shrink-0">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                Cycles
              </span>
              <span className="text-base font-black text-slate-900 leading-none tabular-nums">{runs.length}</span>
            </div>
            <div className="w-[1px] h-6 bg-slate-200" />
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                Covered
              </span>
              <span className="text-base font-black text-[#174EA6] leading-none tabular-nums">
                {metrics.assignedStaffCount}/{employees.length}
              </span>
            </div>
            <div className="w-[1px] h-6 bg-slate-200" />
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                Loans
              </span>
              <span className="text-base font-black text-slate-900 leading-none tabular-nums">{metrics.activeLoansCount}</span>
            </div>
          </div>
          )}
        </div>

        {/* Navigation Pill Tabs (Matches Project/Task View Switcher) */}
        <div className="pt-3 border-t border-slate-100">
          <nav aria-label="Payroll sections" className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {(
              [
                { key: 'runs', label: 'Pay Runs & Cycles', count: runs.length },
                { key: 'payslips', label: payrollPerms.canManagePayroll ? 'Payslips' : 'My Payslips', count: payslips.length },
                { key: 'worksheet', label: 'CGCC Worksheet & Template', count: worksheetData.length },
                { key: 'structures', label: 'Salary Structures', count: templates.length },
                { key: 'assignments', label: 'Staff Assignments', count: assignments.length },
                { key: 'loans', label: 'Loans & Advances', count: loans.length },
                {
                  key: 'deductions',
                  label: 'Deductions & Provident Fund',
                  count: deductions.length + providentFunds.length,
                },
              ] as Array<{ key: TabKey; label: string; count: number }>
            )
              .filter((tab) => payrollPerms.allowedTabs.includes(tab.key))
              .map((tab) => {
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => setActiveTab(tab.key)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-[#174EA6] text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold tabular-nums ${
                        isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
          </nav>
        </div>
      </div>

      {/* Overview Metrics, Statutory Rates Schedule & Quick Workflow — Clean White Card (HR/Finance only) */}
      {payrollPerms.canManagePayroll && (
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] p-5 space-y-5">
        {/* 4 Clean KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {/* Total YTD Payout */}
          <div className="bg-slate-50/70 rounded-2xl border border-slate-200/70 p-4 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <span>YTD Payroll Volume</span>
              <DollarSign className="w-4 h-4 text-[#174EA6]" />
            </div>
            <div className="mt-2.5 text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums leading-tight">
              {formatMoney(metrics.totalGrossYtd)}
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-200/60 text-xs text-slate-500 flex items-center justify-between">
              <span className="text-[#174EA6] font-semibold">{runs.length} pay cycle{runs.length === 1 ? '' : 's'}</span>
              <span>All entities</span>
            </div>
          </div>

          {/* Latest Net Disbursement — Soft Blue Highlight Card */}
          <div className="bg-[#EFF6FF]/75 rounded-2xl border border-blue-200/80 p-4 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#174EA6]">
              <span>Latest Net Payout</span>
              <TrendingUp className="w-4 h-4 text-[#174EA6]" />
            </div>
            <div className="mt-2.5 text-xl sm:text-2xl font-extrabold tracking-tight text-[#0B1F3A] tabular-nums leading-tight">
              {formatMoney(metrics.latestNet)}
            </div>
            <div className="mt-3 pt-2.5 border-t border-blue-200/60 text-xs text-slate-600 flex items-center justify-between gap-2">
              <span className="text-slate-900 font-semibold truncate">{runs[0]?.run_number || 'No cycle'}</span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">{runs[0]?.pay_date || 'N/A'}</span>
            </div>
          </div>

          {/* Assigned Staff on Structure */}
          <div className="bg-slate-50/70 rounded-2xl border border-slate-200/70 p-4 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <span>Structure Coverage</span>
              <Users className="w-4 h-4 text-[#174EA6]" />
            </div>
            <div className="mt-2.5 flex items-baseline justify-between gap-2">
              <div className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums leading-tight">
                {metrics.assignedStaffCount}{' '}
                <span className="text-xs font-medium text-slate-500">/ {employees.length} Staff</span>
              </div>
              <span className="text-xs font-bold text-[#174EA6] tabular-nums">
                {metrics.coveragePct}%
              </span>
            </div>
            <div className="mt-3 space-y-1.5">
              <div
                role="progressbar"
                aria-label="Salary structure coverage"
                aria-valuenow={metrics.coveragePct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden"
              >
                <div
                  className="h-full bg-[#174EA6] rounded-full transition-all duration-300"
                  style={{ width: `${metrics.coveragePct}%` }}
                />
              </div>
              <div className="text-xs text-slate-500 flex items-center justify-between">
                <span className="font-semibold text-slate-700">{metrics.structuresCount} salary tiers</span>
                <span>{Math.max(0, employees.length - metrics.assignedStaffCount)} unassigned</span>
              </div>
            </div>
          </div>

          {/* Active Staff Loans */}
          <div className="bg-slate-50/70 rounded-2xl border border-slate-200/70 p-4 flex flex-col justify-between">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <span>Revolving Loans</span>
              <CreditCard className="w-4 h-4 text-slate-500" />
            </div>
            <div className="mt-2.5 text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums leading-tight">
              {formatMoney(metrics.totalLoanRemaining)}
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-200/60 text-xs text-slate-500 flex items-center justify-between">
              <span className="text-slate-900 font-semibold">{metrics.activeLoansCount} active loan{metrics.activeLoansCount === 1 ? '' : 's'}</span>
              <span>Auto-deducted</span>
            </div>
          </div>
        </div>

        {/* Always-Visible Statutory & Compensation Schedule (Clean Trellis Board Tray Aesthetic, No Icon, No Active Policy Badge) */}
        {payrollPerms.canManagePayroll && (
          <div className="space-y-4">
            <section
              aria-label="Nigerian Statutory Compliance Basis"
              className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4 space-y-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#174EA6]">
                      Payroll Rates
                    </span>
                    <span className="text-[11px] font-semibold text-[#174EA6] bg-[#EFF6FF] border border-blue-200 px-2 py-0.5 rounded-full">
                      40 / 30 / 30 Split
                    </span>
                  </div>
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
                    Statutory &amp; Compensation Schedule
                  </h2>
                  <p className="text-xs text-slate-500 font-medium">
                    Basic 40% · Housing 30% · Transport 30% · PRA 2014 Pension · NSITF 1% · Per-Staff ETR %
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowStatutoryDetails((v) => !v)}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
                  >
                    {showStatutoryDetails ? 'Hide Details' : 'Show Details'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStatutoryDraft({
                        ...statutoryRates,
                        payeBrackets: statutoryRates.payeBrackets.map((b) => ({ ...b })),
                      });
                      setStatutoryErrors([]);
                      setIsStatutoryModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold shadow-xs transition cursor-pointer"
                  >
                    <Sliders className="w-3.5 h-3.5 text-white" />
                    <span>Configure Rates</span>
                  </button>
                </div>
              </div>

              {showStatutoryDetails && (
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {/* PAYE Income Tax */}
                  <div className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col justify-between">
                    <div>
                      <dt className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        PAYE Income Tax
                      </dt>
                      <dd className="mt-2 text-base font-extrabold text-slate-900 tabular-nums leading-snug">
                        {statutoryRates.payeMode === 'progressive'
                          ? 'Per-Staff ETR / PITA'
                          : `Flat ${statutoryRates.payeFlatRatePercent}% Override`}
                      </dd>
                      <dd className="mt-1.5 text-xs text-slate-500 leading-relaxed">
                        Editable ETR % per employee in the payroll schedule
                      </dd>
                    </div>
                    <dd className="mt-3 pt-2.5 border-t border-slate-100">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#EFF6FF] text-[#174EA6] border border-blue-200/80 text-[10px] font-bold">
                        Editable per Staff
                      </span>
                    </dd>
                  </div>

                  {/* Pension · PRA 2014 */}
                  <div className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col justify-between">
                    <div>
                      <dt className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Pension · PRA 2014
                      </dt>
                      <dd className="mt-2 text-base font-extrabold text-slate-900 tabular-nums leading-snug">
                        {statutoryRates.pensionEmployeePercent}% EE / {statutoryRates.pensionEmployerPercent}% ER
                      </dd>
                      <dd className="mt-1.5 text-xs text-slate-500 leading-relaxed">
                        Calculated on prorated Basic + Housing + Transport
                      </dd>
                    </div>
                    <dd className="mt-3 pt-2.5 border-t border-slate-100">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold">
                        Statutory Retirement
                      </span>
                    </dd>
                  </div>

                  {/* Employer Benefits */}
                  <div className="bg-[#EFF6FF]/60 rounded-xl border border-blue-200/80 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col justify-between">
                    <div>
                      <dt className="text-[11px] font-bold uppercase tracking-wider text-[#174EA6]">
                        Employer Benefits
                      </dt>
                      <dd className="mt-2 text-base font-extrabold text-[#0B1F3A] tabular-nums leading-snug">
                        {statutoryRates.pensionEmployerPercent}% Pension + 1% NSITF
                      </dd>
                      <dd className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                        Shown separately — never deducted from employee pay
                      </dd>
                    </div>
                    <dd className="mt-3 pt-2.5 border-t border-blue-200/60">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white text-[#174EA6] border border-blue-200 text-[10px] font-bold">
                        Paid Exclusively by Citadel
                      </span>
                    </dd>
                  </div>

                  {/* National Housing Fund */}
                  <div className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col justify-between">
                    <div>
                      <dt className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        National Housing Fund
                      </dt>
                      <dd
                        className={`mt-2 text-base font-extrabold tabular-nums leading-snug ${
                          statutoryRates.nhfEnabled ? 'text-slate-900' : 'text-slate-400'
                        }`}
                      >
                        {statutoryRates.nhfEnabled ? `${statutoryRates.nhfRatePercent}% of Basic` : 'Disabled'}
                      </dd>
                      <dd className="mt-1.5 text-xs text-slate-500 leading-relaxed">
                        Optional statutory setting ({statutoryRates.standardWorkingDaysPerMonth} default days)
                      </dd>
                    </div>
                    <dd className="mt-3 pt-2.5 border-t border-slate-100">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold">
                        {statutoryRates.nhfEnabled ? 'Enabled' : 'Excluded from Run'}
                      </span>
                    </dd>
                  </div>
                </dl>
              )}
            </section>

            {/* Plain-English 3-Step Workflow Guide — Trellis Soft Tray + White Cards */}
            <div className="rounded-2xl bg-slate-100/70 border border-slate-200/60 p-2.5 grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => setActiveTab(metrics.assignedStaffCount < employees.length ? 'assignments' : 'structures')}
                className="text-left p-3.5 rounded-xl bg-white border border-slate-200/80 hover:border-[#174EA6]/50 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-900">
                    <span className="w-5 h-5 rounded-full bg-[#EFF6FF] border border-blue-200 text-[#174EA6] text-[10px] font-bold flex items-center justify-center shrink-0">1</span>
                    Set Staff Salaries
                  </span>
                  <span className="text-[11px] font-semibold text-[#174EA6] tabular-nums">
                    {metrics.assignedStaffCount}/{employees.length} ready
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                  Create 40% Basic / 30% Housing / 30% Transport salary templates and assign each employee.
                </p>
              </button>

              <button
                type="button"
                onClick={() => openPayRunWizardForMonth(summaryMonth)}
                className="text-left p-3.5 rounded-xl bg-white border border-blue-200/90 hover:border-[#174EA6] shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-900">
                    <span className="w-5 h-5 rounded-full bg-[#174EA6] text-white text-[10px] font-bold flex items-center justify-center shrink-0">2</span>
                    Run &amp; Edit Schedule
                  </span>
                  <span className="text-[11px] font-bold text-[#174EA6] group-hover:translate-x-0.5 transition-transform">
                    Start →
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                  Run for all staff or 1 employee, then edit Days Worked, Leave Allowance, ETR %, Voluntary Pension &amp; Dev Levy.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('runs');
                  const firstPendingOrDraft = runs.find((r) => ['draft', 'pending_approval'].includes(String(r.status).toLowerCase()));
                  if (firstPendingOrDraft) void handleOpenRunBreakdown(firstPendingOrDraft);
                }}
                className="text-left p-3.5 rounded-xl bg-white border border-slate-200/80 hover:border-[#174EA6]/50 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-900">
                    <span className="w-5 h-5 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-bold flex items-center justify-center shrink-0">3</span>
                    Submit &amp; Approve
                  </span>
                  <span className="text-[11px] font-semibold text-[#174EA6]">
                    2-Person Check
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                  HR prepares &amp; submits the schedule; a separate approver reviews, approves, and downloads Excel or Bank CSV.
                </p>
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* TAB CONTENT 1: PAY RUNS & CYCLES */}
      {activeTab === 'runs' && (() => {
        const filteredRuns = runs.filter((r) => {
          const matchesSearch = searchQuery.trim()
            ? (r.run_number?.toLowerCase() || '').includes(searchQuery.toLowerCase()) ||
              (r.title?.toLowerCase() || '').includes(searchQuery.toLowerCase()) ||
              (r.period_label?.toLowerCase() || '').includes(searchQuery.toLowerCase())
            : true;
          const matchesStatus =
            filterStatus === 'all' ? true : String(r.status).toLowerCase() === filterStatus;
          return matchesSearch && matchesStatus;
        });

        return (
          <div className="space-y-4">
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] overflow-hidden">
              {/* Toolbar inside White Card */}
              <div className="p-4 sm:px-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 flex-1">
                  <div className="relative flex-1 min-w-[220px] max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      aria-label="Search pay runs"
                      placeholder="Search pay run number or title..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full pl-9 pr-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#174EA6]"
                    />
                  </div>
                  <select
                    aria-label="Filter pay runs by status"
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value)}
                    className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#174EA6]"
                  >
                    <option value="all">All Statuses</option>
                    <option value="draft">Draft</option>
                    <option value="pending_approval">Pending Approval</option>
                    <option value="approved">Approved</option>
                    <option value="processed">Processed</option>
                    <option value="paid">Paid</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => openPayRunWizardForMonth(summaryMonth)}
                  className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold px-3.5 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                  <span>New Pay Run</span>
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50/80 border-b border-slate-100 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-3.5 px-5">Run Code &amp; Title</th>
                      <th className="py-3.5 px-4">Period</th>
                      <th className="py-3.5 px-4">Pay Date</th>
                      <th className="py-3.5 px-4 text-right">Gross Pay</th>
                      <th className="py-3.5 px-4 text-right">Deductions</th>
                      <th className="py-3.5 px-4 text-right">Net Payout</th>
                      <th className="py-3.5 px-4 text-center">Status</th>
                      <th className="py-3.5 px-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRuns.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-12 px-4 text-center">
                          <p className="text-sm font-bold text-slate-900">No matching pay runs found</p>
                          <p className="text-xs text-slate-500 mt-1">
                            {searchQuery || filterStatus !== 'all'
                              ? 'Try clearing your search term or status filter.'
                              : 'Create your first monthly pay run to compute gross pay, statutory deductions, and net disbursements.'}
                          </p>
                        </td>
                      </tr>
                    ) : (
                      filteredRuns.map((run) => {
                        const normalizedStatus = String(run.status).toLowerCase();
                        const isDraft = normalizedStatus === 'draft';
                        const isPendingApproval = normalizedStatus === 'pending_approval';
                        const isApproved = normalizedStatus === 'approved';
                        const useMakerCheckerFlow =
                          isLaravelApiConfigured() &&
                          'submitPayrollRun' in payrollRepository &&
                          typeof payrollRepository.submitPayrollRun === 'function';
                        return (
                          <tr key={run.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-3.5 px-5">
                              <div className="font-bold text-slate-900">{run.run_number || `PR-${run.id}`}</div>
                              <div className="text-[11px] text-slate-500 font-medium truncate max-w-xs">
                                {run.title || run.period_label || `Period ${run.period_start} - ${run.period_end}`}
                              </div>
                            </td>
                            <td className="py-3.5 px-4">
                              <span className="font-mono text-[11px] text-slate-600 whitespace-nowrap">
                                {run.period_start} → {run.period_end}
                              </span>
                            </td>
                            <td className="py-3.5 px-4 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                              {run.pay_date || '—'}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                              {formatMoney(Number(run.total_gross ?? run.gross_total ?? 0))}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono font-medium text-rose-700 tabular-nums whitespace-nowrap">
                              -{formatMoney(Number(run.total_deduction ?? run.deduction_total ?? 0))}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono font-bold text-[#174EA6] tabular-nums whitespace-nowrap">
                              {formatMoney(Number(run.total_net ?? run.net_total ?? 0))}
                            </td>
                            <td className="py-3.5 px-4 text-center">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                                  normalizedStatus === 'paid'
                                    ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                                    : normalizedStatus === 'approved' || normalizedStatus === 'processed'
                                    ? 'bg-[#EFF6FF] text-[#174EA6] border-blue-200'
                                    : normalizedStatus === 'pending_approval'
                                    ? 'bg-blue-50 text-[#174EA6] border-blue-200'
                                    : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}
                              >
                                {normalizedStatus === 'pending_approval'
                                  ? 'Waiting for Approver'
                                  : normalizedStatus === 'draft'
                                  ? 'Draft'
                                  : normalizedStatus === 'processed'
                                  ? 'Finalized'
                                  : run.status}
                              </span>
                            </td>
                            <td className="py-3.5 px-5 text-right">
                              <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => handleOpenRunBreakdown(run)}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer border ${
                                    isDraft
                                      ? 'bg-[#EFF6FF] hover:bg-blue-100 text-[#174EA6] border-blue-200'
                                      : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                                  }`}
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>{isDraft ? 'Open & Edit Schedule' : 'View Schedule'}</span>
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Export Bank CSV for ${run.run_number || run.id}`}
                                  onClick={() => void handleExportBankDisbursementCsv(run)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Bank CSV</span>
                                </button>
                                {isDraft && (
                                  <>
                                    <button
                                      type="button"
                                      aria-label={`Edit ${run.run_number || run.id}`}
                                      onClick={() => handleOpenEditRun(run)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                    >
                                      <Edit2 className="w-3 h-3" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Delete ${run.run_number || run.id}`}
                                      onClick={() => setDeletingRun(run)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                      <span>Delete</span>
                                    </button>
                                    {useMakerCheckerFlow ? (
                                      <button
                                        type="button"
                                        onClick={() => void handleSubmitRun(run.id)}
                                        className="px-2.5 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                      >
                                        Submit for Approval
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleFinalizeRun(run.id)}
                                        className="px-2.5 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                      >
                                        Finalize &amp; Approve
                                      </button>
                                    )}
                                  </>
                                )}
                                {useMakerCheckerFlow && isPendingApproval && (() => {
                                  const isRunPreparer =
                                    Boolean(currentUser?.id) &&
                                    ((run.created_by != null && String(run.created_by) === String(currentUser?.id)) ||
                                      (run.submitted_by != null && String(run.submitted_by) === String(currentUser?.id)));
                                  return (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isRunPreparer}
                                      title={isRunPreparer ? 'Maker-checker policy: the preparer cannot approve their own payroll run' : 'Approve this payroll run'}
                                      onClick={() => void handleApproveRun(run.id).catch(() => {})}
                                      className="px-2.5 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                    >
                                      {isRunPreparer ? 'Awaiting Checker' : 'Approve Run'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRejectRun(run.id).catch(() => {})}
                                      className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-[#174EA6] border border-blue-200 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                    >
                                      Return to Draft
                                    </button>
                                  </>
                                  );
                                })()}
                                {useMakerCheckerFlow && isApproved && (
                                  <button
                                    type="button"
                                    onClick={() => void handleFinalizeRun(run.id).catch(() => {})}
                                    className="px-2.5 py-1.5 bg-[#0B1F3A] hover:bg-[#174EA6] text-white rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                  >
                                    Finalize &amp; Lock
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pay Run Preview: Monthly Overtime, Attendance & Leave Accruals */}
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Monthly Overtime, Attendance &amp; Leave Accruals
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Estimated Gross = Basic Salary + Allowances + Approved Overtime &minus; Unpaid Leave Deduction.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="month"
                    aria-label="Payroll Summary Month"
                    value={summaryMonth}
                    onChange={(e) => {
                      const nextMonth = e.target.value;
                      setSummaryMonth(nextMonth);
                      void handleRefreshMonthlySummary(nextMonth);
                    }}
                    className="px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold"
                  />
                  <button
                    type="button"
                    onClick={() => handleRefreshMonthlySummary(summaryMonth)}
                    disabled={loadingSummary}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
                    <span>Refresh Preview</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openPayRunWizardForMonth(summaryMonth)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-xl text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                    <span>Run Period</span>
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-3 px-4">Staff &amp; Department</th>
                      <th className="py-3 px-4 text-right">Basic Salary</th>
                      <th className="py-3 px-4 text-right">Allowances</th>
                      <th className="py-3 px-4 text-right">Attendance (Days / Hrs)</th>
                      <th className="py-3 px-4 text-right">Leave Days</th>
                      <th className="py-3 px-4 text-right">Approved Overtime</th>
                      <th className="py-3 px-4 text-right">Unpaid Leave Ded.</th>
                      <th className="py-3 px-4 text-right">Estimated Gross</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {previewModel.rows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-slate-500 text-xs">
                          No monthly accrual preview rows available for {summaryMonth}. Click &ldquo;Refresh Preview&rdquo; or assign staff to salary structures.
                        </td>
                      </tr>
                    ) : (
                      previewModel.rows.map((row) => (
                        <tr key={row.employeeId} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{row.employeeName}</div>
                            <div className="text-[11px] text-slate-500">
                              <span className="font-mono font-medium text-slate-700">{row.staffId}</span>
                              {row.departmentName ? ` · ${row.departmentName}` : ''}
                              {row.shiftName ? ` · ${row.shiftName}` : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-slate-800 tabular-nums whitespace-nowrap">
                            {formatMoney(row.basicSalary)}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-[#174EA6] tabular-nums whitespace-nowrap">
                            +{formatMoney(row.allowanceTotal)}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-slate-700 tabular-nums whitespace-nowrap">
                            {row.attendanceDays}d / {Number(row.workDurationHours || 0).toFixed(1)}h
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-slate-700 tabular-nums whitespace-nowrap">
                            {row.leaveDays}d
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-[#174EA6] tabular-nums whitespace-nowrap">
                            {Number(row.overtimeHours || 0).toFixed(1)}h (+{formatMoney(row.overtimeAmount)})
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-rose-600 tabular-nums whitespace-nowrap">
                            {row.unpaidLeaveDeduction > 0 ? `-${formatMoney(row.unpaidLeaveDeduction)}` : '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-bold text-slate-900 tabular-nums whitespace-nowrap">
                            {formatMoney(row.computedEstimatedGross)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {previewModel.rows.length > 0 && (
                    <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-bold text-slate-900">
                      <tr>
                        <td className="py-3.5 px-4">
                          Totals ({previewModel.rows.length} Staff)
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums whitespace-nowrap">
                          {formatMoney(previewModel.totals.basicSalary)}
                        </td>
                        <td className="py-3.5 px-4 text-right text-[#174EA6] tabular-nums whitespace-nowrap">
                          +{formatMoney(previewModel.totals.allowanceTotal)}
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums whitespace-nowrap">
                          {previewModel.totals.attendanceDays}d / {previewModel.totals.workDurationHours.toFixed(1)}h
                        </td>
                        <td className="py-3.5 px-4 text-right tabular-nums whitespace-nowrap">
                          {previewModel.totals.leaveDays}d
                        </td>
                        <td className="py-3.5 px-4 text-right text-[#174EA6] tabular-nums whitespace-nowrap">
                          {previewModel.totals.overtimeHours.toFixed(1)}h (+{formatMoney(previewModel.totals.overtimeAmount)})
                        </td>
                        <td className="py-3.5 px-4 text-right text-rose-600 tabular-nums whitespace-nowrap">
                          {previewModel.totals.unpaidLeaveDeduction > 0
                            ? `-${formatMoney(previewModel.totals.unpaidLeaveDeduction)}`
                            : formatMoney(0)}
                        </td>
                        <td className="py-3.5 px-4 text-right text-[#0B1F3A] tabular-nums whitespace-nowrap">
                          {formatMoney(previewModel.totals.estimatedGross)}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      {/* TAB CONTENT: PAYSLIPS (HR & SELF-SERVICE) */}
      {activeTab === 'payslips' && (() => {
        const filteredPayslips = payslips.filter((item) => {
          const matchesRun =
            selectedPayslipRunId === 'all'
              ? true
              : String(item.payroll_run_id) === String(selectedPayslipRunId);
          if (!matchesRun) return false;
          if (!searchQuery.trim()) return true;
          const q = searchQuery.toLowerCase();
          const empName = (item.employee?.full_name || item.employee?.name || '').toLowerCase();
          const staffCode = (item.employee?.staff_id || '').toLowerCase();
          const period = (item.payroll_run?.period_label || item.payroll_run?.run_number || '').toLowerCase();
          return empName.includes(q) || staffCode.includes(q) || period.includes(q);
        });
        const exportTargetRun =
          selectedPayslipRunId !== 'all'
            ? runs.find((r) => String(r.id) === String(selectedPayslipRunId)) || runs[0]
            : runs[0];

        return (
          <div className="space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {payrollPerms.canManagePayroll ? 'Issued Employee Payslips & Bank Disbursement' : 'My Personal Payslips'}
                </h3>
                <p className="text-xs text-slate-500">
                  Itemized monthly earnings, statutory PAYE, Pension &amp; NHF deductions, overtime, and bank settlement schedules.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {payrollPerms.canManagePayroll && runs.length > 0 && (
                  <>
                    <select
                      aria-label="Filter payslips by pay run"
                      value={selectedPayslipRunId}
                      onChange={(e) => setSelectedPayslipRunId(e.target.value)}
                      className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none focus:border-[#174EA6]"
                    >
                      <option value="all">All Pay Runs ({runs.length})</option>
                      {runs.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.run_number || r.id} — {r.title || r.period_label}
                        </option>
                      ))}
                    </select>
                    {exportTargetRun && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleExportBankDisbursementCsv(
                            exportTargetRun,
                            selectedPayslipRunId === 'all' ? undefined : filteredPayslips
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Export Bank Disbursement CSV</span>
                      </button>
                    )}
                  </>
                )}
                <div className="relative w-full sm:w-56">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    aria-label="Search payslips"
                    placeholder="Search staff or period..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 placeholder-slate-400"
                  />
                </div>
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
                    <tr>
                      <th className="py-3.5 px-4">Employee</th>
                      <th className="py-3.5 px-4">Cycle / Period</th>
                      <th className="py-3.5 px-4 text-right">Basic + Allow.</th>
                      <th className="py-3.5 px-4 text-right">Overtime</th>
                      <th className="py-3.5 px-4 text-right">Gross</th>
                      <th className="py-3.5 px-4 text-right">Deductions</th>
                      <th className="py-3.5 px-4 text-right">Net Pay</th>
                      <th className="py-3.5 px-4 text-center">Status</th>
                      <th className="py-3.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPayslips.map((item) => {
                      const empName =
                        item.employee?.full_name ||
                        item.employee?.name ||
                        `${item.employee?.first_name || ''} ${item.employee?.last_name || ''}`.trim() ||
                        item.employee_id;
                      const runStatus = item.payroll_run?.status;
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{empName}</div>
                            {item.employee?.staff_id && (
                              <div className="font-mono text-[10px] text-slate-500">{item.employee.staff_id}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-700">
                            {item.payroll_run?.run_number || item.payroll_run?.period_label || `Run #${item.payroll_run_id}`}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-slate-700 tabular-nums whitespace-nowrap">
                            {formatMoney(Number(item.basic_salary || 0) + Number(item.allowance_total || 0))}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-[#174EA6] tabular-nums whitespace-nowrap">
                            {Number(item.overtime_amount || 0) > 0 ? `+${formatMoney(item.overtime_amount)}` : '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                            {formatMoney(Number(item.gross_salary || 0))}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-rose-600 tabular-nums whitespace-nowrap">
                            -{formatMoney(Number(item.total_deduction ?? item.deduction_total ?? 0))}
                          </td>
                          <td className="py-3 px-4 text-right font-bold text-[#174EA6] tabular-nums whitespace-nowrap">
                            {formatMoney(Number(item.net_salary ?? item.net_payable ?? 0))}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                item.payment_status === 'paid'
                                  ? 'bg-[#EAF2FE] text-[#123D84] border border-[#B5CFF7]'
                                  : 'bg-[#F1F5FA] text-[#475569] border border-[#CBD8EC]'
                              }`}
                            >
                              {item.payment_status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setViewingPayslip(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md text-[10px] font-semibold cursor-pointer"
                              >
                                <FileText className="w-3 h-3" />
                                <span>View Payslip</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownloadPayslipCsv(item)}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-md text-[10px] font-semibold cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                <span>CSV</span>
                              </button>
                              {payrollPerms.canMarkPayslipPaid &&
                                item.payment_status !== 'paid' &&
                                ['processed', 'paid'].includes(String(runStatus || '').toLowerCase()) && (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkPayslipPaid(item.id)}
                                    className="px-2.5 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-md text-[10px] font-semibold cursor-pointer"
                                  >
                                    Mark Paid
                                  </button>
                                )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredPayslips.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-10 text-center text-xs text-slate-500">
                          No issued payslips match the selected cycle or filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      {/* TAB CONTENT: CGCC WORKSHEET & EXCEL IMPORT */}
      {activeTab === 'worksheet' && (
        <div className="space-y-6 animate-fade-in">
          {/* CGCC Official Compensation Distribution Card */}
          <div className="bg-[#0B1F3A] rounded-2xl p-6 text-white shadow-sm border border-slate-800">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black tracking-widest uppercase bg-white/15 text-slate-200 border border-white/15">
                    Official CGCC Structure
                  </span>
                  <span className="text-xs text-white/70">
                    Citadel Global Community Church Standard Payroll Architecture
                  </span>
                </div>
                <h2 className="text-lg font-bold text-white tracking-tight">
                  Standard Compensation Distribution & Statutory Formulas
                </h2>
                <p className="text-xs text-slate-300 max-w-2xl mt-1 leading-relaxed">
                  Gross earnings are allocated according to the governing church formula: Basic 40%, Housing 25%, Transport 15%, Utility & Medical 10%, Other/Meal 10%. Deductions incorporate PITA PAYE statutory sliding tax, Pension Reform Act 2014 (8% Employee / 10% Employer), and revolving internal loans.
                </p>
              </div>

              <div className="flex items-center flex-wrap gap-2">
                <div className="inline-flex rounded-xl bg-white/10 p-1 border border-white/15">
                  {(['CSOG', 'CGCC'] as CitadelTemplateProfile[]).map((prof) => (
                    <button
                      key={prof}
                      type="button"
                      onClick={() => {
                        setWorksheetProfile(prof);
                        if (worksheetData.length > 0) {
                          handleLoadSampleWorksheet(prof);
                        }
                      }}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        worksheetProfile === prof
                          ? 'bg-white text-[#0B1F3A] shadow-2xs'
                          : 'text-slate-200 hover:text-white'
                      }`}
                    >
                      {prof === 'CSOG' ? 'CSOG Workbook (40/30/30)' : 'CGCC Split (40/25/15/10/10)'}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => handleDownloadTemplate()}
                  className="flex items-center gap-2 bg-white hover:bg-slate-100 text-[#0B1F3A] font-bold px-4 py-2.5 rounded-xl text-xs shadow-xs border border-slate-200 transition cursor-pointer active:scale-95"
                >
                  <Download className="w-4 h-4 text-[#0B1F3A]" />
                  <span>Download Excel Template</span>
                </button>
              </div>
            </div>

            {/* Formula Pillar Badges */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-6 pt-5 border-t border-white/10">
              <div className="bg-white/10 backdrop-blur-xs rounded-xl p-3 border border-white/10">
                <span className="text-[10px] uppercase font-bold text-slate-300 tracking-wider block">
                  Basic Base
                </span>
                <span className="text-lg font-black text-white">40%</span>
                <span className="text-[10px] text-white/60 block mt-0.5">Core Consolidated</span>
              </div>
              <div className="bg-white/10 backdrop-blur-xs rounded-xl p-3 border border-white/10">
                <span className="text-[10px] uppercase font-bold text-slate-300 tracking-wider block">
                  Housing
                </span>
                <span className="text-lg font-black text-white">25%</span>
                <span className="text-[10px] text-white/60 block mt-0.5">Statutory Relief</span>
              </div>
              <div className="bg-white/10 backdrop-blur-xs rounded-xl p-3 border border-white/10">
                <span className="text-[10px] uppercase font-bold text-slate-300 tracking-wider block">
                  Transport
                </span>
                <span className="text-lg font-black text-white">15%</span>
                <span className="text-[10px] text-white/60 block mt-0.5">Mobility Stipend</span>
              </div>
              <div className="bg-white/10 backdrop-blur-xs rounded-xl p-3 border border-white/10">
                <span className="text-[10px] uppercase font-bold text-slate-300 tracking-wider block">
                  Medical / Utility
                </span>
                <span className="text-lg font-black text-white">10%</span>
                <span className="text-[10px] text-white/60 block mt-0.5">Health & Amenity</span>
              </div>
              <div className="bg-white/10 backdrop-blur-xs rounded-xl p-3 border border-white/10">
                <span className="text-[10px] uppercase font-bold text-slate-300 tracking-wider block">
                  Other / Meal
                </span>
                <span className="text-lg font-black text-white">10%</span>
                <span className="text-[10px] text-white/60 block mt-0.5">Welfare & Meal</span>
              </div>
              <div className="bg-white/10 rounded-xl p-3 border border-white/15">
                <span className="text-[10px] uppercase font-bold text-slate-300 tracking-wider block">
                  Pension & Tax
                </span>
                <span className="text-sm font-black text-white">8% EE / 10% ER</span>
                <span className="text-[10px] text-white/60 block mt-0.5">PAYE + PRA 2014</span>
              </div>
            </div>
          </div>

          {/* Worksheet File Intake & Actions Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Monthly Worksheet Intake & Validation Engine
                </h3>
                <p className="text-xs text-slate-500">
                  Upload completed CGCC monthly Excel/CSV worksheet or load active staff records to inspect and commit.
                </p>
              </div>

              <div className="flex items-center flex-wrap gap-2">
                <label className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold px-3.5 py-2 rounded-xl text-xs transition cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-slate-600" />
                  <span>Upload Excel (.xlsx) / CSV</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv,.txt"
                    onChange={(e) => void handleFileUpload(e)}
                    className="hidden"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => handleLoadSampleWorksheet()}
                  className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold px-3.5 py-2 rounded-xl text-xs transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#174EA6]" />
                  <span>Load Active CGCC Staff Data</span>
                </button>

                {worksheetData.length > 0 && (
                  <button
                    type="button"
                    onClick={handleCommitWorksheet}
                    disabled={isCommittingWorksheet}
                    className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-black border border-[#174EA6] px-4 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4 text-white" />
                    <span>{isCommittingWorksheet ? 'Generating Pay Run...' : 'Commit Worksheet to Pay Run'}</span>
                  </button>
                )}
              </div>
            </div>

            {worksheetWarnings.length > 0 && (
              <div className="p-3 rounded-xl bg-[#EDF4FC] border border-[#B5CFF7] text-[#0B1F3A] text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-[#174EA6] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-bold">Spreadsheet Audit &amp; Auto-Repair Applied</p>
                  {worksheetWarnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              </div>
            )}

            {/* Loaded File Banner */}
            {worksheetFilename && (
              <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#174EA6]" />
                  <span className="font-bold text-slate-800">{worksheetFilename}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-600 font-medium">
                    {worksheetData.length} records parsed & validated
                  </span>
                </div>
                <button
                  onClick={() => {
                    setWorksheetData([]);
                    setWorksheetFilename(null);
                    setUploadedWorksheetFile(null);
                  }}
                  className="text-slate-400 hover:text-slate-600"
                  title="Clear worksheet"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Official Sheet 1 Executive Summary + Sheet 2 31-Column Worksheet Preview */}
          {worksheetData.length > 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
              {/* Sheet 1 Summary Remittance Panel (1:1 with Excel Summary Sheet) */}
              <div className="p-4 bg-slate-50/90 border-b border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Sheet 1 · Executive Payroll Summary ({CITADEL_PROFILE_SPLITS[worksheetProfile].entityHeading})
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {worksheetSummary.headcount} Full-Time Personnel · PRA 2014 (8% EE / 10% ER on BHT) · NSITF 1%
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      1. Total Netpay
                    </span>
                    <span className="text-sm font-black text-[#174EA6] tabular-nums">
                      {formatMoney(worksheetSummary.totalNetpay)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      2. Pension &amp; Tax (EE+ER)
                    </span>
                    <span className="text-sm font-black text-[#174EA6] tabular-nums">
                      {formatMoney(worksheetSummary.totalPensionAndTax)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      3. Other Deductions
                    </span>
                    <span className="text-sm font-black text-rose-600 tabular-nums">
                      {formatMoney(worksheetSummary.totalOtherDeductions)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      4. NSITF (1%)
                    </span>
                    <span className="text-sm font-black text-slate-800 tabular-nums">
                      {formatMoney(worksheetSummary.nsitf)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0B1F3A] text-white border border-[#0B1F3A]">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 block">
                      Gross Volume
                    </span>
                    <span className="text-sm font-black text-white tabular-nums">
                      {formatMoney(worksheetSummary.totalGrosspay)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600 whitespace-nowrap">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                    <tr className="border-b border-slate-200/80 bg-slate-100/70 text-[9px]">
                      <th colSpan={7} className="py-1.5 px-3 text-slate-700">EMOLUMENT</th>
                      <th colSpan={5} className="py-1.5 px-3 text-[#174EA6] bg-blue-50/60">PRORATION &amp; LEAVE</th>
                      <th colSpan={6} className="py-1.5 px-3 text-[#0B1F3A] bg-[#E8F0FC]">DEDUCTIONS &amp; NET PAY</th>
                      <th colSpan={3} className="py-1.5 px-3 text-[#123D84] bg-[#EDF4FC]">EMPLOYER BENEFITS</th>
                      <th className="py-1.5 px-3 text-center">STATUS</th>
                    </tr>
                    <tr>
                      <th className="py-2.5 px-3">S/N &amp; Staff</th>
                      <th className="py-2.5 px-3">Role / Dept</th>
                      <th className="py-2.5 px-3 text-right">Basic (40%)</th>
                      <th className="py-2.5 px-3 text-right">Housing ({worksheetProfile === 'CSOG' ? '30%' : '25%'})</th>
                      <th className="py-2.5 px-3 text-right">Transport ({worksheetProfile === 'CSOG' ? '30%' : '15%'})</th>
                      <th className="py-2.5 px-3 text-right">BIK / Other</th>
                      <th className="py-2.5 px-3 text-right font-bold text-slate-900">Monthly Gross</th>
                      <th className="py-2.5 px-3 text-right">Days Worked</th>
                      <th className="py-2.5 px-3 text-right">Daily Rate</th>
                      <th className="py-2.5 px-3 text-right">Period Gross</th>
                      <th className="py-2.5 px-3 text-right">Leave Allow.</th>
                      <th className="py-2.5 px-3 text-right font-bold text-slate-900">Gross + Leave</th>
                      <th className="py-2.5 px-3 text-right">Pension (8%)</th>
                      <th className="py-2.5 px-3 text-right">PAYE ETR</th>
                      <th className="py-2.5 px-3 text-right">Monthly Tax</th>
                      <th className="py-2.5 px-3 text-right">Loan</th>
                      <th className="py-2.5 px-3 text-right">Dev Levy</th>
                      <th className="py-2.5 px-3 text-right font-black text-[#0B1F3A]">Monthly Net</th>
                      <th className="py-2.5 px-3 text-right">ER Pension (10%)</th>
                      <th className="py-2.5 px-3 text-right">NSITF (1%)</th>
                      <th className="py-2.5 px-3 text-right">Total Benefit</th>
                      <th className="py-2.5 px-3 text-center">Check</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {worksheetData.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900">
                            {row.sn}. {row.fullName}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">{row.staffId}</div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div className="font-medium text-slate-800">{row.role}</div>
                          <div className="text-[10px] text-slate-400">{row.department}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono">{formatMoney(row.basic)}</td>
                        <td className="py-2.5 px-3 text-right font-mono">{formatMoney(row.housing)}</td>
                        <td className="py-2.5 px-3 text-right font-mono">{formatMoney(row.transport)}</td>
                        <td className="py-2.5 px-3 text-right font-mono">
                          {formatMoney(row.benefitInKind + row.medical + row.otherAllowance)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {formatMoney(row.totalMonthlyGross)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <input
                            type="number"
                            min={0}
                            max={row.daysInMonth}
                            value={row.daysWorked}
                            onChange={(e) => handleWorksheetCellChange(idx, 'daysWorked', Number(e.target.value))}
                            aria-label={`Days worked for ${row.fullName}`}
                            className="w-14 px-1.5 py-1 text-right font-mono text-xs border border-slate-200 rounded bg-white"
                          />
                          <span className="text-[10px] text-slate-400 ml-1">/{row.daysInMonth}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-500">
                          {formatMoney(row.earningPerDay)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-800">
                          {formatMoney(row.periodGross)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <input
                            type="number"
                            min={0}
                            value={row.leaveAllowance}
                            onChange={(e) => handleWorksheetCellChange(idx, 'leaveAllowance', Number(e.target.value))}
                            aria-label={`Leave allowance for ${row.fullName}`}
                            className="w-24 px-1.5 py-1 text-right font-mono text-xs border border-slate-200 rounded bg-white"
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {formatMoney(row.totalGrossWithLeave)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-rose-600">
                          -{formatMoney(row.monthlyPension)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-500">
                          {row.payeEtr.toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-rose-600">
                          -{formatMoney(row.monthlyTax)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <input
                            type="number"
                            min={0}
                            value={row.loanDeduction}
                            onChange={(e) => handleWorksheetCellChange(idx, 'loanDeduction', Number(e.target.value))}
                            aria-label={`Loan deduction for ${row.fullName}`}
                            className="w-24 px-1.5 py-1 text-right font-mono text-xs border border-slate-200 rounded bg-white"
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <input
                            type="number"
                            min={0}
                            value={row.developmentLevy}
                            onChange={(e) => handleWorksheetCellChange(idx, 'developmentLevy', Number(e.target.value))}
                            aria-label={`Development levy for ${row.fullName}`}
                            className="w-20 px-1.5 py-1 text-right font-mono text-xs border border-slate-200 rounded bg-white"
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-black text-[#174EA6] bg-[#EFF5FF]/60">
                          {formatMoney(row.monthlyNetSalary)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                          {formatMoney(row.employerPension)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                          {formatMoney(row.nsitf)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900">
                          {formatMoney(row.totalBenefit)}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              row.status === 'valid'
                                ? 'bg-[#EAF2FE] text-[#123D84]'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                            title={row.statusMessage}
                          >
                            {row.status === 'valid' ? 'Verified' : 'Unmatched'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-100/90 border-t-2 border-slate-300 font-mono text-xs font-bold text-slate-900">
                    <tr>
                      <td colSpan={6} className="py-3 px-3 uppercase tracking-wider text-[10px]">
                        Sheet 2 Totals ({worksheetSummary.headcount} Staff)
                      </td>
                      <td className="py-3 px-3 text-right">{formatMoney(worksheetSummary.totalMonthlyGrossEmolument)}</td>
                      <td colSpan={2}></td>
                      <td className="py-3 px-3 text-right">{formatMoney(worksheetSummary.totalPeriodGross)}</td>
                      <td></td>
                      <td className="py-3 px-3 text-right">{formatMoney(worksheetSummary.totalGrossWithLeave)}</td>
                      <td className="py-3 px-3 text-right text-rose-700">-{formatMoney(worksheetSummary.totalEmployeePension)}</td>
                      <td></td>
                      <td className="py-3 px-3 text-right text-rose-700">-{formatMoney(worksheetSummary.totalMonthlyTax)}</td>
                      <td colSpan={2} className="py-3 px-3 text-right text-rose-700">
                        -{formatMoney(worksheetSummary.totalOtherDeductions)}
                      </td>
                      <td className="py-3 px-3 text-right text-[#174EA6]">{formatMoney(worksheetSummary.totalNetpay)}</td>
                      <td className="py-3 px-3 text-right">{formatMoney(worksheetSummary.totalEmployerPension)}</td>
                      <td className="py-3 px-3 text-right">{formatMoney(worksheetSummary.nsitf)}</td>
                      <td className="py-3 px-3 text-right">{formatMoney(worksheetSummary.totalEmployerBenefits)}</td>
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-12 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <FileSpreadsheet className="w-6 h-6 text-[#174EA6]" />
              </div>
              <h3 className="text-sm font-bold text-slate-800">No Worksheet Data Loaded</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Download the 2-sheet Excel (.xlsx) Citadel Payroll Workbook (Summary + 31-column Payroll Schedule), upload your completed Excel/CSV file, or click &ldquo;Load Active CGCC Staff Data&rdquo; to preview calculations before committing to pay runs.
              </p>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => handleLoadSampleWorksheet()}
                  className="px-4 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold rounded-xl text-xs shadow-xs transition cursor-pointer"
                >
                  Load Active CGCC Staff Data
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate()}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition cursor-pointer"
                >
                  Download Excel (.xlsx) Template
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB CONTENT 2: SALARY STRUCTURES */}
      {activeTab === 'structures' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-xs text-slate-500">
              Configured compensation salary structures containing baseline pay, standard allowances, and mandatory deductions.
            </p>
            <button
              onClick={() => setIsTemplateModalOpen(true)}
              className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] px-3.5 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95"
            >
              <Plus className="w-4 h-4 text-white" />
              <span>Create Structure</span>
            </button>
          </div>

          {templates.length === 0 ? (
            <div className="bg-white rounded-xl border border-dashed border-slate-300 p-10 text-center">
              <p className="text-sm font-semibold text-slate-700">No salary structures configured yet</p>
              <p className="text-xs text-slate-500 mt-1">
                Create a grade structure to define basic pay, allowances, and statutory deduction rules.
              </p>
            </div>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 leading-snug">{tpl.name}</h3>
                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                        {tpl.description || 'Citadel baseline compensation model.'}
                      </p>
                    </div>
                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-[#EAF2FE] text-[#174EA6] border border-[#B5CFF7]">
                      Active
                    </span>
                  </div>

                  {/* Basic Salary */}
                  <div className="mt-4 p-3 bg-slate-50 rounded-xl border border-slate-100">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Basic Base Salary
                    </span>
                    <span className="text-lg font-black text-[#0B1F3A]">
                      {formatMoney(tpl.basic_salary)}
                    </span>
                  </div>

                  {/* Allowances Breakdown */}
                  <div className="mt-3 space-y-1.5">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Allowances ({tpl.allowances?.length || 0})
                    </span>
                    {tpl.allowances?.map((a, i) => (
                      <div key={i} className="flex justify-between text-xs text-slate-600">
                        <span>{a.name}</span>
                        <span className="font-semibold text-slate-800">{formatMoney(a.amount)}</span>
                      </div>
                    ))}
                  </div>

                  {/* Deductions Breakdown */}
                  <div className="mt-3 pt-3 border-t border-slate-100 space-y-1.5">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Statutory Deductions ({tpl.deductions?.length || 0})
                    </span>
                    {tpl.deductions?.map((d, i) => (
                      <div key={i} className="flex justify-between text-xs text-rose-600">
                        <span>{d.name}</span>
                        <span className="font-semibold">
                          {d.is_percentage ? `-${Number(d.amount || 0)}%` : `-${formatMoney(d.amount)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">
                    Assigned to {assignments.filter((a) => a.salary_template_id === tpl.id).length} staff
                  </span>
                  <button
                    onClick={() => {
                      setAssignmentForm({
                        ...assignmentForm,
                        salary_template_id: tpl.id,
                      });
                      setIsAssignmentModalOpen(true);
                    }}
                    className="text-xs font-bold text-[#174EA6] hover:underline cursor-pointer"
                  >
                    Assign Staff →
                  </button>
                </div>
              </div>
            ))}
          </div>
          )}
        </div>
      )}

      {/* TAB CONTENT 3: STAFF ASSIGNMENTS */}
      {activeTab === 'assignments' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-xs text-slate-500">
              Active employee assignments mapping staff to compensation structures and custom differentials.
            </p>
            <button
              onClick={() => setIsAssignmentModalOpen(true)}
              className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] px-3.5 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95"
            >
              <Plus className="w-4 h-4 text-white" />
              <span>Assign Structure</span>
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="py-3.5 px-4">Employee</th>
                    <th className="py-3.5 px-4">Assigned Structure</th>
                    <th className="py-3.5 px-4">Effective Date</th>
                    <th className="py-3.5 px-4 text-right">Applicable Basic</th>
                    <th className="py-3.5 px-4 text-center">Status</th>
                    <th className="py-3.5 px-4">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {assignments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-xs text-slate-500">
                        No staff salary assignments recorded yet. Use &ldquo;Assign Structure&rdquo; to enroll staff.
                      </td>
                    </tr>
                  ) : (
                    assignments.map((asgn) => {
                    const basic =
                      asgn.basic_salary ??
                      asgn.override_basic_salary ??
                      asgn.salary_template?.basic_salary ??
                      0;
                    return (
                      <tr key={asgn.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900">
                            {asgn.employee?.name || asgn.employee_id}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {asgn.employee?.staff_id} · {asgn.employee?.department_name}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-semibold text-slate-800">
                            {asgn.salary_template?.name || asgn.salary_template_id}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-700">
                          {asgn.effective_date}
                        </td>
                        <td className="py-3.5 px-4 text-right font-black text-[#0B1F3A]">
                          {formatMoney(basic)}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-[#EAF2FE] text-[#123D84]">
                            Active
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-slate-500 text-[11px]">
                          {asgn.notes || '—'}
                        </td>
                      </tr>
                    );
                  })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 5: LOANS & ADVANCES */}
      {activeTab === 'loans' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-blue-50/50 border border-blue-200/70 rounded-xl p-4">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#0B1F3A]">
                {payrollPerms.canManagePayroll
                  ? 'Active loans are automatically deducted in Column 15 (Loan Deduction) when you run payroll.'
                  : 'Apply for a staff loan or advance and track your monthly payroll repayments here.'}
              </p>
              <p className="text-[11px] text-slate-600">
                {payrollPerms.canManagePayroll
                  ? 'Step 1: Issue or approve a staff loan → Step 2: Monthly installments automatically reduce each pay cycle until paid off.'
                  : 'Once approved by your supervisor and HR, monthly repayments are deducted automatically from your salary.'}
              </p>
            </div>
            {payrollPerms.canRequestLoan && (
              <button
                onClick={() => {
                  const selfEmp = employees.find(
                    (emp) =>
                      String(emp.id) === String(currentUser?.employeeId || currentUser?.id) ||
                      (currentUser?.staffId && emp.staffId === currentUser.staffId)
                  );
                  if (!payrollPerms.canManagePayroll) {
                    setLoanForm((prev) => ({
                      ...prev,
                      employee_id: String(selfEmp?.id || currentUser?.employeeId || currentUser?.id || ''),
                    }));
                  }
                  setLoanFormError(null);
                  setIsLoanModalOpen(true);
                }}
                className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] px-3.5 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95 shrink-0"
              >
                <Plus className="w-4 h-4 text-white" />
                <span>{payrollPerms.canManagePayroll ? 'Issue Staff Loan' : 'Apply for Staff Loan'}</span>
              </button>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="py-3.5 px-4">Loan Code & Staff</th>
                    <th className="py-3.5 px-4">Loan Purpose</th>
                    <th className="py-3.5 px-4 text-right">Principal</th>
                    <th className="py-3.5 px-4 text-right">Monthly Installment</th>
                    <th className="py-3.5 px-4 text-center">Tenure Progress</th>
                    <th className="py-3.5 px-4 text-right">Remaining Balance</th>
                    <th className="py-3.5 px-4 text-center">Status</th>
                    <th className="py-3.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loans.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-xs text-slate-500">
                        No staff loans or advances recorded yet.
                      </td>
                    </tr>
                  ) : (
                    loans.map((loan) => (
                    <tr key={loan.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900">{loan.loan_number || loan.loan_reference || `LN-${loan.id}`}</div>
                        <div className="text-[11px] text-slate-500">
                          {loan.employee?.name || loan.employee?.full_name || loan.employee_id} · {loan.employee?.staff_id}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-medium text-slate-800">{loan.loan_type}</td>
                      <td className="py-3.5 px-4 text-right font-semibold text-slate-900">
                        {formatMoney(Number(loan.principal_amount))}
                      </td>
                      <td className="py-3.5 px-4 text-right font-medium text-rose-600">
                        -{formatMoney(Number(loan.monthly_installment ?? loan.installment_amount ?? 0))} / mo
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span className="font-mono text-slate-700">
                          {loan.paid_installments ?? 0} / {loan.total_installments ?? loan.installment_count ?? 1} mos
                        </span>
                        <div className="w-20 bg-slate-200 h-1.5 rounded-full mx-auto mt-1 overflow-hidden">
                          <div
                            className="bg-[#174EA6] h-full rounded-full"
                            style={{
                              width: `${Math.min(100, (((loan.paid_installments ?? 0) / (loan.total_installments ?? loan.installment_count ?? 1)) * 100))}%`,
                            }}
                          />
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-black text-slate-900">
                        {formatMoney(Number(loan.remaining_balance ?? loan.principal_amount ?? 0))}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide ${
                            loan.status === 'active'
                              ? 'bg-[#EAF2FE] text-[#123D84]'
                              : ['pending', 'pending_supervisor', 'pending_final'].includes(String(loan.status))
                              ? 'bg-[#EDF3FB] text-[#174EA6]'
                              : loan.status === 'rejected'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {loan.status === 'active'
                            ? 'Active (Deducting)'
                            : String(loan.status) === 'pending_supervisor'
                            ? 'Waiting for Manager'
                            : String(loan.status) === 'pending_final'
                            ? 'Waiting for Final Approval'
                            : String(loan.status) === 'pending'
                            ? 'Waiting for Approval'
                            : String(loan.status) === 'closed' || String(loan.status) === 'paid'
                            ? 'Paid Off'
                            : String(loan.status) === 'rejected'
                            ? 'Declined'
                            : String(loan.status).replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {payrollPerms.canApproveLoan &&
                          ['pending', 'pending_supervisor', 'pending_final'].includes(String(loan.status)) &&
                          String(loan.employee_id) !== String(currentUser?.employeeId || currentUser?.id || '') && (
                            <div className="inline-flex items-center gap-1.5">
                              {String(loan.status) === 'pending_supervisor' && (
                                <button
                                  type="button"
                                  onClick={() => handleApproveLoan(loan.id, 'supervisor')}
                                  className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                                >
                                  Supervisor Approve
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleApproveLoan(loan.id, 'final')}
                                className="px-2.5 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] text-white border border-[#174EA6] rounded-lg text-[11px] font-bold shadow-xs transition-colors cursor-pointer"
                              >
                                Final Approve
                              </button>
                            </div>
                          )}
                        {payrollPerms.canManagePayroll &&
                          loan.status === 'active' &&
                          payrollRepository.settleLoan && (
                            <button
                              type="button"
                              onClick={() => void handleSettleLoan(loan)}
                              className="px-2.5 py-1 bg-white hover:bg-slate-50 text-[#174EA6] border border-blue-200 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                              title="Record full early/offboarding payoff and close remaining installments"
                            >
                              Settle Early
                            </button>
                          )}
                      </td>
                    </tr>
                  ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 6: DEDUCTIONS & PROVIDENT FUND */}
      {activeTab === 'deductions' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Custom Recurring Deductions */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Custom Staff Deductions</h3>
                  <p className="text-xs text-slate-500">
                    Cooperative dues, voluntary savings, union contributions.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsDeductionModalOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-bold rounded-xl cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Deduction</span>
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-400">
                    <tr>
                      <th className="p-2.5">Staff</th>
                      <th className="p-2.5">Deduction Title</th>
                      <th className="p-2.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {deductions.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-6 text-center text-xs text-slate-400">
                          No custom recurring staff deductions configured.
                        </td>
                      </tr>
                    ) : (
                      deductions.map((d) => (
                        <tr key={d.id}>
                          <td className="p-2.5 font-bold text-slate-900">
                            {(d.employee as any)?.full_name || d.employee?.name || d.employee_id}
                          </td>
                          <td className="p-2.5">{d.reason || d.title || d.deduction_type || 'Custom Deduction'}</td>
                          <td className="p-2.5 text-right font-bold text-rose-600 tabular-nums">
                            {d.is_percentage || d.calculation_type === 'percent'
                              ? `-${Number(d.amount || 0)}%`
                              : `-${formatMoney(d.amount)}`}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Provident Fund & Pension Pool */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Provident Fund &amp; Pension Pool</h3>
                  <p className="text-xs text-slate-500">
                    {statutoryRates.pensionEmployeePercent}% Employee contribution matched by {statutoryRates.pensionEmployerPercent}% Employer contribution
                    {statutoryRates.nhfEnabled ? ` · NHF ${statutoryRates.nhfRatePercent}%` : ''}.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-400">
                    <tr>
                      <th className="p-2.5">Staff</th>
                      <th className="p-2.5 text-right">Employee ({statutoryRates.pensionEmployeePercent}%)</th>
                      <th className="p-2.5 text-right">Employer ({statutoryRates.pensionEmployerPercent}%)</th>
                      <th className="p-2.5 text-right">Cumulative Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {providentFunds.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-xs text-slate-400">
                          No provident fund balances accrued yet. Finalize a pay run to accrue contributions.
                        </td>
                      </tr>
                    ) : (
                      providentFunds.map((pf) => (
                        <tr key={pf.id}>
                          <td className="p-2.5 font-bold text-slate-900">
                            {pf.employee?.full_name || pf.employee?.name || pf.employee_id}
                          </td>
                          <td className="p-2.5 text-right font-medium text-slate-700 tabular-nums">
                            {formatMoney(pf.total_employee_contribution)}
                          </td>
                          <td className="p-2.5 text-right font-medium text-[#174EA6] tabular-nums">
                            {formatMoney(pf.total_employer_contribution)}
                          </td>
                          <td className="p-2.5 text-right font-bold text-[#0B1F3A] tabular-nums">
                            {formatMoney(pf.current_balance)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Discretionary & Performance Bonuses */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Employee Bonuses &amp; Incentives</h3>
                <p className="text-xs text-slate-500">
                  Bonuses dated inside a pay run period automatically accrue into gross salary.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBonusModalOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0B1F3A] hover:bg-[#174EA6] text-white text-xs font-bold rounded-xl cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Record Bonus</span>
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-400">
                  <tr>
                    <th className="p-2.5">Staff</th>
                    <th className="p-2.5">Bonus Title</th>
                    <th className="p-2.5">Bonus Date</th>
                    <th className="p-2.5 text-right">Amount</th>
                    <th className="p-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bonuses.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-slate-400">
                        No discretionary bonuses recorded yet.
                      </td>
                    </tr>
                  ) : (
                    bonuses.map((b) => (
                      <tr key={b.id}>
                        <td className="p-2.5 font-bold text-slate-900">
                          {b.employee?.full_name || b.employee?.name || b.employee_id}
                        </td>
                        <td className="p-2.5">{b.title || b.bonus_name}</td>
                        <td className="p-2.5 font-mono text-slate-600">{b.bonus_date}</td>
                        <td className="p-2.5 text-right font-black text-[#174EA6]">
                          +{formatMoney(Number(b.amount || 0))}
                        </td>
                        <td className="p-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteBonus(String(b.id))}
                            className="px-2 py-1 text-[11px] font-bold text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 1: PAY RUN GENERATION WIZARD (WITH CHEVRON STEPPER DESIGN)
         ========================================================================= */}
      {isPayRunModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Generate Pay Run Cycle</h2>
                <p className="text-xs text-slate-500">
                  Automated computation of basic pay, allowances, statutory PAYE, loan deductions, and PF.
                </p>
              </div>
              <button
                onClick={() => setIsPayRunModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* User-Approved Chevron Stepper */}
            <ChevronStepper
              steps={wizardSteps}
              currentStep={wizardStep}
              onStepClick={(step) => setWizardStep(step)}
              variant="detailed"
            />

            {/* Step 1: Select Period & Parameters */}
            {wizardStep === 1 && (
              <div className="space-y-4 animate-fade-in text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Payroll Month &amp; Year</label>
                    <input
                      type="month"
                      aria-label="Payroll Month and Year"
                      value={wizardData.period_start.slice(0, 7)}
                      onChange={(e) => {
                        const [yStr, mStr] = e.target.value.split('-');
                        const y = Number(yStr);
                        const m = Number(mStr);
                        if (!y || !m) return;
                        const lastDay = new Date(y, m, 0).getDate();
                        const label = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
                        setWizardData({
                          ...wizardData,
                          title: `${label} Monthly Payroll Run`,
                          period_start: `${y}-${String(m).padStart(2, '0')}-01`,
                          period_end: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
                          pay_date: `${y}-${String(m).padStart(2, '0')}-${String(Math.min(28, lastDay)).padStart(2, '0')}`,
                          days_in_month: lastDay,
                        });
                      }}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#174EA6]/25"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Number of Days in the Month
                    </label>
                    <input
                      type="number"
                      aria-label="Number of Days in the Month"
                      min={1}
                      max={31}
                      value={wizardData.days_in_month}
                      onChange={(e) =>
                        setWizardData({
                          ...wizardData,
                          days_in_month: Math.max(1, Math.min(31, Number(e.target.value) || 30)),
                        })
                      }
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Pay Run Cycle Title</label>
                  <input
                    type="text"
                    value={wizardData.title}
                    onChange={(e) => setWizardData({ ...wizardData, title: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-[#174EA6]/25"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Period Start</label>
                    <input
                      type="date"
                      value={wizardData.period_start}
                      onChange={(e) => {
                        const nextStart = e.target.value;
                        const s = Date.parse(nextStart);
                        const end = Date.parse(wizardData.period_end);
                        const span =
                          Number.isFinite(s) && Number.isFinite(end) && end >= s
                            ? Math.max(1, Math.min(31, Math.round((end - s) / 86400000) + 1))
                            : wizardData.days_in_month;
                        setWizardData({ ...wizardData, period_start: nextStart, days_in_month: span });
                      }}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Period End</label>
                    <input
                      type="date"
                      value={wizardData.period_end}
                      onChange={(e) => {
                        const nextEnd = e.target.value;
                        const s = Date.parse(wizardData.period_start);
                        const end = Date.parse(nextEnd);
                        const span =
                          Number.isFinite(s) && Number.isFinite(end) && end >= s
                            ? Math.max(1, Math.min(31, Math.round((end - s) / 86400000) + 1))
                            : wizardData.days_in_month;
                        setWizardData({ ...wizardData, period_end: nextEnd, days_in_month: span });
                      }}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Scheduled Pay Date</label>
                  <input
                    type="date"
                    value={wizardData.pay_date}
                    onChange={(e) => setWizardData({ ...wizardData, pay_date: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
              </div>
            )}

            {/* Step 2: Employee Scope & Structure Details */}
            {wizardStep === 2 && (
              <div className="space-y-4 animate-fade-in text-xs">
                {/* Clear 2-option scope selector */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setWizardScopeMode('all');
                      setWizardExcludedIds([]);
                    }}
                    className={`text-left p-3.5 rounded-xl border transition cursor-pointer ${
                      wizardScopeMode === 'all'
                        ? 'bg-blue-50/70 border-[#174EA6] ring-2 ring-[#174EA6]/15'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-slate-900">All Active Staff (Monthly Run)</div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Include all assigned staff by default; uncheck anyone to skip or adjust Days Worked.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWizardScopeMode('single');
                      if (!wizardSingleEmployeeId && wizardEligibleEmployees[0]) {
                        setWizardSingleEmployeeId(wizardEligibleEmployees[0].id);
                      }
                    }}
                    className={`text-left p-3.5 rounded-xl border transition cursor-pointer ${
                      wizardScopeMode === 'single'
                        ? 'bg-blue-50/70 border-[#174EA6] ring-2 ring-[#174EA6]/15'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold text-slate-900">Single Employee (Custom Days / Mid-Month)</div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Run payroll for 1 person (for example someone leaving mid-month after 15 days).
                    </p>
                  </button>
                </div>

                <div className="p-3 bg-[#EDF4FC] border border-[#B5CFF7] rounded-xl text-[#0B1F3A]">
                  <div className="font-bold">Active Staff Eligibility Check</div>
                  <p className="mt-0.5 text-[11px] text-slate-600 leading-relaxed">
                    You can also fine-tune Days Worked, Leave Allowance, Effective Tax Rate (ETR %), Voluntary Pension, and Development Levy for each employee right after creating the draft.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Selected for This Run
                    </span>
                    <span className="text-xl font-black text-slate-900">
                      {wizardSummary.eligibleCount}
                    </span>
                    {wizardSummary.unassignedCount > 0 && (
                      <span className="text-[10px] text-[#174EA6] font-semibold block mt-0.5">
                        {wizardSummary.unassignedCount} active staff need a salary structure
                      </span>
                    )}
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Active Loans To Deduct
                    </span>
                    <span className="text-xl font-black text-slate-900">
                      {wizardSummary.activeLoanCount}
                    </span>
                  </div>
                </div>

                {wizardEligibleEmployees.length > 0 && wizardScopeMode === 'single' && (
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                    <div>
                      <label htmlFor="wizard-single-emp-select" className="block font-bold text-slate-700 mb-1">
                        Choose Employee
                      </label>
                      <select
                        id="wizard-single-emp-select"
                        aria-label="Choose single employee for payroll run"
                        value={wizardSingleEmployeeId || wizardEligibleEmployees[0]?.id || ''}
                        onChange={(e) => setWizardSingleEmployeeId(e.target.value)}
                        className="w-full p-2.5 bg-white border border-slate-300 rounded-xl text-xs font-medium text-slate-900"
                      >
                        {wizardEligibleEmployees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.lastName}, {emp.firstName} ({emp.staffId}) — {emp.departmentName}
                          </option>
                        ))}
                      </select>
                    </div>
                    {(() => {
                      const targetEmp =
                        wizardEligibleEmployees.find((e) => e.id === (wizardSingleEmployeeId || wizardEligibleEmployees[0]?.id)) ||
                        wizardEligibleEmployees[0];
                      if (!targetEmp) return null;
                      const daysVal = wizardCustomDaysWorked[targetEmp.id] ?? wizardData.days_in_month;
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                          <div>
                            <label
                              htmlFor="wizard-single-days-input"
                              className="block font-bold text-slate-700"
                            >
                              Number of Days Worked (out of {wizardData.days_in_month} days)
                            </label>
                            <span className="text-[11px] text-slate-500">
                              Example: enter <strong>15</strong> for someone who worked half the month.
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              id="wizard-single-days-input"
                              type="number"
                              aria-label={`Initial days worked for ${targetEmp.lastName}, ${targetEmp.firstName}`}
                              min={0}
                              max={wizardData.days_in_month}
                              value={daysVal}
                              onChange={(e) =>
                                setWizardCustomDaysWorked((prev) => ({
                                  ...prev,
                                  [targetEmp.id]: Math.max(0, Math.min(wizardData.days_in_month, Number(e.target.value) || 0)),
                                }))
                              }
                              className="w-20 px-2.5 py-2 bg-white border border-blue-300 rounded-lg text-right font-mono text-sm font-bold text-slate-900"
                            />
                            <span className="text-xs font-semibold text-slate-500">/ {wizardData.days_in_month} days</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {wizardEligibleEmployees.length > 0 && wizardScopeMode === 'all' && (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-700">
                        Included Employees ({wizardSelectedEmployees.length} of {wizardEligibleEmployees.length})
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={wizardStaffSearch}
                          onChange={(e) => setWizardStaffSearch(e.target.value)}
                          placeholder="Filter staff..."
                          aria-label="Filter employees in payroll wizard"
                          className="w-36 px-2 py-1 bg-white border border-slate-200 rounded-md text-[11px] text-slate-800"
                        />
                        <button
                          type="button"
                          onClick={() => setWizardExcludedIds([])}
                          className="text-[11px] font-semibold text-[#174EA6] hover:underline cursor-pointer"
                        >
                          Select All
                        </button>
                      </div>
                    </div>
                    <div className="max-h-44 overflow-y-auto divide-y divide-slate-100">
                      {wizardEligibleEmployees
                        .filter((emp) => {
                          const q = wizardStaffSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            `${emp.lastName} ${emp.firstName}`.toLowerCase().includes(q) ||
                            (emp.staffId || '').toLowerCase().includes(q)
                          );
                        })
                        .map((emp) => {
                        const isIncluded = !wizardExcludedIds.includes(emp.id);
                        const daysVal = wizardCustomDaysWorked[emp.id] ?? wizardData.days_in_month;
                        return (
                          <div key={emp.id} className="px-3 py-2 flex items-center justify-between gap-2 hover:bg-slate-50">
                            <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                              <input
                                type="checkbox"
                                checked={isIncluded}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setWizardExcludedIds((prev) => prev.filter((id) => id !== emp.id));
                                  } else {
                                    setWizardExcludedIds((prev) => [...prev, emp.id]);
                                  }
                                }}
                                className="rounded border-slate-300 text-[#174EA6]"
                              />
                              <span className="font-semibold text-slate-800 truncate">
                                {emp.lastName}, {emp.firstName}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400">{emp.staffId}</span>
                            </label>
                            {isIncluded && (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] text-slate-500">Days worked:</span>
                                <input
                                  type="number"
                                  aria-label={`Initial days worked for ${emp.lastName}, ${emp.firstName}`}
                                  min={0}
                                  max={wizardData.days_in_month}
                                  value={daysVal}
                                  onChange={(e) =>
                                    setWizardCustomDaysWorked((prev) => ({
                                      ...prev,
                                      [emp.id]: Math.max(0, Math.min(wizardData.days_in_month, Number(e.target.value) || 0)),
                                    }))
                                  }
                                  className="w-14 px-1.5 py-0.5 bg-blue-50/70 border border-blue-200 rounded text-right font-mono text-[11px] text-slate-900"
                                />
                                <span className="text-[10px] text-slate-400">/ {wizardData.days_in_month}</span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Step 3: Verify Calculations & Totals */}
            {wizardStep === 3 && (
              <div className="space-y-4 animate-fade-in text-xs">
                <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-2">
                  <div className="flex justify-between text-slate-700">
                    <span>Estimated Baseline Basic Pay</span>
                    <span className="font-bold text-slate-900">{formatMoney(wizardSummary.totalBasic)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Estimated Total Allowances (Housing &amp; Transport)</span>
                    <span className="font-bold text-[#174EA6]">+{formatMoney(wizardSummary.totalAllowances)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Gross Payroll Payout</span>
                    <span className="font-bold text-slate-900">{formatMoney(wizardSummary.totalGross)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700 border-t border-slate-200 pt-2">
                    <span>Statutory Taxes (PAYE) & Pension</span>
                    <span className="font-bold text-rose-600">-{formatMoney(wizardSummary.totalStatutoryDeductions)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Monthly Loan Installment Deductions</span>
                    <span className="font-bold text-rose-600">-{formatMoney(wizardSummary.totalLoanDeductions)}</span>
                  </div>
                  {wizardSummary.totalOtherDeductions > 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Other Recurring Staff Deductions</span>
                      <span className="font-bold text-rose-600">-{formatMoney(wizardSummary.totalOtherDeductions)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-900 border-t border-slate-300 pt-2 text-sm font-black">
                    <span>Estimated Net Disbursement</span>
                    <span className="text-[#174EA6]">{formatMoney(wizardSummary.totalNet)}</span>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Next: the 18-column Citadel Payroll Schedule will open automatically so you can enter per-person <strong>ETR %</strong>, <strong>Leave Allowance</strong>, <strong>Voluntary Pension</strong>, <strong>Development Levy</strong>, or adjust <strong>Days Worked</strong> before submitting for approval.
                </p>
              </div>
            )}

            {/* Step 4: Finish & Confirm */}
            {wizardStep === 4 && (
              <div className="space-y-4 animate-fade-in text-xs text-center py-4">
                <div className="w-12 h-12 rounded-full bg-[#EFF6FF] text-[#174EA6] flex items-center justify-center mx-auto mb-2 border border-blue-200">
                  <Check className="w-6 h-6 stroke-[3] text-[#174EA6]" />
                </div>
                <h3 className="text-base font-bold text-slate-900">Ready to Generate Draft Pay Run</h3>
                <p className="text-slate-500 max-w-md mx-auto leading-relaxed">
                  Your draft will open right into the <strong>18-column Citadel Payroll Schedule</strong>. Nothing is sent or locked until you review, edit any per-person figures, and click <strong>Submit for Approval</strong>.
                </p>
              </div>
            )}

            {/* Modal Footer Controls */}
            <div className="flex items-center justify-between border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => {
                  if (wizardStep > 1) setWizardStep(wizardStep - 1);
                  else setIsPayRunModalOpen(false);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition-colors cursor-pointer"
              >
                {wizardStep > 1 ? '← Back' : 'Cancel'}
              </button>

              {wizardStep < 4 ? (
                <button
                  type="button"
                  onClick={() => setWizardStep(wizardStep + 1)}
                  className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] rounded-xl text-xs flex items-center gap-1 shadow-xs transition-all cursor-pointer active:scale-95"
                >
                  <span>Next Step</span>
                  <ChevronRight className="w-4 h-4 text-white" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleGeneratePayRun}
                  className="px-6 py-2.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-black border border-[#174EA6] rounded-xl text-xs shadow-sm transition-all flex items-center gap-2 cursor-pointer active:scale-95"
                >
                  <CheckCircle2 className="w-4 h-4 text-white" />
                  <span>Generate Pay Run Draft</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 2: ADD SALARY STRUCTURE
         ========================================================================= */}
      {isTemplateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-slate-900">Create Salary Structure</h2>
              <button
                onClick={() => setIsTemplateModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateStructure} noValidate className="space-y-4 text-xs">
              {structureFormError && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 font-medium">
                  {structureFormError}
                </div>
              )}
              {/* Quick Load Citadel / CGCC Standard Presets */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#174EA6] shrink-0" />
                  <span className="text-[11px] font-medium text-slate-700">
                    Type Total Monthly Gross below to auto-split <strong>40% Basic / 30% Housing / 30% Transport</strong>.
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setStructureGrossInput(300000);
                      setStructureForm({
                        name: 'Citadel Standard Structure (40/30/30)',
                        basic_salary: 120000,
                        description: 'Approved Citadel Payroll Template split: Basic (40%), Housing (30%), Transport (30%), Employee Pension (8%), Employer Pension (10%), NSITF (1%).',
                        allowances: [
                          { name: 'Housing Allowance (30%)', amount: 90000 },
                          { name: 'Transport Allowance (30%)', amount: 90000 },
                        ],
                        deductions: [
                          { name: 'Employee Pension Contribution (8%)', amount: 8, is_percentage: true },
                        ],
                      });
                    }}
                    className="px-2.5 py-1.5 bg-[#0B1F3A] hover:bg-slate-800 text-white font-bold rounded-lg text-[10px] shrink-0 cursor-pointer shadow-xs transition"
                  >
                    Citadel 40/30/30 Preset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStructureGrossInput(750000);
                      setStructureForm({
                        name: 'CGCC Standard Structure (40/25/15/10/10)',
                        basic_salary: 300000,
                        description: 'CGCC standard breakdown: Basic (40%), Housing (25%), Transport (15%), Utility/Medical (10%), Other/Meal (10%), Statutory PAYE, Pension (8% EE / 10% ER).',
                        allowances: [
                          { name: 'Housing Allowance (25%)', amount: 187500 },
                          { name: 'Transport Allowance (15%)', amount: 112500 },
                          { name: 'Utility & Medical Allowance (10%)', amount: 75000 },
                          { name: 'Other / Meal Allowance (10%)', amount: 75000 },
                        ],
                        deductions: [
                          { name: 'Statutory PAYE Tax (10%)', amount: 10, is_percentage: true },
                          { name: 'Employee Pension Contribution (8%)', amount: 8, is_percentage: true },
                        ],
                      });
                    }}
                    className="px-2.5 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold rounded-lg text-[10px] shrink-0 cursor-pointer shadow-xs transition"
                  >
                    Load CGCC Preset
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Structure / Template Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Media & Technology Specialist (Grade 3)"
                  value={structureForm.name}
                  onChange={(e) => setStructureForm({ ...structureForm, name: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                />
              </div>

              {/* Simple Total Monthly Gross -> Auto 40 / 30 / 30 Split */}
              <div className="p-3.5 bg-blue-50/50 border border-blue-200/80 rounded-xl space-y-3">
                <div>
                  <label htmlFor="structure-total-gross" className="block font-bold text-[#0B1F3A] mb-1">
                    Total Monthly Gross Salary (₦) — Auto-Splits 40% / 30% / 30%
                  </label>
                  <input
                    id="structure-total-gross"
                    type="number"
                    min={0}
                    step="0.01"
                    value={structureGrossInput}
                    onChange={(e) => applyCitadelGrossSplit(Number(e.target.value) || 0)}
                    className="w-full p-2.5 bg-white border border-blue-300 rounded-xl font-mono text-sm font-bold text-slate-900"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label htmlFor="structure-basic-salary" className="block font-bold text-slate-700 mb-1">
                      Basic (40%) (₦)
                    </label>
                    <input
                      id="structure-basic-salary"
                      type="number"
                      required
                      value={structureForm.basic_salary}
                      onChange={(e) => {
                        const basic = Number(e.target.value) || 0;
                        const housing = Number(structureForm.allowances.find((a) => a.name.toLowerCase().includes('hous'))?.amount || 0);
                        const transport = Number(structureForm.allowances.find((a) => a.name.toLowerCase().includes('trans'))?.amount || 0);
                        setStructureGrossInput(Math.round((basic + housing + transport) * 100) / 100);
                        setStructureForm({ ...structureForm, basic_salary: basic });
                      }}
                      className="w-full p-2 bg-white border border-slate-200 rounded-lg font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="structure-housing" className="block font-bold text-slate-700 mb-1">
                      Housing (30%) (₦)
                    </label>
                    <input
                      id="structure-housing"
                      type="number"
                      min={0}
                      value={structureForm.allowances.find((a) => a.name.toLowerCase().includes('hous'))?.amount ?? 0}
                      onChange={(e) => {
                        const housing = Number(e.target.value) || 0;
                        const transport = Number(structureForm.allowances.find((a) => a.name.toLowerCase().includes('trans'))?.amount || 0);
                        const rest = structureForm.allowances.filter(
                          (a) => !a.name.toLowerCase().includes('hous') && !a.name.toLowerCase().includes('trans')
                        );
                        setStructureGrossInput(Math.round((structureForm.basic_salary + housing + transport) * 100) / 100);
                        setStructureForm({
                          ...structureForm,
                          allowances: [
                            { name: 'Housing Allowance (30%)', amount: housing },
                            { name: 'Transport Allowance (30%)', amount: transport },
                            ...rest,
                          ],
                        });
                      }}
                      className="w-full p-2 bg-white border border-slate-200 rounded-lg font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="structure-transport" className="block font-bold text-slate-700 mb-1">
                      Transport (30%) (₦)
                    </label>
                    <input
                      id="structure-transport"
                      type="number"
                      min={0}
                      value={structureForm.allowances.find((a) => a.name.toLowerCase().includes('trans'))?.amount ?? 0}
                      onChange={(e) => {
                        const transport = Number(e.target.value) || 0;
                        const housing = Number(structureForm.allowances.find((a) => a.name.toLowerCase().includes('hous'))?.amount || 0);
                        const rest = structureForm.allowances.filter(
                          (a) => !a.name.toLowerCase().includes('hous') && !a.name.toLowerCase().includes('trans')
                        );
                        setStructureGrossInput(Math.round((structureForm.basic_salary + housing + transport) * 100) / 100);
                        setStructureForm({
                          ...structureForm,
                          allowances: [
                            { name: 'Housing Allowance (30%)', amount: housing },
                            { name: 'Transport Allowance (30%)', amount: transport },
                            ...rest,
                          ],
                        });
                      }}
                      className="w-full p-2 bg-white border border-slate-200 rounded-lg font-mono text-slate-900"
                    />
                  </div>
                </div>

                {(() => {
                  const totalAllow = structureForm.allowances.reduce((s, a) => s + Number(a.amount || 0), 0);
                  const totalG = Number(structureForm.basic_salary || 0) + totalAllow;
                  return (
                    <div className="pt-2 border-t border-blue-200/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-700">
                      <span>Employee Pension (8%): <strong>{formatMoney(totalG * 0.08)}</strong></span>
                      <span>Employer Pension (10%): <strong>{formatMoney(totalG * 0.1)}</strong></span>
                      <span>NSITF (1%): <strong>{formatMoney(totalG * 0.01)}</strong></span>
                    </div>
                  );
                })()}
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Description / Grade Level</label>
                <textarea
                  rows={2}
                  placeholder="Optional notes (e.g., Grade Level or Department)"
                  value={structureForm.description}
                  onChange={(e) => setStructureForm({ ...structureForm, description: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsTemplateModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] rounded-xl shadow-xs cursor-pointer active:scale-95 transition"
                >
                  Save Structure
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 3: ASSIGN STRUCTURE TO STAFF
         ========================================================================= */}
      {isAssignmentModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-slate-900">Assign Salary Structure</h2>
              <button
                onClick={() => setIsAssignmentModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAssignStructure} noValidate className="space-y-4 text-xs">
              {assignmentFormError && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 font-medium">
                  {assignmentFormError}
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Select Employee</label>
                <select
                  required
                  value={assignmentForm.employee_id}
                  onChange={(e) =>
                    setAssignmentForm({ ...assignmentForm, employee_id: e.target.value })
                  }
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                >
                  <option value="">-- Choose Employee --</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.firstName} {emp.lastName} ({emp.staffId}) - {emp.departmentName}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Salary Structure</label>
                <select
                  required
                  value={assignmentForm.salary_template_id}
                  onChange={(e) =>
                    setAssignmentForm({ ...assignmentForm, salary_template_id: e.target.value })
                  }
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                >
                  <option value="">-- Choose Structure --</option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} (Basic: ₦{tpl.basic_salary.toLocaleString()})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Effective Date</label>
                  <input
                    type="date"
                    required
                    value={assignmentForm.effective_date}
                    onChange={(e) =>
                      setAssignmentForm({ ...assignmentForm, effective_date: e.target.value })
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Override Basic Pay (Optional)
                  </label>
                  <input
                    type="number"
                    placeholder="Leave empty to use base"
                    value={assignmentForm.override_basic_salary}
                    onChange={(e) =>
                      setAssignmentForm({
                        ...assignmentForm,
                        override_basic_salary: e.target.value,
                      })
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsAssignmentModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] rounded-xl shadow-xs cursor-pointer active:scale-95 transition"
                >
                  Confirm Assignment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 4: ISSUE STAFF LOAN
         ========================================================================= */}
      {isLoanModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-slate-900">Issue Staff Loan / Advance</h2>
              <button
                onClick={() => setIsLoanModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateLoan} noValidate className="space-y-4 text-xs">
              {loanFormError && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 font-medium">
                  {loanFormError}
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Employee</label>
                {payrollPerms.canManagePayroll ? (
                  <select
                    required
                    value={loanForm.employee_id}
                    onChange={(e) => setLoanForm({ ...loanForm, employee_id: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  >
                    <option value="">-- Choose Employee --</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.firstName} {emp.lastName} ({emp.staffId})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="w-full p-2.5 bg-slate-100 border border-slate-200 rounded-xl font-semibold text-slate-800">
                    {currentUser.name} ({currentUser.staffId || 'Self'})
                  </div>
                )}
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Loan / Advance Type</label>
                <input
                  type="text"
                  required
                  value={loanForm.loan_type}
                  onChange={(e) => setLoanForm({ ...loanForm, loan_type: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Principal Amount (₦)</label>
                  <input
                    type="number"
                    required
                    value={loanForm.principal_amount}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      const inst = Number(loanForm.total_installments) || 1;
                      setLoanForm({
                        ...loanForm,
                        principal_amount: val,
                        monthly_installment: Math.round(val / inst),
                      });
                    }}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tenure (Months)</label>
                  <input
                    type="number"
                    required
                    value={loanForm.total_installments}
                    onChange={(e) => {
                      const inst = Number(e.target.value) || 1;
                      setLoanForm({
                        ...loanForm,
                        total_installments: inst,
                        monthly_installment: Math.round(loanForm.principal_amount / inst),
                      });
                    }}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Monthly Deduction (₦)</label>
                  <input
                    type="number"
                    readOnly
                    value={loanForm.monthly_installment}
                    className="w-full p-2.5 bg-slate-100 border border-slate-200 rounded-xl font-bold text-[#0B1F3A]"
                  />
                </div>
                <div>
                  <label htmlFor="loan-first-deduction-date" className="block font-bold text-slate-700 mb-1">
                    First Payroll Deduction Date
                  </label>
                  <input
                    id="loan-first-deduction-date"
                    type="date"
                    value={loanForm.first_installment_date}
                    onChange={(e) =>
                      setLoanForm({ ...loanForm, first_installment_date: e.target.value })
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
              </div>

              <div className="p-3 bg-blue-50/60 border border-blue-200 rounded-xl text-[11px] text-slate-700 leading-relaxed">
                <strong>Summary:</strong> {formatMoney(loanForm.principal_amount)} will be repaid in{' '}
                <strong>{loanForm.total_installments}</strong> monthly installments of{' '}
                <strong>{formatMoney(loanForm.monthly_installment)}</strong> starting{' '}
                <strong>{loanForm.first_installment_date || 'this month'}</strong> — automatically appearing in Column 15 (Loan Deduction) on payroll.
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsLoanModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] rounded-xl shadow-xs cursor-pointer active:scale-95 transition"
                >
                  Submit Application
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: APPROVED 18-COLUMN CITADEL PAYROLL SCHEDULE + EMPLOYER BENEFITS
         ========================================================================= */}
      {selectedRun && (
        <CitadelPayrollScheduleModal
          run={selectedRun}
          items={runPayslips}
          loading={loadingRunPayslips}
          employees={employees}
          assignments={assignments}
          currentUserId={currentUser?.userId || currentUser?.id}
          useMakerCheckerFlow={
            'submitPayrollRun' in payrollRepository && typeof payrollRepository.submitPayrollRun === 'function'
          }
          onClose={() => setSelectedRun(null)}
          onSaveItem={handleSaveScheduleItem}
          onAddEmployee={typeof payrollRepository.addPayrollRunItem === 'function' ? handleAddScheduleEmployee : undefined}
          onRemoveItem={typeof payrollRepository.removePayrollRunItem === 'function' ? handleRemoveScheduleItem : undefined}
          onSubmitRun={async (runId) => {
            await handleSubmitRun(runId);
            const refreshed = await payrollRepository.getPayrollRun(runId).catch(() => null);
            if (refreshed) {
              setSelectedRun(refreshed);
              if (Array.isArray(refreshed.items)) setRunPayslips(refreshed.items);
            }
          }}
          onApproveRun={async (runId) => {
            await handleApproveRun(runId);
            const refreshed = await payrollRepository.getPayrollRun(runId).catch(() => null);
            if (refreshed) {
              setSelectedRun(refreshed);
              if (Array.isArray(refreshed.items)) setRunPayslips(refreshed.items);
            }
          }}
          onRejectRun={async (runId, reason) => {
            await handleRejectRun(runId, reason);
            const refreshed = await payrollRepository.getPayrollRun(runId).catch(() => null);
            if (refreshed) {
              setSelectedRun(refreshed);
              if (Array.isArray(refreshed.items)) setRunPayslips(refreshed.items);
            }
          }}
          onFinalizeRun={async (runId) => {
            await handleFinalizeRun(runId);
            const refreshed = await payrollRepository.getPayrollRun(runId).catch(() => null);
            if (refreshed) {
              setSelectedRun(refreshed);
              if (Array.isArray(refreshed.items)) setRunPayslips(refreshed.items);
            }
          }}
          onCreateAdjustmentRun={
            payrollRepository.createAdjustmentRun
              ? async (parentRunId, payload) => {
                  const adjRun = await payrollRepository.createAdjustmentRun!(parentRunId, payload);
                  showNotification(`Adjustment payroll run ${adjRun.run_number || adjRun.id} created as draft.`);
                  await loadData();
                  await handleOpenRunBreakdown(adjRun);
                }
              : undefined
          }
          employeePensionRatePercent={statutoryRates.pensionEmployeePercent}
          employerPensionRatePercent={statutoryRates.pensionEmployerPercent}
          onMarkPaid={handleMarkPayslipPaid}
          onViewPayslip={(item) => setViewingPayslip(item)}
          onExportBankCsv={handleExportBankDisbursementCsv}
        />
      )}

      {/* MODAL: ADD CUSTOM DEDUCTION */}
      {isDeductionModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-slate-900">Add Custom Staff Deduction</h2>
              <button
                type="button"
                onClick={() => setIsDeductionModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateDeduction} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Employee *</label>
                <select
                  required
                  value={deductionForm.employee_id}
                  onChange={(e) => setDeductionForm({ ...deductionForm, employee_id: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                >
                  <option value="">Select Employee...</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.fullName} ({emp.staffId})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Deduction Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Staff Cooperative Savings"
                  value={deductionForm.title}
                  onChange={(e) => setDeductionForm({ ...deductionForm, title: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Amount *</label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={deductionForm.amount}
                    onChange={(e) => setDeductionForm({ ...deductionForm, amount: Number(e.target.value) })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Effective From *</label>
                  <input
                    type="date"
                    required
                    value={deductionForm.start_date}
                    onChange={(e) => setDeductionForm({ ...deductionForm, start_date: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="inline-flex items-center gap-2 text-slate-700 font-medium">
                  <input
                    type="checkbox"
                    checked={deductionForm.is_percentage}
                    onChange={(e) => setDeductionForm({ ...deductionForm, is_percentage: e.target.checked })}
                  />
                  Percentage of Basic Salary (%)
                </label>
                <label className="inline-flex items-center gap-2 text-slate-700 font-medium">
                  <input
                    type="checkbox"
                    checked={deductionForm.is_recurring}
                    onChange={(e) => setDeductionForm({ ...deductionForm, is_recurring: e.target.checked })}
                  />
                  Recurring Monthly
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsDeductionModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold rounded-xl cursor-pointer"
                >
                  Save Deduction
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RECORD EMPLOYEE BONUS */}
      {isBonusModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-slate-900">Record Employee Bonus</h2>
              <button
                type="button"
                onClick={() => setIsBonusModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateBonus} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Employee *</label>
                <select
                  required
                  value={bonusForm.employee_id}
                  onChange={(e) => setBonusForm({ ...bonusForm, employee_id: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                >
                  <option value="">Select Employee...</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.fullName} ({emp.staffId})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Bonus Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Q4 Performance Recognition Bonus"
                  value={bonusForm.bonus_name}
                  onChange={(e) => setBonusForm({ ...bonusForm, bonus_name: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Amount (₦) *</label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={bonusForm.amount}
                    onChange={(e) => setBonusForm({ ...bonusForm, amount: Number(e.target.value) })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Bonus Date *</label>
                  <input
                    type="date"
                    required
                    value={bonusForm.bonus_date}
                    onChange={(e) => setBonusForm({ ...bonusForm, bonus_date: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Remarks</label>
                <input
                  type="text"
                  placeholder="Optional justification..."
                  value={bonusForm.remarks}
                  onChange={(e) => setBonusForm({ ...bonusForm, remarks: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsBonusModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#0B1F3A] hover:bg-[#174EA6] text-white font-bold rounded-xl cursor-pointer"
                >
                  Save Bonus
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: EDIT DRAFT PAY RUN
         ========================================================================= */}
      {editingRun && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-payrun-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 id="edit-payrun-title" className="text-base font-bold text-slate-900">
                  Edit Draft Pay Run — {editingRun.run_number}
                </h2>
                <p className="text-xs text-slate-500">
                  Only draft pay runs can be edited. Finalized runs remain locked for audit compliance.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close edit pay run modal"
                onClick={() => setEditingRun(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditRun} noValidate className="space-y-4 text-xs">
              {editRunError && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 font-medium">
                  {editRunError}
                </div>
              )}

              <div>
                <label htmlFor="edit-run-title-input" className="block font-bold text-slate-700 mb-1">
                  Pay Run Title *
                </label>
                <input
                  id="edit-run-title-input"
                  type="text"
                  value={editRunForm.title}
                  onChange={(e) => setEditRunForm({ ...editRunForm, title: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-[#174EA6]"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="edit-run-start" className="block font-bold text-slate-700 mb-1">
                    Period Start *
                  </label>
                  <input
                    id="edit-run-start"
                    type="date"
                    value={editRunForm.period_start}
                    onChange={(e) => setEditRunForm({ ...editRunForm, period_start: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
                <div>
                  <label htmlFor="edit-run-end" className="block font-bold text-slate-700 mb-1">
                    Period End *
                  </label>
                  <input
                    id="edit-run-end"
                    type="date"
                    value={editRunForm.period_end}
                    onChange={(e) => setEditRunForm({ ...editRunForm, period_end: e.target.value })}
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="edit-run-paydate" className="block font-bold text-slate-700 mb-1">
                  Scheduled Pay Date
                </label>
                <input
                  id="edit-run-paydate"
                  type="date"
                  value={editRunForm.pay_date}
                  onChange={(e) => setEditRunForm({ ...editRunForm, pay_date: e.target.value })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingRun(null)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: CONFIRM DELETE DRAFT PAY RUN
         ========================================================================= */}
      {deletingRun && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-payrun-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h2 id="delete-payrun-title" className="text-base font-bold text-slate-900">
                  Delete Draft Pay Run?
                </h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  You are about to permanently remove draft cycle{' '}
                  <strong className="text-slate-900">{deletingRun.run_number}</strong> (
                  {deletingRun.title || deletingRun.period_label}). All draft payslip rows attached to this cycle will be discarded.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDeletingRun(null)}
                disabled={isDeletingRun}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteRun()}
                disabled={isDeletingRun}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-lg text-xs cursor-pointer disabled:opacity-50"
              >
                {isDeletingRun ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: NIGERIAN STATUTORY RATE SETTINGS (PAYE, PENSION, NHF)
         ========================================================================= */}
      {isStatutoryModalOpen && (() => {
        const sampleBreakdown = calculateNigerianStatutoryDeductions(
          { basicSalary: 500_000, allowances: 250_000 },
          statutoryDraft
        );
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="statutory-settings-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          >
            <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
              {/* Clean White Modal Header */}
              <div className="px-6 py-4 bg-white border-b border-slate-100 flex items-center justify-between gap-4 shrink-0">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#174EA6]">
                    Statutory Policy Configuration
                  </div>
                  <h2 id="statutory-settings-title" className="text-base sm:text-lg font-bold text-slate-900 mt-0.5">
                    Nigerian Statutory Rate Settings
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Configure PITA PAYE bands, PRA 2014 Pension rates, and NHF contributions. Saved locally for instant calculation updates.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close statutory settings"
                  onClick={() => setIsStatutoryModalOpen(false)}
                  className="text-slate-400 hover:text-slate-700 p-1.5 rounded-xl hover:bg-slate-100 cursor-pointer transition-colors shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveStatutoryRates} noValidate className="p-6 space-y-5 text-xs overflow-y-auto">
                {statutoryErrors.length > 0 && (
                  <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 space-y-1">
                    {statutoryErrors.map((err, i) => (
                      <div key={i} className="font-semibold">{err}</div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="stat-paye-mode" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                      PAYE Tax Calculation Mode
                    </label>
                    <select
                      id="stat-paye-mode"
                      value={statutoryDraft.payeMode}
                      onChange={(e) =>
                        setStatutoryDraft({
                          ...statutoryDraft,
                          payeMode: e.target.value as 'progressive' | 'flat',
                        })
                      }
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-medium"
                    >
                      <option value="progressive">PITA Progressive Bands (with CRA)</option>
                      <option value="flat">Flat Percentage Override</option>
                    </select>
                  </div>

                  {statutoryDraft.payeMode === 'progressive' ? (
                    <div>
                      <label htmlFor="stat-min-tax" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                        Minimum Annual Tax Floor (%)
                      </label>
                      <input
                        id="stat-min-tax"
                        type="number"
                        step="0.1"
                        value={statutoryDraft.payeMinimumTaxPercent}
                        onChange={(e) =>
                          setStatutoryDraft({
                            ...statutoryDraft,
                            payeMinimumTaxPercent: Number(e.target.value),
                          })
                        }
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono tabular-nums"
                      />
                    </div>
                  ) : (
                    <div>
                      <label htmlFor="stat-flat-paye" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                        Flat PAYE Rate (%)
                      </label>
                      <input
                        id="stat-flat-paye"
                        type="number"
                        step="0.1"
                        value={statutoryDraft.payeFlatRatePercent}
                        onChange={(e) =>
                          setStatutoryDraft({
                            ...statutoryDraft,
                            payeFlatRatePercent: Number(e.target.value),
                          })
                        }
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono tabular-nums"
                      />
                    </div>
                  )}
                </div>

                {/* Pension & NHF Controls */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label htmlFor="stat-pension-ee" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                      Employee Pension (%)
                    </label>
                    <input
                      id="stat-pension-ee"
                      type="number"
                      step="0.1"
                      value={statutoryDraft.pensionEmployeePercent}
                      onChange={(e) =>
                        setStatutoryDraft({
                          ...statutoryDraft,
                          pensionEmployeePercent: Number(e.target.value),
                        })
                      }
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="stat-pension-er" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                      Employer Pension (%)
                    </label>
                    <input
                      id="stat-pension-er"
                      type="number"
                      step="0.1"
                      value={statutoryDraft.pensionEmployerPercent}
                      onChange={(e) =>
                        setStatutoryDraft({
                          ...statutoryDraft,
                          pensionEmployerPercent: Number(e.target.value),
                        })
                      }
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="stat-nhf-rate" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                      NHF Rate (% of Basic)
                    </label>
                    <input
                      id="stat-nhf-rate"
                      type="number"
                      step="0.1"
                      disabled={!statutoryDraft.nhfEnabled}
                      value={statutoryDraft.nhfRatePercent}
                      onChange={(e) =>
                        setStatutoryDraft({
                          ...statutoryDraft,
                          nhfRatePercent: Number(e.target.value),
                        })
                      }
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono tabular-nums disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                  <div>
                    <label htmlFor="stat-working-days" className="block text-[11px] font-bold text-slate-700 mb-1.5">
                      Standard Working Days / Month
                    </label>
                    <input
                      id="stat-working-days"
                      type="number"
                      min={1}
                      max={31}
                      value={statutoryDraft.standardWorkingDaysPerMonth}
                      onChange={(e) =>
                        setStatutoryDraft({
                          ...statutoryDraft,
                          standardWorkingDaysPerMonth: Number(e.target.value),
                        })
                      }
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 font-mono tabular-nums"
                    />
                  </div>
                  <div className="pt-5">
                    <label className="inline-flex items-center gap-2.5 font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={statutoryDraft.nhfEnabled}
                        onChange={(e) =>
                          setStatutoryDraft({ ...statutoryDraft, nhfEnabled: e.target.checked })
                        }
                        className="accent-[#174EA6]"
                      />
                      <span>Enable National Housing Fund (NHF) Deduction</span>
                    </label>
                  </div>
                </div>

                {/* Live Sample Verification Card */}
                <div className="bg-[#EFF6FF]/60 border border-blue-200/80 rounded-xl p-4 space-y-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#174EA6]">
                    Live Sample Preview (₦500,000 Basic + ₦250,000 Allowances = ₦750,000 Gross)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 block">Monthly PAYE</span>
                      <span className="font-mono font-bold text-rose-700 tabular-nums">{formatMoney(sampleBreakdown.payeTax)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 block">Employee Pension</span>
                      <span className="font-mono font-bold text-rose-700 tabular-nums">{formatMoney(sampleBreakdown.pensionEmployee)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 block">NHF Deduction</span>
                      <span className="font-mono font-bold text-rose-700 tabular-nums">{formatMoney(sampleBreakdown.nhfDeduction)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 block">Estimated Net</span>
                      <span className="font-mono font-bold text-[#174EA6] tabular-nums">
                        {formatMoney(sampleBreakdown.estimatedGross - sampleBreakdown.totalStatutoryDeductions)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* PAY-02 Tax Rule Verification Controls (Legal & Finance Sign-Off) */}
                {isLaravelApiConfigured() && taxRuleVerification && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
                        Rule Verification Sign-Off ({taxRuleVerification.code})
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          taxRuleVerification.is_fully_verified
                            ? 'bg-[#EAF2FE] text-[#174EA6] border border-blue-200'
                            : 'bg-amber-50 text-amber-800 border border-amber-200'
                        }`}
                      >
                        {taxRuleVerification.is_fully_verified ? 'Verified (Legal + Finance)' : 'Pending Dual Sign-Off'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-4">
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(taxRuleVerification.verified_by_legal)}
                            onChange={(e) =>
                              setTaxRuleVerification((prev) =>
                                prev ? { ...prev, verified_by_legal: e.target.checked } : prev
                              )
                            }
                            className="accent-[#174EA6]"
                          />
                          <span>Legal Verified</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(taxRuleVerification.verified_by_finance)}
                            onChange={(e) =>
                              setTaxRuleVerification((prev) =>
                                prev ? { ...prev, verified_by_finance: e.target.checked } : prev
                              )
                            }
                            className="accent-[#174EA6]"
                          />
                          <span>Finance Verified</span>
                        </label>
                      </div>
                      <button
                        type="button"
                        disabled={verifyingTaxRule}
                        onClick={async () => {
                          setVerifyingTaxRule(true);
                          try {
                            const updated = await verifyTaxRuleOnServer(taxRuleVerification.code, {
                              verified_by_legal: Boolean(taxRuleVerification.verified_by_legal),
                              verified_by_finance: Boolean(taxRuleVerification.verified_by_finance),
                            });
                            setTaxRuleVerification(updated);
                            showNotification(`Tax rule verification updated for ${updated.code}.`);
                          } catch (err: any) {
                            setStatutoryErrors([err?.message || 'Unable to verify tax rule.']);
                          } finally {
                            setVerifyingTaxRule(false);
                          }
                        }}
                        className="px-3 py-1 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 font-semibold rounded-lg text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        {verifyingTaxRule ? 'Updating...' : 'Record Verification'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => void handleResetStatutoryRates()}
                    className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold rounded-xl cursor-pointer transition-colors"
                  >
                    Reset Defaults
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsStatutoryModalOpen(false)}
                      className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl cursor-pointer transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-xl shadow-xs cursor-pointer transition-colors"
                    >
                      Save Statutory Rates
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* =========================================================================
          MODAL: OFFICIAL PER-STAFF PAYSLIP VIEWER
         ========================================================================= */}
      {viewingPayslip && (() => {
        const empName =
          viewingPayslip.employee?.full_name ||
          viewingPayslip.employee?.name ||
          `${viewingPayslip.employee?.first_name || ''} ${viewingPayslip.employee?.last_name || ''}`.trim() ||
          String(viewingPayslip.employee_id);
        const staffCode = viewingPayslip.employee?.staff_id || String(viewingPayslip.employee_id);
        const resolvedBank = resolveEmployeeBankDetails(
          viewingPayslip.employee,
          employees,
          String(viewingPayslip.employee_id)
        );
        const bankFallback = !isLaravelApiConfigured() ? lookupStaffBankDetails(staffCode) : null;
        const bankName = resolvedBank.hasBankDetails
          ? resolvedBank.bankName
          : bankFallback?.bankName || resolvedBank.bankName;
        const accountNumber = resolvedBank.hasBankDetails
          ? resolvedBank.accountNumber
          : bankFallback?.accountNumber || resolvedBank.accountNumber;
        const basic = Number(viewingPayslip.basic_salary || 0);
        const allowances = Number(viewingPayslip.allowance_total || 0);
        const overtime = Number(viewingPayslip.overtime_amount || 0);
        const bonusTotal = Number(viewingPayslip.bonus_total || 0);
        const otherMonthlyAllow = Number(viewingPayslip.other_monthly_allowance || 0);
        const daysInMonth = viewingPayslip.days_in_month ? Number(viewingPayslip.days_in_month) : null;
        const daysWorked = viewingPayslip.days_worked !== undefined && viewingPayslip.days_worked !== null ? Number(viewingPayslip.days_worked) : daysInMonth;
        const earningPerDay = viewingPayslip.earning_per_day !== undefined && viewingPayslip.earning_per_day !== null ? Number(viewingPayslip.earning_per_day) : null;
        const rawBasicMonthly = Number(viewingPayslip.basic_monthly ?? 0);
        const rawHousingMonthly = Number(viewingPayslip.housing_monthly ?? 0);
        const rawTransportMonthly = Number(viewingPayslip.transport_monthly ?? 0);
        const isLegacyZeroed =
          rawBasicMonthly === 0 &&
          rawHousingMonthly === 0 &&
          rawTransportMonthly === 0 &&
          (basic > 0 || allowances > 0);
        const hasSplitColumns =
          !isLegacyZeroed &&
          viewingPayslip.housing_monthly !== undefined &&
          viewingPayslip.housing_monthly !== null &&
          viewingPayslip.transport_monthly !== undefined &&
          viewingPayslip.transport_monthly !== null;
        const housingMonthly = hasSplitColumns ? rawHousingMonthly : null;
        const transportMonthly = hasSplitColumns ? rawTransportMonthly : null;
        const monthGross = isLegacyZeroed
          ? Math.round((basic + allowances) * 100) / 100
          : Number(viewingPayslip.month_gross ?? (basic + allowances));
        const leaveAllowance = Number(viewingPayslip.leave_allowance ?? 0);
        const gross = isLegacyZeroed
          ? Math.round((basic + allowances + bonusTotal + overtime) * 100) / 100
          : Number(viewingPayslip.total_gross_with_leave ?? viewingPayslip.gross_salary ?? (monthGross + leaveAllowance + bonusTotal + overtime));
        const paye = Number(viewingPayslip.tax_amount ?? viewingPayslip.tax_deduction ?? 0);
        const payeEtr = viewingPayslip.paye_etr !== undefined && viewingPayslip.paye_etr !== null ? Number(viewingPayslip.paye_etr) : null;
        const pension = Number(viewingPayslip.provident_fund_amount ?? viewingPayslip.provident_fund_deduction ?? 0);
        const voluntaryPension = Number(viewingPayslip.voluntary_pension_deduction ?? 0);
        const nhfDed = Number(viewingPayslip.nhf_deduction ?? 0);
        const loanDed = Number(viewingPayslip.loan_repayment_amount ?? viewingPayslip.loan_deduction ?? 0);
        const devLevy = Number(viewingPayslip.development_levy_deduction ?? 0);
        const otherDed = Number(viewingPayslip.other_deduction || 0);
        const totalDed = Number(viewingPayslip.total_deduction ?? viewingPayslip.deduction_total ?? (paye + pension + voluntaryPension + nhfDed + loanDed + devLevy + otherDed));
        const netPay = Number(viewingPayslip.net_salary ?? viewingPayslip.net_payable ?? Math.max(0, gross - totalDed));
        const statutoryRef = calculateNigerianStatutoryDeductions(
          { basicSalary: basic, allowances, overtimeAmount: overtime },
          statutoryRates
        );
        const employerPension =
          viewingPayslip.employer_pf_contribution !== undefined && viewingPayslip.employer_pf_contribution !== null
            ? Number(viewingPayslip.employer_pf_contribution)
            : statutoryRef.pensionEmployer;
        const nsitfBenefit =
          viewingPayslip.nsitf_contribution !== undefined && viewingPayslip.nsitf_contribution !== null
            ? Number(viewingPayslip.nsitf_contribution)
            : Math.round(monthGross * 0.01 * 100) / 100;

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="payslip-viewer-title"
            className="citadel-payslip-print-root fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          >
            <div className="citadel-payslip-print-card bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
              <div className="bg-white border-b border-slate-100 px-6 py-4 flex items-start justify-between shrink-0">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#174EA6]">
                    Citadel People Hub · Official Payslip
                  </div>
                  <h2 id="payslip-viewer-title" className="text-lg font-bold text-slate-900 mt-0.5">
                    {empName}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    <span className="font-mono font-semibold text-slate-700">{staffCode}</span>
                    {viewingPayslip.employee?.department_name ? ` · ${viewingPayslip.employee.department_name}` : ''}
                    {' · '}
                    {viewingPayslip.payroll_run?.run_number || viewingPayslip.payroll_run?.period_label || `Run #${viewingPayslip.payroll_run_id}`}
                  </p>
                  {daysInMonth !== null && (
                    <p className="text-[11px] font-semibold text-[#174EA6] mt-1 tabular-nums">
                      Days Worked: <strong>{daysWorked} of {daysInMonth} days</strong>
                      {earningPerDay !== null ? ` · Earning per Day: ${formatMoney(earningPerDay)}` : ''}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Close payslip viewer"
                  onClick={() => setViewingPayslip(null)}
                  className="text-slate-400 hover:text-slate-700 hover:bg-slate-100 p-1.5 rounded-xl cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-5 overflow-y-auto bg-slate-50/40">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                {/* Earnings Column */}
                <div className="bg-white border border-slate-200/80 rounded-xl p-4 space-y-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-100 pb-1.5">
                    Earnings
                  </div>
                  {housingMonthly !== null && transportMonthly !== null ? (
                    <>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Monthly Basic (40%)</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(Number(viewingPayslip.basic_monthly ?? basic))}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Monthly Housing (30%)</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(housingMonthly)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Monthly Transport (30%)</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(transportMonthly)}</span>
                      </div>
                      {otherMonthlyAllow > 0 && (
                        <div className="flex justify-between">
                          <span className="text-slate-600">Other Monthly Allowances</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(otherMonthlyAllow)}</span>
                        </div>
                      )}
                      <div className="flex justify-between pt-1.5 border-t border-slate-100">
                        <span className="text-slate-700 font-semibold">Month Gross ({daysWorked ?? 30}/{daysInMonth ?? 30}d)</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(monthGross)}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Basic Salary</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(basic)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Allowances</span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatMoney(allowances)}</span>
                      </div>
                    </>
                  )}
                  {leaveAllowance > 0 && (
                    <div className="flex justify-between text-[#174EA6]">
                      <span>Leave Allowance</span>
                      <span className="font-mono font-semibold tabular-nums">+{formatMoney(leaveAllowance)}</span>
                    </div>
                  )}
                  {bonusTotal > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Discretionary / Performance Bonus</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">+{formatMoney(bonusTotal)}</span>
                    </div>
                  )}
                  {overtime > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Approved Overtime</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">+{formatMoney(overtime)}</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-2 border-t border-slate-200 font-bold text-slate-900">
                    <span>{leaveAllowance > 0 ? 'Total Gross (with Leave)' : 'Gross Earnings'}</span>
                    <span className="font-mono tabular-nums">{formatMoney(gross)}</span>
                  </div>
                </div>

                {/* Deductions Column */}
                <div className="bg-white border border-slate-200/80 rounded-xl p-4 space-y-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 border-b border-slate-100 pb-1.5">
                    Employee Deductions
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Pension Contribution ({statutoryRates.pensionEmployeePercent}%)</span>
                    <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(pension)}</span>
                  </div>
                  {voluntaryPension > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Voluntary Pension</span>
                      <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(voluntaryPension)}</span>
                    </div>
                  )}
                  {nhfDed > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">National Housing Fund (NHF)</span>
                      <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(nhfDed)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-slate-600">
                      PAYE Tax{payeEtr !== null && payeEtr > 0 ? ` (${payeEtr.toFixed(2)}% ETR)` : ''}
                    </span>
                    <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(paye)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Loan Deduction</span>
                    <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(loanDed)}</span>
                  </div>
                  {devLevy > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Development Levy</span>
                      <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(devLevy)}</span>
                    </div>
                  )}
                  {otherDed > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Other Deductions</span>
                      <span className="font-mono font-semibold text-rose-700 tabular-nums">-{formatMoney(otherDed)}</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-2 border-t border-slate-200 font-bold text-rose-700">
                    <span>Total Deductions</span>
                    <span className="font-mono tabular-nums">-{formatMoney(totalDed)}</span>
                  </div>
                </div>
              </div>

              {/* Net Pay & Separate Employer Benefits */}
              <div className="bg-[#EFF6FF] text-[#0B1F3A] rounded-xl border border-blue-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#174EA6] block">
                    Net Take-Home Pay
                  </span>
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B1F3A]">{formatMoney(netPay)}</span>
                </div>
                <div className="text-xs text-slate-600 sm:text-right space-y-0.5">
                  <div>
                    Bank: <strong className="text-slate-900">{bankName}</strong> ({accountNumber})
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Employer Benefits (Not Deducted): Pension {formatMoney(employerPension)} · NSITF {formatMoney(nsitfBenefit)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200/70 no-print">
                <button
                  type="button"
                  onClick={() => handleDownloadPayslipCsv(viewingPayslip)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold rounded-xl text-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#174EA6]" />
                  <span>Download CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined' && typeof window.print === 'function') {
                      window.print();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-xl shadow-xs text-xs cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Payslip</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewingPayslip(null)}
                  className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold rounded-xl text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default PayrollView;
