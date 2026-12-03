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
} from 'lucide-react';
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
import { calculatePayrollDraftSummary } from '../../utils/hrisHelpers';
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

  const showError = (msg: string) => {
    setActionErrorMessage(msg);
    setTimeout(() => setActionErrorMessage(null), 6000);
  };

  // Stepper state for Pay Run Generation Wizard
  const [wizardStep, setWizardStep] = useState(1);
  const [wizardData, setWizardData] = useState({
    title: `November ${new Date().getFullYear()} Monthly Payroll Run`,
    period_start: `${new Date().getFullYear()}-11-01`,
    period_end: `${new Date().getFullYear()}-11-30`,
    pay_date: `${new Date().getFullYear()}-11-28`,
    notes: 'Standard monthly executive, academic, and administrative payroll cycle.',
  });

  // Structure Form State
  const [structureForm, setStructureForm] = useState<{
    name: string;
    basic_salary: number;
    description: string;
    allowances: Array<{ name: string; amount: number; is_percentage?: boolean }>;
    deductions: Array<{ name: string; amount: number; is_percentage?: boolean }>;
  }>({
    name: '',
    basic_salary: 300000,
    description: '',
    allowances: [
      { name: 'Housing Allowance', amount: 100000 },
      { name: 'Transport Allowance', amount: 40000 },
    ],
    deductions: [
      { name: 'Statutory PAYE Tax', amount: 35000 },
      { name: 'Pension Contribution (8%)', amount: 24000 },
    ],
  });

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
    loan_type: 'Staff Appliance & Personal Advance',
    principal_amount: 200000,
    interest_rate: 0,
    total_installments: 10,
    monthly_installment: 20000,
    notes: '',
  });

  // CGCC Worksheet & Template State
  interface WorksheetRow {
    staffId: string;
    fullName: string;
    department: string;
    basic: number;
    housing: number;
    transport: number;
    medical: number;
    other: number;
    gross: number;
    paye: number;
    pension: number;
    loan: number;
    penalty: number;
    totalDeductions: number;
    net: number;
    status: 'valid' | 'warning' | 'error';
    statusMessage: string;
  }
  const [worksheetData, setWorksheetData] = useState<WorksheetRow[]>([]);
  const [worksheetFilename, setWorksheetFilename] = useState<string | null>(null);
  const [uploadedWorksheetFile, setUploadedWorksheetFile] = useState<File | null>(null);
  const [isCommittingWorksheet, setIsCommittingWorksheet] = useState(false);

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
  const formatMoney = (amount?: number | null, currency = 'NGN') => {
    const val = amount || 0;
    return `₦${val.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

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

    return {
      totalGrossYtd,
      latestNet,
      structuresCount: templates.length,
      assignedStaffCount: assignments.filter((a) => a.is_active !== false).length,
      activeLoansCount: activeLoans.length,
      totalLoanRemaining,
      pfReserve,
    };
  }, [runs, templates, assignments, loans, providentFunds]);

  const wizardSummary = useMemo(
    () =>
      calculatePayrollDraftSummary({
        employees,
        assignments,
        templates,
        loans,
        deductions,
      }),
    [employees, assignments, templates, loans, deductions]
  );

  // Stepper Items for Pay Run Modal
  const wizardSteps: StepItem[] = [
    { id: '1', title: 'Select Period', subtitle: 'Dates & Run Title' },
    { id: '2', title: 'Details', subtitle: 'Scope & Headcount' },
    { id: '3', title: 'Verify', subtitle: 'Calculations & Taxes' },
    { id: '4', title: 'Finish', subtitle: 'Generate Pay Run' },
  ];

  // Handle Pay Run Draft Generation
  const handleGeneratePayRun = async () => {
    try {
      const created = await payrollRepository.generatePayrollRun({
        title: wizardData.title,
        period_label: wizardData.title,
        pay_frequency: 'monthly',
        period_start: wizardData.period_start,
        period_end: wizardData.period_end,
        pay_date: wizardData.pay_date,
        notes: wizardData.notes,
      });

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
      showNotification(`Pay run ${created.run_number} draft successfully created!`);
      loadData();
    } catch (err: any) {
      showError(`Failed to generate pay run: ${err?.message || 'Unknown error'}`);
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

  // Open Run Breakdown Modal (itemized overtime, attendance, leave & net pay)
  const handleOpenRunBreakdown = async (run: PayrollRun) => {
    setSelectedRun(run);
    setLoadingRunPayslips(true);
    try {
      const items = await payrollRepository.getPayslips({ payroll_run_id: run.id });
      setRunPayslips(Array.isArray(items) ? items : []);
    } catch (err: any) {
      showError(`Failed to load run items: ${err?.message || 'Unknown error'}`);
      setRunPayslips([]);
    } finally {
      setLoadingRunPayslips(false);
    }
  };

  // Mark individual payroll item paid
  const handleMarkPayslipPaid = async (itemId: string) => {
    try {
      await payrollRepository.markPayslipPaid(itemId, 'bank_transfer');
      if (selectedRun) {
        const items = await payrollRepository.getPayslips({ payroll_run_id: selectedRun.id });
        setRunPayslips(Array.isArray(items) ? items : []);
      }
      showNotification('Payslip marked as paid.');
      loadData();
    } catch (err: any) {
      showError(`Could not mark payslip paid: ${err?.message || 'Unknown error'}`);
    }
  };

  // Open Pay Run Wizard pre-populated with summaryMonth dates
  const openPayRunWizardForMonth = (monthStr = summaryMonth) => {
    const [yearStr, monStr] = monthStr.split('-');
    const y = Number(yearStr) || new Date().getFullYear();
    const m = Number(monStr) || new Date().getMonth() + 1;
    const lastDay = new Date(y, m, 0).getDate();
    const monthLabel = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
    setWizardData({
      title: `${monthLabel} Monthly Payroll Run`,
      period_start: `${y}-${String(m).padStart(2, '0')}-01`,
      period_end: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
      pay_date: `${y}-${String(m).padStart(2, '0')}-${String(Math.min(28, lastDay)).padStart(2, '0')}`,
      notes: 'Standard monthly payroll cycle including approved overtime & attendance accruals.',
    });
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
    const rows = [
      ['Field', 'Amount (NGN)'],
      ['Employee', empName],
      ['Staff ID', item.employee?.staff_id || '—'],
      ['Pay Run', item.payroll_run?.run_number || item.payroll_run?.period_label || item.payroll_run_id],
      ['Basic Salary', String(Number(item.basic_salary || 0))],
      ['Allowances', String(Number(item.allowance_total || 0))],
      ['Overtime', String(Number(item.overtime_amount || 0))],
      ['Gross Pay', String(Number(item.gross_salary || 0))],
      ['PAYE Tax', String(Number(item.tax_amount ?? item.tax_deduction ?? 0))],
      ['Pension / PF', String(Number(item.provident_fund_amount ?? item.provident_fund_deduction ?? 0))],
      ['Loan Deduction', String(Number(item.loan_repayment_amount ?? item.loan_deduction ?? 0))],
      ['Other Deductions', String(Number(item.other_deduction || 0))],
      ['Total Deductions', String(Number(item.total_deduction ?? item.deduction_total ?? 0))],
      ['Net Pay', String(Number(item.net_salary ?? item.net_payable ?? 0))],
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
    if (!structureForm.name) {
      showError('Please enter a structure name');
      return;
    }
    try {
      const created = await payrollRepository.createSalaryTemplate({
        name: structureForm.name,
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
      showNotification(`Salary structure "${created.name}" created successfully.`);
      loadData();
    } catch (err: any) {
      showError(`Failed to save template: ${err?.message || 'Unknown error'}`);
    }
  };

  // Handle Assign Structure
  const handleAssignStructure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignmentForm.employee_id || !assignmentForm.salary_template_id) {
      showError('Please select both an employee and a salary structure');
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
      showNotification('Employee salary structure assigned successfully.');
      loadData();
    } catch (err: any) {
      showError(`Failed to assign template: ${err?.message || 'Unknown error'}`);
    }
  };

  // Handle Create Loan
  const handleCreateLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    const selfEmp = employees.find(
      (emp) =>
        String(emp.id) === String(currentUser?.employeeId || currentUser?.id) ||
        (currentUser?.staffId && emp.staffId === currentUser.staffId)
    );
    const targetEmployeeId = payrollPerms.canManagePayroll
      ? loanForm.employee_id
      : String(selfEmp?.id || currentUser?.employeeId || currentUser?.id || '');
    if (!targetEmployeeId) {
      showError('Please select an employee');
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
      showNotification(`Loan application ${res.loan_number} created.`);
      loadData();
    } catch (err: any) {
      showError(`Failed to create loan: ${err?.message || 'Unknown error'}`);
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
        deduction_type: deductionForm.deduction_type,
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

  // Download official CGCC CSV Payroll Worksheet template
  const handleDownloadTemplate = () => {
    try {
      const headers = [
        'Staff ID',
        'Full Name',
        'Department',
        'Basic Salary (40%)',
        'Housing Allowance (25%)',
        'Transport Allowance (15%)',
        'Medical Allowance (10%)',
        'Other Allowance (10%)',
        'Gross Salary',
        'PAYE Tax',
        'Pension Employee (8%)',
        'Loan Deduction',
        'Attendance Penalty',
        'Total Deductions',
        'Net Salary',
      ];

      const staffSource = employees.length > 0 ? employees : [
        { staffId: 'CGCC-001', firstName: 'Christian', lastName: 'Ike', departmentName: 'Facilities & Logistics' },
        { staffId: 'CGCC-002', firstName: 'Biola', lastName: 'Adeyoola', departmentName: 'Administration & Protocol' },
        { staffId: 'CGCC-003', firstName: 'Sussan', lastName: 'Afuwape', departmentName: 'People, Culture & Change' },
        { staffId: 'CGCC-004', firstName: 'Stephen', lastName: 'Anuforo', departmentName: 'Finance & Accounts' },
      ];

      const rows = staffSource.map((emp: any, idx) => {
        const gross = 600000 + (idx % 3) * 150000;
        const basic = Math.round(gross * 0.40);
        const housing = Math.round(gross * 0.25);
        const transport = Math.round(gross * 0.15);
        const medical = Math.round(gross * 0.10);
        const other = Math.round(gross * 0.10);
        const paye = Math.round(basic * 0.10);
        const pension = Math.round(basic * 0.08);
        const loan = idx === 1 ? 25000 : 0;
        const penalty = 0;
        const deductions = paye + pension + loan + penalty;
        const net = gross - deductions;

        return [
          emp.staffId || `CGCC-${100 + idx}`,
          `"${emp.firstName} ${emp.lastName}"`,
          `"${emp.departmentName || 'Operations'}"`,
          basic,
          housing,
          transport,
          medical,
          other,
          gross,
          paye,
          pension,
          loan,
          penalty,
          deductions,
          net,
        ].join(',');
      });

      const csv = [headers.join(','), ...rows].join('\n');
      if (typeof window !== 'undefined' && typeof window.Blob !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `CGCC_Monthly_Payroll_Template_${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      showNotification('CGCC Payroll template generated successfully.');
    } catch (e: any) {
      showError(`Could not download template: ${e?.message || 'Unknown error'}`);
    }
  };

  // Pre-load active CGCC personnel into interactive worksheet preview
  const handleLoadSampleWorksheet = () => {
    const staffSource = employees.length > 0 ? employees : [
      { id: '1', staffId: 'CGCC-001', firstName: 'Christian', lastName: 'Ike', departmentName: 'Facilities & Logistics' },
      { id: '2', staffId: 'CGCC-002', firstName: 'Biola', lastName: 'Adeyoola', departmentName: 'Administration & Protocol' },
      { id: '3', staffId: 'CGCC-003', firstName: 'Sussan', lastName: 'Afuwape', departmentName: 'People, Culture & Change' },
      { id: '4', staffId: 'CGCC-004', firstName: 'Stephen', lastName: 'Anuforo', departmentName: 'Finance & Accounts' },
      { id: '5', staffId: 'CGCC-005', firstName: 'Segun', lastName: 'Bakare', departmentName: 'ICT & Systems' },
    ];

    const list: WorksheetRow[] = staffSource.map((emp: any, idx) => {
      const gross = 650000 + (idx % 3) * 120000;
      const basic = Math.round(gross * 0.40);
      const housing = Math.round(gross * 0.25);
      const transport = Math.round(gross * 0.15);
      const medical = Math.round(gross * 0.10);
      const other = Math.round(gross * 0.10);
      const paye = Math.round(basic * 0.10);
      const pension = Math.round(basic * 0.08);
      const loan = idx === 1 ? 25000 : 0;
      const penalty = idx === 3 ? 15000 : 0;
      const totalDeductions = paye + pension + loan + penalty;
      const net = gross - totalDeductions;

      return {
        staffId: emp.staffId || `CGCC-${100 + idx}`,
        fullName: `${emp.firstName} ${emp.lastName}`,
        department: emp.departmentName || 'Operations',
        basic,
        housing,
        transport,
        medical,
        other,
        gross,
        paye,
        pension,
        loan,
        penalty,
        totalDeductions,
        net,
        status: 'valid',
        statusMessage: 'Matched Active Employee Record',
      };
    });

    setWorksheetData(list);
    setWorksheetFilename('CGCC_Official_Monthly_Payroll_Worksheet.csv');
    showNotification(`Loaded ${list.length} active CGCC employee records into worksheet.`);
  };

  // Upload and parse user-provided CSV worksheet
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setWorksheetFilename(file.name);
    setUploadedWorksheetFile(file);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
        if (lines.length <= 1) {
          showError('Uploaded CSV has no data rows.');
          return;
        }

        const dataRows: WorksheetRow[] = lines.slice(1).map((line) => {
          const cols = line.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
          const staffId = cols[0] || '';
          const fullName = cols[1] || 'Staff Member';
          const department = cols[2] || 'Operations';
          const basic = Number(cols[3]) || 0;
          const housing = Number(cols[4]) || 0;
          const transport = Number(cols[5]) || 0;
          const medical = Number(cols[6]) || 0;
          const other = Number(cols[7]) || 0;
          const gross = Number(cols[8]) || (basic + housing + transport + medical + other);
          const paye = Number(cols[9]) || 0;
          const pension = Number(cols[10]) || 0;
          const loan = Number(cols[11]) || 0;
          const penalty = Number(cols[12]) || 0;
          const totalDeductions = Number(cols[13]) || (paye + pension + loan + penalty);
          const net = Number(cols[14]) || (gross - totalDeductions);

          const matchedEmp = employees.find(
            (e) => e.staffId?.toLowerCase() === staffId.toLowerCase()
          );

          return {
            staffId,
            fullName: matchedEmp ? `${matchedEmp.firstName} ${matchedEmp.lastName}` : fullName,
            department: matchedEmp?.departmentName || department,
            basic,
            housing,
            transport,
            medical,
            other,
            gross,
            paye,
            pension,
            loan,
            penalty,
            totalDeductions,
            net,
            status: matchedEmp ? 'valid' : 'warning',
            statusMessage: matchedEmp ? 'Verified active staff' : 'Unmatched Staff ID (will skip or require manual mapping)',
          };
        });

        setWorksheetData(dataRows);
        showNotification(`Parsed ${dataRows.length} rows from ${file.name}`);
      } catch (err: any) {
        showError(`Failed to parse worksheet: ${err?.message || 'Unknown error'}`);
      }
    };
    reader.readAsText(file);
  };

  // Commit verified worksheet into a formal Pay Run (preserves uploaded CSV figures via Excel import pipeline when available)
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
      const periodLabel = `${monthStr} ${yearStr} CGCC Official Worksheet Pay Run`;

      let createdRunId = '';
      let createdRunLabel = periodLabel;

      if (
        'importExcelPayroll' in payrollRepository &&
        typeof payrollRepository.importExcelPayroll === 'function' &&
        'processImportBatch' in payrollRepository &&
        typeof payrollRepository.processImportBatch === 'function'
      ) {
        let fileToImport = uploadedWorksheetFile;
        if (!fileToImport && worksheetData.length > 0 && typeof File !== 'undefined') {
          const csvHeaders = [
            'Staff ID',
            'Full Name',
            'Department',
            'Basic Salary (40%)',
            'Housing Allowance (25%)',
            'Transport Allowance (15%)',
            'Medical Allowance (10%)',
            'Other Allowance (10%)',
            'Gross Salary (100%)',
            'PAYE Tax',
            'Pension Employee (8%)',
            'Loan Deduction',
            'Attendance Penalty',
            'Total Deductions',
            'Net Take-Home',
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
              r.other,
              r.gross,
              r.paye,
              r.pension,
              r.loan,
              r.penalty,
              r.totalDeductions,
              r.net,
            ].join(',')
          );
          fileToImport = new File(
            [[csvHeaders.join(','), ...csvRows].join('\n')],
            worksheetFilename || 'CGCC_Official_Monthly_Payroll_Worksheet.csv',
            { type: 'text/csv' }
          );
        }

        if (fileToImport) {
          const mappings = [
            { excel_column: 'Staff ID', payroll_field: 'staff_id', field_type: 'identifier', is_required: true, is_identifier: true },
            { excel_column: 'Basic Salary (40%)', payroll_field: 'basic_salary', field_type: 'earning' },
            { excel_column: 'Housing Allowance (25%)', payroll_field: 'house_rent', field_type: 'earning' },
            { excel_column: 'Transport Allowance (15%)', payroll_field: 'conveyance_allowance', field_type: 'earning' },
            { excel_column: 'Medical Allowance (10%)', payroll_field: 'medical_allowance', field_type: 'earning' },
            { excel_column: 'Other Allowance (10%)', payroll_field: 'other_allowance', field_type: 'earning' },
            { excel_column: 'PAYE Tax', payroll_field: 'tax_deduction', field_type: 'deduction' },
            { excel_column: 'Pension Employee (8%)', payroll_field: 'provident_fund_deduction', field_type: 'deduction' },
            { excel_column: 'Loan Deduction', payroll_field: 'loan_deduction', field_type: 'deduction' },
            { excel_column: 'Attendance Penalty', payroll_field: 'attendance_penalty', field_type: 'deduction' },
          ];
          const batch = await payrollRepository.importExcelPayroll({
            file: fileToImport,
            mappings,
            import_options: { pay_frequency: 'monthly' },
          });
          const processed = await payrollRepository.processImportBatch(String(batch.id), {
            create_payroll_run: true,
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
          notes: `Imported from CGCC worksheet: ${worksheetFilename || 'CGCC_Monthly_Worksheet.csv'} (${worksheetData.length} personnel).`,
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
    <div className="space-y-6 animate-fade-in text-slate-800">
      {/* Loading State */}
      {loading && (
        <div className="flex flex-col items-center justify-center py-20">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[#174EA6] mb-4"></div>
          <p className="text-slate-500 text-sm font-medium">Loading payroll data...</p>
        </div>
      )}

      {/* Data Load Error */}
      {dataLoadError && !loading && (
        <div role="alert" className="bg-rose-50 border border-rose-200 text-rose-800 px-6 py-4 rounded-xl text-sm">
          <p className="font-bold">Unable to load some payroll data</p>
          <p className="mt-1">{dataLoadError}</p>
          <button
            onClick={() => void loadData()}
            className="mt-3 text-xs text-[#174EA6] underline hover:text-[#0B1F3A] cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Toast Notification */}
      {actionSuccessMessage && (
        <div className="fixed top-5 right-5 z-50 flex items-center gap-3 bg-[#0B1F3A] text-white px-5 py-3 rounded-xl shadow-xl border border-slate-700 animate-slide-in">
          <CheckCircle2 className="w-5 h-5 text-white shrink-0" />
          <span className="text-sm font-semibold">{actionSuccessMessage}</span>
          <button
            onClick={() => setActionSuccessMessage(null)}
            className="text-white/60 hover:text-white ml-2"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Error Toast Notification */}
      {actionErrorMessage && (
        <div
          role="alert"
          className="fixed top-20 right-5 z-50 flex items-center gap-3 bg-rose-950 text-white px-5 py-3 rounded-xl shadow-xl border border-rose-400/50 animate-slide-in"
        >
          <AlertCircle className="w-5 h-5 text-rose-300 shrink-0" />
          <span className="text-sm font-semibold">{actionErrorMessage}</span>
          <button
            type="button"
            onClick={() => setActionErrorMessage(null)}
            className="text-white/70 hover:text-white ml-2"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200/80 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <div className="w-10 h-10 rounded-xl bg-[#0B1F3A] text-white flex items-center justify-center shadow-xs border border-slate-800">
              <Banknote className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                Payroll & Compensation Management
              </h1>
              <p className="text-xs text-slate-500 font-medium">
                Consolidated multi-entity pay structures, statutory taxes, loan deductions, and bank disbursements.
              </p>
            </div>
          </div>
        </div>

        {/* Global Action Buttons */}
        {payrollPerms.canManagePayroll && (
          <div className="flex items-center flex-wrap gap-2.5">
            <button
              onClick={() => {
                setWizardStep(1);
                setIsPayRunModalOpen(true);
              }}
              className="flex items-center gap-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white px-4 py-2 rounded-xl text-xs font-bold shadow-xs border border-[#174EA6] transition-all active:scale-[0.98] cursor-pointer"
            >
              <Plus className="w-4 h-4 text-white" />
              <span>Generate Pay Run</span>
            </button>

            <button
              onClick={() => setIsTemplateModalOpen(true)}
              className="flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200/80 px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-all cursor-pointer"
            >
              <Building className="w-3.5 h-3.5 text-slate-500" />
              <span>New Structure</span>
            </button>

            <button
              onClick={() => setIsAssignmentModalOpen(true)}
              className="flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200/80 px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-all cursor-pointer"
            >
              <Users className="w-3.5 h-3.5 text-slate-500" />
              <span>Assign Staff</span>
            </button>
          </div>
        )}
      </div>

      {/* KPI Stats Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total YTD Payout */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-400">
            <span>YTD Payroll Volume</span>
            <DollarSign className="w-4 h-4 text-[#174EA6]" />
          </div>
          <div className="mt-2 text-2xl font-black text-slate-900">
            {formatMoney(metrics.totalGrossYtd)}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 font-medium">
            <span className="text-emerald-600 font-bold">100% compliant</span>
            <span>across all entities</span>
          </div>
        </div>

        {/* Latest Net Disbursement */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-400">
            <span>Latest Net Payout</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-slate-900">
            {formatMoney(metrics.latestNet)}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 font-medium">
            <span className="text-slate-700 font-semibold">{runs[0]?.run_number || 'Cycle'}</span>
            <span>settled on {runs[0]?.pay_date || 'N/A'}</span>
          </div>
        </div>

        {/* Assigned Staff on Structure */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-400">
            <span>Structure Coverage</span>
            <Users className="w-4 h-4 text-blue-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-slate-900">
            {metrics.assignedStaffCount}{' '}
            <span className="text-sm font-normal text-slate-400">/ {employees.length} Staff</span>
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 font-medium">
            <span className="text-blue-600 font-bold">{metrics.structuresCount}</span>
            <span>active compensation tiers</span>
          </div>
        </div>

        {/* Active Staff Loans */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-400">
            <span>Revolving Loans</span>
            <CreditCard className="w-4 h-4 text-[#174EA6]" />
          </div>
          <div className="mt-2 text-2xl font-black text-slate-900">
            {formatMoney(metrics.totalLoanRemaining)}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 font-medium">
            <span className="text-[#0B1F3A] font-bold">{metrics.activeLoansCount} active loans</span>
            <span>repaying via payroll</span>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="border-b border-slate-200 bg-white rounded-xl px-2 pt-2 shadow-xs">
        <nav className="flex space-x-1 sm:space-x-3 overflow-x-auto no-scrollbar">
          {(
            [
              { key: 'runs', label: 'Pay Runs & Cycles', count: runs.length },
              { key: 'payslips', label: payrollPerms.canManagePayroll ? 'Payslips' : 'My Payslips', count: payslips.length },
              { key: 'worksheet', label: 'CGCC Worksheet & Template' },
              { key: 'structures', label: 'Salary Structures', count: templates.length },
              { key: 'assignments', label: 'Staff Assignments', count: assignments.length },
              { key: 'loans', label: 'Loans & Advances', count: loans.length },
              { key: 'deductions', label: 'Deductions & Provident Fund' },
            ] as Array<{ key: TabKey; label: string; count?: number }>
          )
            .filter((tab) => payrollPerms.allowedTabs.includes(tab.key))
            .map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`py-3 px-3 sm:px-4 text-xs font-bold rounded-lg transition-colors whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                    isActive
                      ? 'bg-[#174EA6] text-white shadow-xs border border-[#174EA6]'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-black ${
                        isActive ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
        </nav>
      </div>

      {/* TAB CONTENT 1: PAY RUNS & CYCLES */}
      {activeTab === 'runs' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search pay run number or title..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
              />
            </div>

            <button
              onClick={() => {
                setWizardStep(1);
                setIsPayRunModalOpen(true);
              }}
              className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] px-3.5 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95"
            >
              <Plus className="w-4 h-4 text-white" />
              <span>New Pay Run</span>
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="py-3.5 px-4">Run Code & Title</th>
                    <th className="py-3.5 px-4">Period</th>
                    <th className="py-3.5 px-4">Pay Date</th>
                    <th className="py-3.5 px-4 text-right">Gross Pay</th>
                    <th className="py-3.5 px-4 text-right">Deductions</th>
                    <th className="py-3.5 px-4 text-right">Net Payout</th>
                    <th className="py-3.5 px-4 text-center">Status</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {runs
                    .filter((r) =>
                      searchQuery
                        ? (r.run_number?.toLowerCase() || '').includes(searchQuery.toLowerCase()) ||
                          (r.title?.toLowerCase() || '').includes(searchQuery.toLowerCase())
                        : true
                    )
                    .map((run) => (
                      <tr key={run.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900">{run.run_number || `PR-${run.id}`}</div>
                          <div className="text-[11px] text-slate-500 font-medium truncate max-w-xs">
                            {run.title || run.period_label || `Period ${run.period_start} - ${run.period_end}`}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-mono text-slate-700">
                            {run.period_start} → {run.period_end}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-700">{run.pay_date || '—'}</td>
                        <td className="py-3.5 px-4 text-right font-semibold text-slate-900">
                          {formatMoney(Number(run.total_gross ?? run.gross_total ?? 0))}
                        </td>
                        <td className="py-3.5 px-4 text-right font-medium text-rose-600">
                          -{formatMoney(Number(run.total_deduction ?? run.deduction_total ?? 0))}
                        </td>
                        <td className="py-3.5 px-4 text-right font-black text-emerald-700">
                          {formatMoney(Number(run.total_net ?? run.net_total ?? 0))}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                              run.status === 'paid'
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                : run.status === 'approved' || (run.status as string) === 'processed'
                                ? 'bg-blue-100 text-blue-800 border border-blue-200'
                                : 'bg-amber-100 text-amber-800 border border-amber-200'
                            }`}
                          >
                            {run.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenRunBreakdown(run)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>View Breakdown</span>
                            </button>
                            {run.status === 'draft' && (
                              <button
                                onClick={() => handleFinalizeRun(run.id)}
                                className="px-2.5 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] text-white border border-[#174EA6] rounded-lg text-[11px] font-bold shadow-xs transition-colors cursor-pointer"
                              >
                                Finalize & Approve
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Monthly Overtime, Attendance & Leave Accrual Card (SalePro Monthly Payroll Cards port) */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/60">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Monthly Overtime, Attendance &amp; Leave Accruals
                </h3>
                <p className="text-xs text-slate-500">
                  Pre-run calculation aggregating shift hours, attendance days, approved leave, and overtime payouts.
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
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-700 font-medium"
                />
                <button
                  type="button"
                  onClick={() => handleRefreshMonthlySummary(summaryMonth)}
                  disabled={loadingSummary}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
                  <span>Refresh Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => openPayRunWizardForMonth(summaryMonth)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0B1F3A] hover:bg-[#174EA6] text-white rounded-lg text-xs font-bold transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Run Period</span>
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Staff &amp; Shift</th>
                    <th className="py-3 px-4 text-right">Basic Salary</th>
                    <th className="py-3 px-4 text-right">Allowances</th>
                    <th className="py-3 px-4 text-right">Attendance (Days / Hrs)</th>
                    <th className="py-3 px-4 text-right">Leave Days</th>
                    <th className="py-3 px-4 text-right">Approved Overtime</th>
                    <th className="py-3 px-4 text-right">Estimated Gross</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {monthlySummary.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-400 text-xs">
                        No monthly accrual summary rows found for {summaryMonth}.
                      </td>
                    </tr>
                  ) : (
                    monthlySummary.map((row) => (
                      <tr key={row.employeeId} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">{row.employeeName}</div>
                          <div className="text-[11px] text-slate-500">
                            {row.staffId}
                            {row.departmentName ? ` • ${row.departmentName}` : ''}
                            {row.shiftName ? ` • Shift: ${row.shiftName}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-medium text-slate-800">
                          {formatMoney(row.basicSalary)}
                        </td>
                        <td className="py-3 px-4 text-right font-medium text-emerald-700">
                          +{formatMoney(row.allowanceTotal)}
                        </td>
                        <td className="py-3 px-4 text-right font-medium text-slate-700">
                          {row.attendanceDays}d / {Number(row.workDurationHours || 0).toFixed(1)}h
                        </td>
                        <td className="py-3 px-4 text-right font-medium text-slate-700">
                          {row.leaveDays}d
                        </td>
                        <td className="py-3 px-4 text-right font-bold text-[#174EA6]">
                          {Number(row.overtimeHours || 0).toFixed(1)}h (+{formatMoney(row.overtimeAmount)})
                        </td>
                        <td className="py-3 px-4 text-right font-black text-slate-900">
                          {formatMoney(row.estimatedGross)}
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

      {/* TAB CONTENT: PAYSLIPS (HR & SELF-SERVICE) */}
      {activeTab === 'payslips' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {payrollPerms.canManagePayroll ? 'Issued Employee Payslips' : 'My Personal Payslips'}
              </h3>
              <p className="text-xs text-slate-500">
                Itemized monthly earnings, statutory PAYE &amp; pension deductions, overtime, and disbursement status.
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search staff or period..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400"
              />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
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
                  {payslips
                    .filter((item) => {
                      if (!searchQuery.trim()) return true;
                      const q = searchQuery.toLowerCase();
                      const empName = (item.employee?.full_name || item.employee?.name || '').toLowerCase();
                      const staffCode = (item.employee?.staff_id || '').toLowerCase();
                      const period = (item.payroll_run?.period_label || item.payroll_run?.run_number || '').toLowerCase();
                      return empName.includes(q) || staffCode.includes(q) || period.includes(q);
                    })
                    .map((item) => {
                      const empName =
                        item.employee?.full_name ||
                        item.employee?.name ||
                        `${item.employee?.first_name || ''} ${item.employee?.last_name || ''}`.trim() ||
                        item.employee_id;
                      const runStatus = item.payroll_run?.status;
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{empName}</div>
                            {item.employee?.staff_id && (
                              <div className="text-[10px] text-slate-400">{item.employee.staff_id}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-700">
                            {item.payroll_run?.period_label || item.payroll_run?.run_number || `Run #${item.payroll_run_id}`}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-slate-700">
                            {formatMoney(Number(item.basic_salary || 0) + Number(item.allowance_total || 0))}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-[#174EA6]">
                            {Number(item.overtime_amount || 0) > 0 ? `+${formatMoney(item.overtime_amount)}` : '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-slate-900">
                            {formatMoney(Number(item.gross_salary || 0))}
                          </td>
                          <td className="py-3 px-4 text-right font-medium text-rose-600">
                            -{formatMoney(Number(item.total_deduction ?? item.deduction_total ?? 0))}
                          </td>
                          <td className="py-3 px-4 text-right font-black text-emerald-700">
                            {formatMoney(Number(item.net_salary ?? item.net_payable ?? 0))}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                item.payment_status === 'paid'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {item.payment_status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleDownloadPayslipCsv(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[10px] font-bold cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                                <span>CSV</span>
                              </button>
                              {payrollPerms.canMarkPayslipPaid &&
                                item.payment_status !== 'paid' &&
                                runStatus !== 'draft' && (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkPayslipPaid(item.id)}
                                    className="px-2.5 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-[10px] font-bold cursor-pointer"
                                  >
                                    Mark Paid
                                  </button>
                                )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  {payslips.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-xs text-slate-400">
                        No issued payslips found yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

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

              <div className="flex items-center gap-2">
                <button
                  onClick={handleDownloadTemplate}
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
                  <span>Choose CSV File</span>
                  <input
                    type="file"
                    accept=".csv,.txt"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>

                <button
                  type="button"
                  onClick={handleLoadSampleWorksheet}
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

          {/* Worksheet Preview Table */}
          {worksheetData.length > 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
              {/* Summary Metrics Bar */}
              <div className="p-4 bg-slate-50/80 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Total Staff
                  </span>
                  <span className="text-base font-black text-slate-900">
                    {worksheetData.length} Personnel
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Gross Volume
                  </span>
                  <span className="text-base font-black text-slate-900">
                    {formatMoney(worksheetData.reduce((acc, r) => acc + r.gross, 0))}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Total Deductions
                  </span>
                  <span className="text-base font-black text-rose-600">
                    -{formatMoney(worksheetData.reduce((acc, r) => acc + r.totalDeductions, 0))}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Net Payout
                  </span>
                  <span className="text-base font-black text-emerald-700">
                    {formatMoney(worksheetData.reduce((acc, r) => acc + r.net, 0))}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    <tr>
                      <th className="py-3 px-3.5">Staff ID & Name</th>
                      <th className="py-3 px-3.5">Department</th>
                      <th className="py-3 px-3.5 text-right">Basic (40%)</th>
                      <th className="py-3 px-3.5 text-right">Housing (25%)</th>
                      <th className="py-3 px-3.5 text-right">Transport (15%)</th>
                      <th className="py-3 px-3.5 text-right">Gross</th>
                      <th className="py-3 px-3.5 text-right">PAYE</th>
                      <th className="py-3 px-3.5 text-right">Pension (8%)</th>
                      <th className="py-3 px-3.5 text-right">Loan / Penalty</th>
                      <th className="py-3 px-3.5 text-right font-black text-slate-900">Net Pay</th>
                      <th className="py-3 px-3.5 text-center">Validation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {worksheetData.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-3.5">
                          <div className="font-bold text-slate-900">{row.fullName}</div>
                          <div className="font-mono text-[10px] text-slate-400">{row.staffId}</div>
                        </td>
                        <td className="py-3 px-3.5 text-slate-600 font-medium">
                          {row.department}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-slate-700">
                          {formatMoney(row.basic)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-slate-700">
                          {formatMoney(row.housing)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-slate-700">
                          {formatMoney(row.transport)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-bold text-slate-900">
                          {formatMoney(row.gross)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-rose-600">
                          -{formatMoney(row.paye)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-rose-600">
                          -{formatMoney(row.pension)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-rose-600">
                          {row.loan + row.penalty > 0 ? `-${formatMoney(row.loan + row.penalty)}` : '—'}
                        </td>
                        <td className="py-3 px-3.5 text-right font-black text-emerald-700">
                          {formatMoney(row.net)}
                        </td>
                        <td className="py-3 px-3.5 text-center">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              row.status === 'valid'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                            title={row.statusMessage}
                          >
                            {row.status === 'valid' ? 'Verified' : 'Unmatched'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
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
                Download the standardized CGCC payroll template, fill in your monthly allowances and deductions, then upload or click "Load Active CGCC Staff Data" to preview calculations before committing to pay runs.
              </p>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleLoadSampleWorksheet}
                  className="px-4 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold rounded-xl text-xs shadow-xs transition cursor-pointer"
                >
                  Load Active CGCC Staff Data
                </button>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition cursor-pointer"
                >
                  Download Blank Template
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
                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200">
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
                  {assignments.map((asgn) => {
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
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800">
                            Active
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-slate-500 text-[11px]">
                          {asgn.notes || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT 5: LOANS & ADVANCES */}
      {activeTab === 'loans' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-xs text-slate-500">
              Staff welfare revolving advances, loan tenures, monthly deductions, and remaining repayment balances.
            </p>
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
                  setIsLoanModalOpen(true);
                }}
                className="flex items-center gap-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold border border-[#174EA6] px-3.5 py-2 rounded-xl text-xs shadow-xs transition cursor-pointer active:scale-95"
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
                  {loans.map((loan) => (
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
                            className="bg-emerald-600 h-full rounded-full"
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
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                            loan.status === 'active'
                              ? 'bg-emerald-100 text-emerald-800'
                              : ['pending', 'pending_supervisor', 'pending_final'].includes(String(loan.status))
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {String(loan.status).replace(/_/g, ' ')}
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
                      </td>
                    </tr>
                  ))}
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
                    {deductions.map((d) => (
                      <tr key={d.id}>
                        <td className="p-2.5 font-bold text-slate-900">
                          {(d.employee as any)?.full_name || d.employee?.name || d.employee_id}
                        </td>
                        <td className="p-2.5">{d.title || d.deduction_type || d.reason || 'Custom Deduction'}</td>
                        <td className="p-2.5 text-right font-black text-rose-600">
                          {d.is_percentage || d.calculation_type === 'percent'
                            ? `-${Number(d.amount || 0)}%`
                            : `-${formatMoney(d.amount)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Provident Fund & Pension Pool */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Provident Fund & Pension Pool</h3>
                  <p className="text-xs text-slate-500">
                    8% Employee contribution matched by 10% Employer contribution.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-400">
                    <tr>
                      <th className="p-2.5">Staff</th>
                      <th className="p-2.5 text-right">Employee (8%)</th>
                      <th className="p-2.5 text-right">Employer (10%)</th>
                      <th className="p-2.5 text-right">Cumulative Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {providentFunds.map((pf) => (
                      <tr key={pf.id}>
                        <td className="p-2.5 font-bold text-slate-900">
                          {pf.employee?.full_name || pf.employee?.name || pf.employee_id}
                        </td>
                        <td className="p-2.5 text-right font-medium text-slate-700">
                          {formatMoney(pf.total_employee_contribution)}
                        </td>
                        <td className="p-2.5 text-right font-medium text-emerald-700">
                          {formatMoney(pf.total_employer_contribution)}
                        </td>
                        <td className="p-2.5 text-right font-black text-[#0B1F3A]">
                          {formatMoney(pf.current_balance)}
                        </td>
                      </tr>
                    ))}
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
                        <td className="p-2.5 text-right font-black text-emerald-700">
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
                      onChange={(e) => setWizardData({ ...wizardData, period_start: e.target.value })}
                      className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Period End</label>
                    <input
                      type="date"
                      value={wizardData.period_end}
                      onChange={(e) => setWizardData({ ...wizardData, period_end: e.target.value })}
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
                <div className="p-4 bg-emerald-50/70 border border-emerald-200/80 rounded-xl text-emerald-900">
                  <div className="font-bold">Active Staff Eligibility Check</div>
                  <p className="mt-1 text-slate-600 leading-relaxed">
                    All active employees assigned to compensation structures will be computed.
                    Unassigned staff are flagged for review.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Assigned Employees
                    </span>
                    <span className="text-xl font-black text-slate-900">
                      {wizardSummary.eligibleCount}
                    </span>
                    {wizardSummary.unassignedCount > 0 && (
                      <span className="text-[10px] text-amber-700 font-semibold block mt-0.5">
                        {wizardSummary.unassignedCount} active staff unassigned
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
                    <span>Estimated Total Allowances</span>
                    <span className="font-bold text-emerald-700">+{formatMoney(wizardSummary.totalAllowances)}</span>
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
                    <span className="text-emerald-700">{formatMoney(wizardSummary.totalNet)}</span>
                  </div>
                </div>
              </div>
            )}

            {/* Step 4: Finish & Confirm */}
            {wizardStep === 4 && (
              <div className="space-y-4 animate-fade-in text-xs text-center py-4">
                <div className="w-12 h-12 rounded-full bg-[#EFF6FF] text-[#174EA6] flex items-center justify-center mx-auto mb-2 border border-blue-200">
                  <Check className="w-6 h-6 stroke-[3] text-[#174EA6]" />
                </div>
                <h3 className="text-base font-bold text-slate-900">Ready to Generate Draft Pay Run</h3>
                <p className="text-slate-500 max-w-sm mx-auto leading-relaxed">
                  Generating this draft will populate the itemized payslips for all eligible personnel.
                  It remains in draft status until finalized.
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

            <form onSubmit={handleCreateStructure} className="space-y-4 text-xs">
              {/* Quick Load CGCC Standard Preset */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#174EA6] shrink-0" />
                  <span className="text-[11px] font-medium text-slate-700">
                    Load CGCC standard 40/25/15/10/10 structure.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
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

              <div>
                <label className="block font-bold text-slate-700 mb-1">Basic Monthly Base Salary (₦)</label>
                <input
                  type="number"
                  required
                  value={structureForm.basic_salary}
                  onChange={(e) =>
                    setStructureForm({ ...structureForm, basic_salary: Number(e.target.value) })
                  }
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Description / Grade Level</label>
                <textarea
                  rows={2}
                  placeholder="Applicable staff departments or governance tier notes"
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

            <form onSubmit={handleAssignStructure} className="space-y-4 text-xs">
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

            <form onSubmit={handleCreateLoan} className="space-y-4 text-xs">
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

              <div>
                <label className="block font-bold text-slate-700 mb-1">Monthly Deduction (₦)</label>
                <input
                  type="number"
                  readOnly
                  value={loanForm.monthly_installment}
                  className="w-full p-2.5 bg-slate-100 border border-slate-200 rounded-xl font-bold text-[#0B1F3A]"
                />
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
          MODAL: PAY RUN ITEMIZED BREAKDOWN (OVERTIME, ATTENDANCE & NET PAYSLIPS)
         ========================================================================= */}
      {selectedRun && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl max-w-5xl w-full p-6 shadow-2xl border border-slate-200 space-y-5 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Pay Run Breakdown — {selectedRun.run_number}
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedRun.title || selectedRun.period_label} ({selectedRun.period_start} → {selectedRun.period_end})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRun(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto flex-1 border border-slate-200 rounded-xl">
              {loadingRunPayslips ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  Loading itemized payroll breakdown...
                </div>
              ) : runPayslips.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No itemized payroll records found for this pay run.
                </div>
              ) : (
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold text-slate-400 uppercase tracking-wider sticky top-0">
                    <tr>
                      <th className="py-3 px-3.5">Employee</th>
                      <th className="py-3 px-3.5 text-right">Basic</th>
                      <th className="py-3 px-3.5 text-right">Allowances</th>
                      <th className="py-3 px-3.5 text-right">Overtime</th>
                      <th className="py-3 px-3.5 text-right">Attendance / Leave</th>
                      <th className="py-3 px-3.5 text-right">Gross</th>
                      <th className="py-3 px-3.5 text-right">Deductions</th>
                      <th className="py-3 px-3.5 text-right">Net Payout</th>
                      <th className="py-3 px-3.5 text-center">Payment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {runPayslips.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-3.5">
                          <div className="font-bold text-slate-900">
                            {item.employee?.full_name ||
                              item.employee?.name ||
                              `${item.employee?.first_name || ''} ${item.employee?.last_name || ''}`.trim() ||
                              item.employee_id}
                          </div>
                          {item.employee?.staff_id && (
                            <div className="text-[10px] text-slate-400">{item.employee.staff_id}</div>
                          )}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-slate-800">
                          {formatMoney(item.basic_salary)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-emerald-700">
                          +{formatMoney(item.allowance_total)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-bold text-[#174EA6]">
                          {Number(item.overtime_hours || 0).toFixed(1)}h ({formatMoney(item.overtime_amount)})
                        </td>
                        <td className="py-3 px-3.5 text-right text-slate-600">
                          {item.attendance_days ?? 0}d ({Number(item.work_duration_hours || 0).toFixed(1)}h) / {item.leave_days ?? 0}d leave
                        </td>
                        <td className="py-3 px-3.5 text-right font-semibold text-slate-900">
                          {formatMoney(item.gross_salary)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-medium text-rose-600">
                          -{formatMoney(item.total_deduction ?? item.deduction_total ?? 0)}
                        </td>
                        <td className="py-3 px-3.5 text-right font-black text-emerald-700">
                          {formatMoney(item.net_salary ?? item.net_payable ?? 0)}
                        </td>
                        <td className="py-3 px-3.5 text-center">
                          {item.payment_status === 'paid' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                              Paid
                            </span>
                          ) : selectedRun.status !== 'draft' ? (
                            <button
                              type="button"
                              onClick={() => handleMarkPayslipPaid(item.id)}
                              className="px-2 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-[10px] font-bold cursor-pointer"
                            >
                              Mark Paid
                            </button>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                              {item.payment_status}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100 shrink-0">
              <button
                type="button"
                onClick={() => setSelectedRun(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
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
    </div>
  );
};

export default PayrollView;
