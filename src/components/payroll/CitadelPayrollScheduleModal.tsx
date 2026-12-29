import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { Employee } from '../../types';
import type {
  EmployeeSalaryAssignment,
  PayrollItem,
  PayrollRun,
  UpdatePayrollRunItemPayload,
} from '../../types/payroll';
import {
  computeCitadelScheduleItemPreview,
  exportApprovedCitadelScheduleXlsx,
  formatCitadelSurnameFirst,
} from '../../domain/payroll/citadelWorkbook';

interface RowDraftInputs {
  daysWorked: string;
  leaveAllowance: string;
  payeEtr: string;
  voluntaryPension: string;
  developmentLevy: string;
}

interface CitadelPayrollScheduleModalProps {
  run: PayrollRun;
  items: PayrollItem[];
  loading: boolean;
  employees: Employee[];
  assignments: EmployeeSalaryAssignment[];
  currentUserId?: string;
  useMakerCheckerFlow: boolean;
  onClose: () => void;
  onSaveItem: (
    runId: string,
    itemId: string,
    payload: UpdatePayrollRunItemPayload
  ) => Promise<{ item: PayrollItem; run?: PayrollRun }>;
  onAddEmployee?: (
    runId: string,
    payload: { employee_id: string; days_worked?: number; days_in_month?: number }
  ) => Promise<{ item: PayrollItem; run?: PayrollRun }>;
  onRemoveItem?: (runId: string, itemId: string) => Promise<{ run?: PayrollRun }>;
  onSubmitRun?: (runId: string) => Promise<void>;
  onApproveRun?: (runId: string) => Promise<void>;
  onRejectRun?: (runId: string, reason: string) => Promise<void>;
  onFinalizeRun?: (runId: string) => Promise<void>;
  onMarkPaid: (itemId: string) => Promise<void>;
  onViewPayslip: (item: PayrollItem) => void;
  onExportBankCsv: (run: PayrollRun, items: PayrollItem[]) => Promise<void>;
}

function formatNaira(amount: number): string {
  const n = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function makeDraftFromItem(item: PayrollItem, runDaysInMonth: number): RowDraftInputs {
  const daysInMonth = Number(item.days_in_month || runDaysInMonth || 30);
  const daysWorked = item.days_worked !== undefined && item.days_worked !== null ? Number(item.days_worked) : daysInMonth;
  const leaveAllowance = Number(item.leave_allowance ?? 0);
  const payeEtr = item.paye_etr !== undefined && item.paye_etr !== null ? Number(item.paye_etr) : 0;
  const voluntaryPension = Number(item.voluntary_pension_deduction ?? 0);
  const developmentLevy = Number(item.development_levy_deduction ?? 0);

  return {
    daysWorked: String(daysWorked),
    leaveAllowance: String(leaveAllowance),
    payeEtr: String(payeEtr),
    voluntaryPension: String(voluntaryPension),
    developmentLevy: String(developmentLevy),
  };
}

function validateRowDraft(draft: RowDraftInputs, item: PayrollItem, daysInMonth: number): string[] {
  const errors: string[] = [];

  const daysWorked = Number(draft.daysWorked);
  if (draft.daysWorked.trim() === '' || !Number.isFinite(daysWorked) || !Number.isInteger(daysWorked)) {
    errors.push('Days worked must be a whole number.');
  } else if (daysWorked < 0) {
    errors.push('Days worked cannot be negative.');
  } else if (daysWorked > daysInMonth) {
    errors.push(`Days worked (${daysWorked}) cannot exceed ${daysInMonth} days in the month.`);
  }

  const leaveAllowance = Number(draft.leaveAllowance);
  if (draft.leaveAllowance.trim() === '' || !Number.isFinite(leaveAllowance) || leaveAllowance < 0) {
    errors.push('Leave allowance must be 0 or greater.');
  } else if (leaveAllowance > 0 && !item.has_qualifying_leave) {
    errors.push('Leave allowance requires an approved qualifying leave record in this payroll month.');
  }

  const payeEtr = Number(draft.payeEtr);
  if (draft.payeEtr.trim() === '' || !Number.isFinite(payeEtr) || payeEtr < 0 || payeEtr > 100) {
    errors.push('ETR must be a valid percentage between 0 and 100.');
  }

  const volPen = Number(draft.voluntaryPension);
  if (draft.voluntaryPension.trim() === '' || !Number.isFinite(volPen) || volPen < 0) {
    errors.push('Voluntary pension cannot be negative.');
  }

  const devLevy = Number(draft.developmentLevy);
  if (draft.developmentLevy.trim() === '' || !Number.isFinite(devLevy) || devLevy < 0) {
    errors.push('Development levy cannot be negative.');
  }

  return errors;
}

export const CitadelPayrollScheduleModal: React.FC<CitadelPayrollScheduleModalProps> = ({
  run,
  items,
  loading,
  employees,
  assignments,
  currentUserId,
  useMakerCheckerFlow,
  onClose,
  onSaveItem,
  onAddEmployee,
  onRemoveItem,
  onSubmitRun,
  onApproveRun,
  onRejectRun,
  onFinalizeRun,
  onMarkPaid,
  onViewPayslip,
  onExportBankCsv,
}) => {
  const normalizedStatus = String(run.status || 'draft').toLowerCase();
  const isDraft = normalizedStatus === 'draft';
  const isPendingApproval = normalizedStatus === 'pending_approval';
  const isApproved = normalizedStatus === 'approved';
  const isImmutable = !isDraft;

  const runDaysInMonth = useMemo(() => {
    if (run.days_in_month && run.days_in_month >= 1 && run.days_in_month <= 31) {
      return Number(run.days_in_month);
    }
    const startMs = Date.parse(run.period_start);
    const endMs = Date.parse(run.period_end);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      return Math.max(1, Math.min(31, Math.round((endMs - startMs) / 86400000) + 1));
    }
    return 30;
  }, [run.days_in_month, run.period_start, run.period_end]);

  const [drafts, setDrafts] = useState<Record<string, RowDraftInputs>>({});
  const [dirtyRows, setDirtyRows] = useState<Record<string, boolean>>({});
  const [savingRows, setSavingRows] = useState<Record<string, boolean>>({});
  const [savedRows, setSavedRows] = useState<Record<string, boolean>>({});
  const [serverRowErrors, setServerRowErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);

  // Simple search, filter chips & quick horizontal section jump
  const [rowSearch, setRowSearch] = useState('');
  const [rowFilter, setRowFilter] = useState<'all' | 'partial' | 'leave'>('all');
  const [activeJumpSection, setActiveJumpSection] = useState<'salary' | 'days' | 'deductions' | 'net' | 'benefits'>('salary');
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  // Add employee bar state
  const [addingEmployeeId, setAddingEmployeeId] = useState<string>('');
  const [addingDaysWorked, setAddingDaysWorked] = useState<string>(String(runDaysInMonth));
  const [isAddingEmployee, setIsAddingEmployee] = useState(false);

  // Rejection modal state
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [isTransitioning, setIsTransitioning] = useState(false);

  useEffect(() => {
    setDrafts((prev) => {
      const next: Record<string, RowDraftInputs> = {};
      for (const item of items) {
        if (dirtyRows[item.id] && prev[item.id]) {
          next[item.id] = prev[item.id];
        } else {
          next[item.id] = makeDraftFromItem(item, runDaysInMonth);
        }
      }
      return next;
    });
  }, [items, runDaysInMonth]);

  useEffect(() => {
    setAddingDaysWorked(String(runDaysInMonth));
  }, [runDaysInMonth]);

  // Eligible active employees with an active salary assignment not yet in this run
  const addableEmployees = useMemo(() => {
    const existingIds = new Set(items.map((i) => String(i.employee_id)));
    const assignedIds = new Set(
      assignments.filter((a) => a.is_active !== false).map((a) => String(a.employee_id))
    );
    return employees.filter(
      (emp) => !existingIds.has(String(emp.id)) && assignedIds.has(String(emp.id))
    );
  }, [employees, assignments, items]);

  // Compute live rows using the exact Citadel template preview helper when dirty, or authoritative server fields when clean
  const computedRows = useMemo(() => {
    const assignmentsByEmpId = new Map<string, EmployeeSalaryAssignment>();
    for (const asgn of assignments) {
      if (asgn.is_active !== false && !assignmentsByEmpId.has(String(asgn.employee_id))) {
        assignmentsByEmpId.set(String(asgn.employee_id), asgn);
      }
    }

    return items.map((item) => {
      const daysInMonth = Number(item.days_in_month || runDaysInMonth || 30);
      const draft = drafts[item.id] || makeDraftFromItem(item, daysInMonth);
      const isDirty = Boolean(dirtyRows[item.id]);
      const validationErrors = isDraft ? validateRowDraft(draft, item, daysInMonth) : [];
      const empAsgn = assignmentsByEmpId.get(String(item.employee_id));

      const rawBasicMonthly = Number(item.basic_monthly ?? 0);
      const rawHousingMonthly = Number(item.housing_monthly ?? 0);
      const rawTransportMonthly = Number(item.transport_monthly ?? 0);
      const rawOtherMonthly = Number(item.other_monthly_allowance ?? 0);
      const rawMonthlyGross = Number(item.monthly_gross ?? 0);

      const legacyGross =
        Number(item.gross_salary || 0) ||
        Math.round((Number(item.basic_salary || 0) + Number(item.allowance_total || 0)) * 100) / 100 ||
        Math.round(
          (Number(item.net_payable ?? item.net_salary ?? 0) + Number(item.total_deduction ?? item.deduction_total ?? 0)) * 100
        ) / 100;

      // Pre-migration finalized rows have 0.00 in newly added Citadel monthly columns while holding real basic_salary / allowance_total / net_payable
      const isLegacyUnpopulated =
        rawMonthlyGross === 0 &&
        rawBasicMonthly === 0 &&
        (Number(item.basic_salary || 0) > 0 || legacyGross > 0);

      let basicMonthly = Number(item.basic_monthly ?? item.basic_salary ?? 0);
      let housingMonthly = rawHousingMonthly;
      let transportMonthly = rawTransportMonthly;
      const otherMonthly = rawOtherMonthly;

      if (isLegacyUnpopulated) {
        const fallbackBasic = Number(item.basic_salary || 0) || Number(empAsgn?.basic_salary || 0);
        const fallbackAllow = Math.max(0, Number(item.allowance_total || 0) || Math.round((legacyGross - fallbackBasic) * 100) / 100);
        const asgnHouse = Number((empAsgn as any)?.house_rent || 0);
        const asgnTrans = Number((empAsgn as any)?.conveyance_allowance || 0);
        basicMonthly = fallbackBasic > 0 ? fallbackBasic : Math.round(legacyGross * 0.4 * 100) / 100;
        if (asgnHouse > 0 || asgnTrans > 0) {
          housingMonthly = asgnHouse;
          transportMonthly = asgnTrans;
        } else if (fallbackAllow > 0) {
          housingMonthly = Math.round(fallbackAllow * 0.5 * 100) / 100;
          transportMonthly = Math.round((fallbackAllow - housingMonthly) * 100) / 100;
        } else {
          housingMonthly = Math.round(legacyGross * 0.3 * 100) / 100;
          transportMonthly = Math.round((legacyGross - basicMonthly - housingMonthly) * 100) / 100;
        }
      }

      const monthlyGross =
        rawMonthlyGross > 0
          ? rawMonthlyGross
          : isLegacyUnpopulated && legacyGross > 0
            ? legacyGross
            : Math.round((basicMonthly + housingMonthly + transportMonthly + otherMonthly) * 100) / 100;

      if (isDirty) {
        const preview = computeCitadelScheduleItemPreview({
          basicMonthly,
          housingMonthly,
          transportMonthly,
          otherMonthlyAllowance: otherMonthly,
          daysInMonth,
          daysWorked: Number.isFinite(Number(draft.daysWorked)) ? Number(draft.daysWorked) : 0,
          leaveAllowance: Number.isFinite(Number(draft.leaveAllowance)) ? Number(draft.leaveAllowance) : 0,
          payeEtr: Number.isFinite(Number(draft.payeEtr)) ? Number(draft.payeEtr) : 0,
          voluntaryPension: Number.isFinite(Number(draft.voluntaryPension)) ? Number(draft.voluntaryPension) : 0,
          loanDeduction: Number(item.loan_deduction ?? item.loan_repayment_amount ?? 0),
          developmentLevy: Number.isFinite(Number(draft.developmentLevy)) ? Number(draft.developmentLevy) : 0,
          otherDeduction: Number(item.other_deduction ?? 0),
        });

        return {
          item,
          draft,
          isDirty,
          validationErrors,
          employeeName: formatCitadelSurnameFirst(item.employee),
          basic: basicMonthly,
          housing: housingMonthly,
          transport: transportMonthly,
          monthlyGross: preview.monthlyGross,
          daysInMonth,
          daysWorked: preview.daysWorked,
          earningPerDay: preview.earningPerDay,
          monthGross: preview.monthGross,
          leaveAllowance: preview.leaveAllowance,
          totalGrossWithLeave: preview.totalGrossWithLeave,
          pensionContribution: preview.pensionContribution,
          voluntaryPension: preview.voluntaryPensionContribution,
          payeEtr: preview.payeEtr,
          payeTax: preview.payeTax,
          loanDeduction: preview.loanDeduction,
          developmentLevy: preview.developmentLevy,
          totalDeductions: preview.totalDeductions,
          monthlyNetPay: preview.monthlyNetPay,
          employerPension: preview.employerPension,
          nsitf: preview.nsitf,
        };
      }

      const rawMonthGross = Number(item.month_gross ?? 0);
      const monthGross =
        rawMonthGross > 0
          ? rawMonthGross
          : isLegacyUnpopulated
            ? legacyGross
            : Number(item.month_gross ?? Number(item.basic_salary || 0) + Number(item.allowance_total || 0));
      const leaveAllowance = Number(item.leave_allowance ?? 0);
      const rawTotalGrossWithLeave = Number(item.total_gross_with_leave ?? 0);
      const totalGrossWithLeave =
        rawTotalGrossWithLeave > 0
          ? rawTotalGrossWithLeave
          : isLegacyUnpopulated
            ? Math.round((monthGross + leaveAllowance) * 100) / 100
            : Number(
                item.total_gross_with_leave ?? item.gross_salary ?? Math.round((monthGross + leaveAllowance) * 100) / 100
              );
      const rawEarningPerDay = Number(item.earning_per_day ?? 0);
      const earningPerDay =
        rawEarningPerDay > 0
          ? rawEarningPerDay
          : item.earning_per_day !== undefined && item.earning_per_day !== null && !isLegacyUnpopulated
            ? Number(item.earning_per_day)
            : daysInMonth > 0
              ? Math.round((monthlyGross / daysInMonth) * 100) / 100
              : 0;
      const daysWorked = item.days_worked !== undefined && item.days_worked !== null ? Number(item.days_worked) : daysInMonth;
      const pensionContribution = Number(item.provident_fund_deduction ?? item.provident_fund_amount ?? 0);
      const voluntaryPension = Number(item.voluntary_pension_deduction ?? 0);
      const payeTax = Number(item.tax_deduction ?? item.tax_amount ?? 0);
      const payeEtr =
        item.paye_etr !== undefined && item.paye_etr !== null && (Number(item.paye_etr) > 0 || !isLegacyUnpopulated)
          ? Number(item.paye_etr)
          : totalGrossWithLeave > 0
            ? Number(((payeTax / totalGrossWithLeave) * 100).toFixed(4))
            : 0;
      const loanDeduction = Number(item.loan_deduction ?? item.loan_repayment_amount ?? 0);
      const developmentLevy = Number(item.development_levy_deduction ?? 0);
      const totalDeductions = Number(item.total_deduction ?? item.deduction_total ?? 0);
      const monthlyNetPay = Number(item.net_payable ?? item.net_salary ?? Math.max(0, totalGrossWithLeave - totalDeductions));
      const employerPension = Number(item.employer_pf_contribution ?? 0);
      const rawNsitf = Number(item.nsitf_contribution ?? 0);
      const nsitf = rawNsitf > 0 ? rawNsitf : isLegacyUnpopulated ? Math.round(monthGross * 0.01 * 100) / 100 : 0;

      return {
        item,
        draft,
        isDirty,
        validationErrors,
        employeeName: formatCitadelSurnameFirst(item.employee),
        basic: basicMonthly,
        housing: housingMonthly,
        transport: transportMonthly,
        monthlyGross,
        daysInMonth,
        daysWorked,
        earningPerDay,
        monthGross,
        leaveAllowance,
        totalGrossWithLeave,
        pensionContribution,
        voluntaryPension,
        payeEtr,
        payeTax,
        loanDeduction,
        developmentLevy,
        totalDeductions,
        monthlyNetPay,
        employerPension,
        nsitf,
      };
    });
  }, [items, assignments, drafts, dirtyRows, isDraft, runDaysInMonth]);

  // Reconciled Summary Totals — strictly derived from computedRows so Summary Strip & Table Footer always agree
  const totals = useMemo(() => {
    const sum = (fn: (row: (typeof computedRows)[number]) => number) =>
      Math.round(computedRows.reduce((acc, r) => acc + fn(r), 0) * 100) / 100;

    return {
      headcount: computedRows.length,
      basic: sum((r) => r.basic),
      housing: sum((r) => r.housing),
      transport: sum((r) => r.transport),
      monthlyGross: sum((r) => r.monthlyGross),
      earningPerDay: sum((r) => r.earningPerDay),
      monthGross: sum((r) => r.monthGross),
      leaveAllowance: sum((r) => r.leaveAllowance),
      totalGrossWithLeave: sum((r) => r.totalGrossWithLeave),
      pensionContribution: sum((r) => r.pensionContribution),
      voluntaryPension: sum((r) => r.voluntaryPension),
      payeTax: sum((r) => r.payeTax),
      loanDeduction: sum((r) => r.loanDeduction),
      developmentLevy: sum((r) => r.developmentLevy),
      totalDeductions: sum((r) => r.totalDeductions),
      monthlyNetPay: sum((r) => r.monthlyNetPay),
      employerPension: sum((r) => r.employerPension),
      nsitf: sum((r) => r.nsitf),
    };
  }, [computedRows]);

  const invalidRowCount = useMemo(
    () => computedRows.filter((r) => r.validationErrors.length > 0 || Boolean(serverRowErrors[r.item.id])).length,
    [computedRows, serverRowErrors]
  );

  const dirtyRowIds = useMemo(
    () => Object.keys(dirtyRows).filter((id) => dirtyRows[id]),
    [dirtyRows]
  );

  const isPreparerOrSubmitter =
    Boolean(currentUserId) &&
    ((run.created_by != null && String(run.created_by) === String(currentUserId)) ||
      (run.submitted_by != null && String(run.submitted_by) === String(currentUserId)));

  const handleFieldChange = (itemId: string, field: keyof RowDraftInputs, value: string) => {
    if (!isDraft) return;
    setDrafts((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] || {
          daysWorked: String(runDaysInMonth),
          leaveAllowance: '0',
          payeEtr: '0',
          voluntaryPension: '0',
          developmentLevy: '0',
        }),
        [field]: value,
      },
    }));
    setDirtyRows((prev) => ({ ...prev, [itemId]: true }));
    setServerRowErrors((prev) => {
      if (!prev[itemId]) return prev;
      const copy = { ...prev };
      delete copy[itemId];
      return copy;
    });
    setGlobalError(null);
  };

  const persistRow = async (itemId: string): Promise<boolean> => {
    if (!isDraft) return false;
    const row = computedRows.find((r) => r.item.id === itemId);
    if (!row) return false;
    if (row.validationErrors.length > 0) {
      setServerRowErrors((prev) => ({ ...prev, [itemId]: row.validationErrors[0] }));
      return false;
    }

    setSavingRows((prev) => ({ ...prev, [itemId]: true }));
    setGlobalError(null);
    try {
      const payload: UpdatePayrollRunItemPayload = {
        days_in_month: row.daysInMonth,
        days_worked: Math.round(Number(row.draft.daysWorked)),
        leave_allowance: Math.round(Number(row.draft.leaveAllowance) * 100) / 100,
        paye_etr: Number(Number(row.draft.payeEtr).toFixed(4)),
        voluntary_pension_deduction: Math.round(Number(row.draft.voluntaryPension) * 100) / 100,
        development_levy_deduction: Math.round(Number(row.draft.developmentLevy) * 100) / 100,
      };
      const result = await onSaveItem(run.id, itemId, payload);
      setDirtyRows((prev) => {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      });
      setDrafts((prev) => ({
        ...prev,
        [itemId]: makeDraftFromItem(result.item, row.daysInMonth),
      }));
      setServerRowErrors((prev) => {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      });
      setSavedRows((prev) => ({ ...prev, [itemId]: true }));
      setTimeout(() => {
        setSavedRows((prev) => {
          const copy = { ...prev };
          delete copy[itemId];
          return copy;
        });
      }, 2800);
      return true;
    } catch (err: any) {
      setServerRowErrors((prev) => ({
        ...prev,
        [itemId]: err?.message || 'Unable to save payroll entry.',
      }));
      return false;
    } finally {
      setSavingRows((prev) => ({ ...prev, [itemId]: false }));
    }
  };

  const persistAllDirtyRows = async (): Promise<boolean> => {
    let allOk = true;
    for (const id of dirtyRowIds) {
      const ok = await persistRow(id);
      if (!ok) allOk = false;
    }
    if (allOk && dirtyRowIds.length > 0) {
      setGlobalNotice(`Saved ${dirtyRowIds.length} updated employee payroll row(s).`);
      setTimeout(() => setGlobalNotice(null), 4000);
    }
    return allOk;
  };

  const handleAddEmployeeSubmit = async () => {
    if (!onAddEmployee || !addingEmployeeId || !isDraft) return;
    const dw = Number(addingDaysWorked);
    if (!Number.isInteger(dw) || dw < 0 || dw > runDaysInMonth) {
      setGlobalError(`Days worked for added employee must be an integer between 0 and ${runDaysInMonth}.`);
      return;
    }
    setIsAddingEmployee(true);
    setGlobalError(null);
    try {
      await onAddEmployee(run.id, {
        employee_id: addingEmployeeId,
        days_in_month: runDaysInMonth,
        days_worked: dw,
      });
      setAddingEmployeeId('');
      setAddingDaysWorked(String(runDaysInMonth));
      setGlobalNotice('Employee added to draft payroll run.');
      setTimeout(() => setGlobalNotice(null), 3500);
    } catch (err: any) {
      setGlobalError(err?.message || 'Unable to add employee to draft run.');
    } finally {
      setIsAddingEmployee(false);
    }
  };

  const handleRemoveRow = async (itemId: string, employeeName: string) => {
    if (!onRemoveItem || !isDraft) return;
    setGlobalError(null);
    try {
      await onRemoveItem(run.id, itemId);
      setDirtyRows((prev) => {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      });
      setGlobalNotice(`Removed ${employeeName} from draft payroll run.`);
      setTimeout(() => setGlobalNotice(null), 3500);
    } catch (err: any) {
      setGlobalError(err?.message || 'Unable to remove employee from payroll run.');
    }
  };

  const handleExportScheduleXlsx = () => {
    const bytes = exportApprovedCitadelScheduleXlsx(
      computedRows.map((r) => ({
        employeeName: r.employeeName,
        basic: r.basic,
        housing: r.housing,
        transport: r.transport,
        monthlyGross: r.monthlyGross,
        daysInMonth: r.daysInMonth,
        daysWorked: r.daysWorked,
        earningPerDay: r.earningPerDay,
        monthGross: r.monthGross,
        leaveAllowance: r.leaveAllowance,
        totalGrossWithLeave: r.totalGrossWithLeave,
        pensionContribution: r.pensionContribution,
        voluntaryPension: r.voluntaryPension,
        payeEtr: r.payeEtr,
        payeTax: r.payeTax,
        loanDeduction: r.loanDeduction,
        developmentLevy: r.developmentLevy,
        totalDeductions: r.totalDeductions,
        monthlyNetPay: r.monthlyNetPay,
        employerPension: r.employerPension,
        nsitf: r.nsitf,
      })),
      {
        title: `CITADEL PEOPLE HUB — ${run.run_number || 'PAYROLL SCHEDULE'}`,
        periodLabel: `${run.title || run.period_label || ''} (${run.period_start} to ${run.period_end})`,
      }
    );

    if (typeof window !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
      const blob = new Blob([bytes.buffer as ArrayBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Citadel_Payroll_Schedule_${(run.run_number || run.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  };

  const handleSubmitAction = async () => {
    if (!onSubmitRun) return;
    if (invalidRowCount > 0) {
      setGlobalError(`Cannot submit payroll run: fix ${invalidRowCount} invalid employee row(s) first.`);
      return;
    }
    setIsTransitioning(true);
    setGlobalError(null);
    try {
      if (dirtyRowIds.length > 0) {
        const saved = await persistAllDirtyRows();
        if (!saved) {
          setIsTransitioning(false);
          return;
        }
      }
      await onSubmitRun(run.id);
    } catch (err: any) {
      setGlobalError(err?.message || 'Unable to submit payroll run for approval.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const handleApproveAction = async () => {
    if (!onApproveRun) return;
    setIsTransitioning(true);
    setGlobalError(null);
    try {
      await onApproveRun(run.id);
    } catch (err: any) {
      setGlobalError(err?.message || 'Unable to approve payroll run.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const handleRejectAction = async () => {
    if (!onRejectRun) return;
    const reason = rejectReason.trim() || 'Returned for payroll verification before approval';
    setIsTransitioning(true);
    setGlobalError(null);
    try {
      await onRejectRun(run.id, reason);
      setShowRejectBox(false);
      setRejectReason('');
    } catch (err: any) {
      setGlobalError(err?.message || 'Unable to return payroll run to draft.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const handleFinalizeAction = async () => {
    if (!onFinalizeRun) return;
    setIsTransitioning(true);
    setGlobalError(null);
    try {
      await onFinalizeRun(run.id);
    } catch (err: any) {
      setGlobalError(err?.message || 'Unable to finalize payroll run.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const filteredComputedRows = useMemo(() => {
    const q = rowSearch.trim().toLowerCase();
    return computedRows.filter((r) => {
      if (rowFilter === 'partial' && r.daysWorked >= r.daysInMonth) return false;
      if (rowFilter === 'leave' && !r.item.has_qualifying_leave && r.leaveAllowance <= 0) return false;
      if (!q) return true;
      return (
        r.employeeName.toLowerCase().includes(q) ||
        (r.item.employee?.staff_id || '').toLowerCase().includes(q)
      );
    });
  }, [computedRows, rowSearch, rowFilter]);

  const partialMonthCount = useMemo(
    () => computedRows.filter((r) => r.daysWorked < r.daysInMonth).length,
    [computedRows]
  );

  const onLeaveCount = useMemo(
    () => computedRows.filter((r) => Boolean(r.item.has_qualifying_leave) || r.leaveAllowance > 0).length,
    [computedRows]
  );

  const scrollTableToSection = (section: 'salary' | 'days' | 'deductions' | 'net' | 'benefits') => {
    setActiveJumpSection(section);
    const el = tableScrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const ratioMap: Record<typeof section, number> = {
      salary: 0,
      days: 0.34,
      deductions: 0.65,
      net: 0.88,
      benefits: 1,
    };
    const left = Math.round(maxScroll * ratioMap[section]);
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ left, behavior: 'smooth' });
    } else {
      el.scrollLeft = left;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/55 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={`Payroll Schedule ${run.run_number || run.id}`}
    >
      <div className="bg-white rounded-xl w-full max-w-[96vw] h-[93vh] border border-[#D8D6D0] border-t-[3px] border-t-[#0B1F3A] shadow-[0_24px_64px_rgba(15,23,42,0.28)] flex flex-col overflow-hidden text-[#0F172A]">
        {/* Crisp Editorial Treasury Schedule Header (No Monogram Icon) */}
        <div className="px-6 py-4 bg-[#FAF9F7] border-b border-[#E5E3DD] flex flex-wrap items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#475569]">
              Citadel Treasury Schedule · {run.run_number || `PR-${run.id}`}
            </div>
            <h2 className="font-editorial text-2xl sm:text-[26px] font-semibold tracking-[-0.015em] text-[#0F172A] leading-tight mt-0.5">
              {run.title || run.period_label || `Payroll Schedule — ${run.run_number || `PR-${run.id}`}`}
            </h2>
            <div className="flex items-center gap-2.5 flex-wrap text-xs text-[#475569] mt-1">
              <span className="font-mono tabular-nums font-medium text-[#334155]">
                {run.period_start} → {run.period_end} ({runDaysInMonth} days)
              </span>
              <span className="text-[#CBD5E1]" aria-hidden="true">|</span>
              <span className={`inline-flex items-center gap-1 ${isDraft ? 'font-bold text-[#174EA6]' : 'font-medium text-[#334155]'}`}>
                <span>1. Prepare &amp; Edit Draft</span>
                {!isDraft && <Check className="w-3.5 h-3.5 text-[#174EA6]" strokeWidth={2.5} />}
              </span>
              <span className="text-[#94A3B8]" aria-hidden="true">—</span>
              <span className={`inline-flex items-center gap-1 ${isPendingApproval ? 'font-bold text-[#174EA6]' : isApproved || (!isDraft && !isPendingApproval) ? 'font-medium text-[#334155]' : 'text-[#64748B]'}`}>
                <span>2. Approver Review</span>
                {(isApproved || (!isDraft && !isPendingApproval)) && <Check className="w-3.5 h-3.5 text-[#174EA6]" strokeWidth={2.5} />}
              </span>
              <span className="text-[#94A3B8]" aria-hidden="true">—</span>
              <span className={`inline-flex items-center gap-1 ${!isDraft && !isPendingApproval ? 'font-bold text-[#0F172A]' : 'text-[#64748B]'}`}>
                {!isDraft && !isPendingApproval && <Lock className="w-3 h-3 text-[#174EA6]" strokeWidth={2.2} />}
                <span>3. Approved &amp; Locked</span>
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleExportScheduleXlsx}
              disabled={computedRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-[#F8FAFC] hover:border-[#0B1F3A] disabled:opacity-40 text-[#1E293B] border border-[#D5D3CD] rounded-lg text-xs font-semibold cursor-pointer transition"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#174EA6]" />
              <span>Export Excel (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => void onExportBankCsv(run, items)}
              disabled={items.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0B1F3A] hover:bg-[#174EA6] disabled:opacity-40 text-white rounded-lg text-xs font-semibold shadow-xs cursor-pointer transition"
            >
              <Download className="w-3.5 h-3.5 text-white" />
              <span>Export Bank CSV</span>
            </button>
            <button
              type="button"
              aria-label="Close pay run breakdown"
              onClick={onClose}
              className="p-2 text-[#475569] hover:text-[#0F172A] hover:bg-black/5 rounded-lg cursor-pointer transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Architectural 2-Zone Summary Strip (Matches High-Clarity Treasury Layout — Blue Net Pay, Zero Green) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 border-b border-[#E5E3DD] bg-white shrink-0">
          {/* Left 9 Cols: Hero Monthly Net Pay + Gross + Gross Incl. Leave + Deductions */}
          <div className="lg:col-span-9 grid grid-cols-1 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#ECEAE4]">
            <div className="px-6 py-4 flex flex-col justify-center">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#475569]">
                Monthly Net Pay
              </div>
              <div className="text-2xl sm:text-[26px] font-extrabold text-[#174EA6] tabular-nums tracking-tight leading-snug mt-1">
                {formatNaira(totals.monthlyNetPay)}
              </div>
              <div className="text-[11px] font-medium text-[#475569] mt-0.5 tabular-nums">
                {totals.headcount} Staff · {isDraft ? 'Editable Draft' : isPendingApproval ? 'Pending Approval' : 'Final Disbursement'}
              </div>
            </div>

            <div className="px-5 py-4 flex flex-col justify-center">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#475569]">
                Monthly Gross
              </div>
              <div className="text-lg font-bold text-[#0F172A] tabular-nums mt-1">
                {formatNaira(totals.monthlyGross)}
              </div>
            </div>

            <div className="px-5 py-4 flex flex-col justify-center">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#475569]">
                Gross Incl. Leave
              </div>
              <div className="text-lg font-bold text-[#0F172A] tabular-nums mt-1">
                {formatNaira(totals.totalGrossWithLeave)}
              </div>
            </div>

            <div className="px-5 py-4 flex flex-col justify-center">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#475569]">
                Employee Deductions
              </div>
              <div className="text-lg font-bold text-[#9F1239] tabular-nums mt-1">
                {totals.totalDeductions > 0 ? `-${formatNaira(totals.totalDeductions)}` : formatNaira(0)}
              </div>
            </div>
          </div>

          {/* Right 3 Cols: Shaded Separate Employer Benefits Panel */}
          <div className="lg:col-span-3 px-5 py-4 bg-[#F7F6F2] border-t lg:border-t-0 lg:border-l border-[#E5E3DD] flex flex-col justify-center space-y-2">
            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#475569]">
              Employer Benefits (Separate)
            </div>
            <div className="flex items-center justify-between text-xs pt-1 border-t border-[#E6E4DC]">
              <span className="text-[#334155] font-medium">Employer Pension</span>
              <span className="font-mono font-bold text-[#0F172A] tabular-nums">{formatNaira(totals.employerPension)}</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#334155] font-medium">NSITF (1%)</span>
              <span className="font-mono font-bold text-[#0F172A] tabular-nums">{formatNaira(totals.nsitf)}</span>
            </div>
          </div>
        </div>

        {/* Status / Immutability Strip & Draft Employee Add Toolbar */}
        <div className="px-6 pt-3 pb-1 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
          <div className="flex-1 min-w-[260px] flex items-center gap-2.5 flex-wrap px-3.5 py-2 bg-[#F8F7F4] border border-[#E5E3DD] rounded-lg">
            {isDraft ? (
              <span className="inline-flex items-center gap-2 flex-wrap text-[#334155]">
                <span className="inline-flex items-center gap-1 text-[#174EA6] font-bold text-[11px]">
                  <Pencil className="w-3.5 h-3.5" />
                  Editable Inputs:
                </span>
                <span className="text-[11px] text-[#334155]">
                  Days Worked, Leave Allowance (unlocks automatically for staff with Approved Leave), ETR %, Voluntary Pension, and Development Levy.
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 text-[#334155] font-medium">
                <Lock className="w-3.5 h-3.5 text-[#174EA6] shrink-0" />
                <span>
                  {isPendingApproval
                    ? 'Submitted for higher-level approval. Editing is locked unless returned to draft.'
                    : 'Approved / finalized payroll record is immutable. Create an Adjustment Run for any post-approval corrections.'}
                </span>
              </span>
            )}
            {run.rejection_reason && isDraft && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold">
                <AlertCircle className="w-3.5 h-3.5" />
                Returned: {run.rejection_reason}
              </span>
            )}
          </div>

          {isDraft && onAddEmployee && addableEmployees.length > 0 && (
            <div className="flex items-center gap-2">
              <UserPlus className="w-3.5 h-3.5 text-[#475569] shrink-0" />
              <select
                aria-label="Add employee to draft payroll run"
                value={addingEmployeeId}
                onChange={(e) => setAddingEmployeeId(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-[#D5D3CD] rounded-lg text-xs text-[#0F172A] max-w-[210px]"
              >
                <option value="">Add eligible employee...</option>
                {addableEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.lastName}, {emp.firstName} ({emp.staffId})
                  </option>
                ))}
              </select>
              <input
                type="number"
                aria-label="Initial days worked for added employee"
                min={0}
                max={runDaysInMonth}
                value={addingDaysWorked}
                onChange={(e) => setAddingDaysWorked(e.target.value)}
                className="w-16 px-2 py-1.5 bg-white border border-blue-300 rounded-lg text-xs text-right font-mono text-[#0F172A]"
                title="Days worked"
              />
              <button
                type="button"
                disabled={!addingEmployeeId || isAddingEmployee}
                onClick={() => void handleAddEmployeeSubmit()}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0B1F3A] hover:bg-[#174EA6] disabled:opacity-40 text-white rounded-lg text-xs font-semibold cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
          )}
        </div>

        {/* Global Alerts */}
        {(globalError || globalNotice || invalidRowCount > 0) && (
          <div className="px-6 pt-2 bg-white space-y-1.5 shrink-0">
            {globalError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 px-3.5 py-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold"
              >
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {globalError}
                </span>
                <button type="button" onClick={() => setGlobalError(null)} className="text-rose-500 hover:text-rose-800 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {globalNotice && (
              <div className="flex items-center gap-1.5 px-3.5 py-2 bg-[#EFF6FF] border border-blue-200 text-[#174EA6] rounded-lg text-xs font-semibold">
                <CheckCircle2 className="w-4 h-4 text-[#174EA6] shrink-0" />
                {globalNotice}
              </div>
            )}
            {invalidRowCount > 0 && isDraft && (
              <div className="flex items-center gap-1.5 px-3.5 py-1.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                {invalidRowCount} employee row(s) have validation errors. Resolve highlighted inputs before submitting payroll.
              </div>
            )}
          </div>
        )}

        {/* Main 18-Column Schedule Table + Separate Employer Benefits */}
        <div className="flex-1 overflow-auto px-6 py-3 bg-white flex flex-col gap-3">
          {/* Clean Editorial Utility Bar: Search, Underlined Quick Filters & Quiet Section Links */}
          {!loading && computedRows.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5E3DD] pb-2.5 shrink-0">
              <div className="flex flex-wrap items-center gap-5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={rowSearch}
                    onChange={(e) => setRowSearch(e.target.value)}
                    placeholder="Find employee..."
                    aria-label="Find employee in payroll schedule"
                    className="pl-8 pr-3 py-1.5 w-52 bg-white border border-[#D5D3CD] rounded-lg text-xs text-[#0F172A] placeholder-[#64748B] focus:outline-none focus:border-[#174EA6]"
                  />
                </div>
                <div className="inline-flex items-center gap-4 text-xs">
                  <button
                    type="button"
                    onClick={() => setRowFilter('all')}
                    className={`pb-2 -mb-[11px] border-b-2 cursor-pointer transition ${
                      rowFilter === 'all'
                        ? 'border-[#174EA6] text-[#174EA6] font-bold'
                        : 'border-transparent text-[#475569] font-semibold hover:text-[#0F172A]'
                    }`}
                  >
                    All ({computedRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRowFilter('partial')}
                    className={`pb-2 -mb-[11px] border-b-2 cursor-pointer transition ${
                      rowFilter === 'partial'
                        ? 'border-[#174EA6] text-[#174EA6] font-bold'
                        : 'border-transparent text-[#475569] font-semibold hover:text-[#0F172A]'
                    }`}
                  >
                    Partial Month ({partialMonthCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRowFilter('leave')}
                    className={`pb-2 -mb-[11px] border-b-2 cursor-pointer transition ${
                      rowFilter === 'leave'
                        ? 'border-[#174EA6] text-[#174EA6] font-bold'
                        : 'border-transparent text-[#475569] font-semibold hover:text-[#0F172A]'
                    }`}
                  >
                    On Leave ({onLeaveCount})
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap text-xs">
                <span className="text-[11px] text-[#64748B] font-medium">Jump to:</span>
                {(
                  [
                    { id: 'salary', label: '1–5 Salary' },
                    { id: 'days', label: '6–11 Days & Leave' },
                    { id: 'deductions', label: '12–16 Tax & Deductions' },
                    { id: 'net', label: '17–18 Net Pay' },
                    { id: 'benefits', label: 'Employer Benefits' },
                  ] as const
                ).map((sec, idx) => (
                  <React.Fragment key={sec.id}>
                    {idx > 0 && <span className="text-[#CBD5E1]" aria-hidden="true">·</span>}
                    <button
                      type="button"
                      onClick={() => scrollTableToSection(sec.id)}
                      className={`text-xs cursor-pointer transition ${
                        activeJumpSection === sec.id
                          ? 'text-[#174EA6] font-bold underline underline-offset-4'
                          : 'text-[#475569] font-medium hover:text-[#0F172A]'
                      }`}
                    >
                      {sec.label}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-16 text-center text-xs text-[#475569]">
              Loading approved Citadel payroll schedule...
            </div>
          ) : computedRows.length === 0 ? (
            <div className="py-16 text-center text-xs text-[#475569]">
              No employees are currently included in this payroll run. Use the &ldquo;Add eligible employee&rdquo; bar above to add staff.
            </div>
          ) : (
            <div ref={tableScrollRef} className="border border-[#E2E0DA] rounded-lg overflow-x-auto bg-white flex-1">
              <table className="min-w-[2150px] w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-20">
                  {/* Super-Header Grouping Row — Subtle Warm-Stone & Soft Blue */}
                  <tr className="text-[11px] font-semibold tracking-tight border-b border-[#E5E3DD]">
                    <th
                      colSpan={11}
                      className="py-2.5 px-4 bg-[#F6F5F1] text-[#0F172A] border-r border-[#E2E0DA]"
                    >
                      Emoluments, Proration &amp; Leave Allowance (Columns 1–11)
                    </th>
                    <th
                      colSpan={7}
                      className="py-2.5 px-4 bg-[#F1F5FA] text-[#0F172A] border-r border-[#DCE5F2]"
                    >
                      Employee Deductions &amp; Net Pay (Columns 12–18)
                    </th>
                    <th
                      colSpan={2}
                      className="py-2.5 px-4 bg-[#F7F6F2] text-[#334155] border-r border-[#E2E0DA]"
                    >
                      Employer Benefits (Separate — Not Deducted)
                    </th>
                    <th className="py-2.5 px-3 bg-[#F6F5F1] text-[#475569] text-center">
                      Actions
                    </th>
                  </tr>

                  {/* Exact 18 Approved Column Headers + Separate Employer Benefits */}
                  <tr className="bg-[#FAF9F7] border-b border-[#E2E0DA] text-[10px] font-bold text-[#334155] uppercase tracking-[0.05em]">
                    <th className="py-3 px-4 sticky left-0 z-30 bg-[#FAF9F7] border-r border-[#E5E3DD] min-w-[210px]">
                      1. Employee Name (Surname, Name)
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">2. Basic</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">3. Housing</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">4. Transport</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F3F2EE] text-[#0F172A]">
                      5. Total Monthly Gross Emolument
                    </th>
                    <th className="py-3 px-2.5 text-center whitespace-nowrap">
                      6. Number of Days in the Month
                    </th>
                    <th className="py-3 px-2.5 text-center whitespace-nowrap bg-[#EFF6FF] text-[#174EA6]">
                      7. Number of Days Worked
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">8. Earning per Day</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">9. Month Gross</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#EFF6FF] text-[#174EA6]">
                      10. Leave Allowance
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F3F2EE] text-[#0F172A] border-r border-[#E2E0DA]">
                      11. Total Gross Emolument with Leave
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">
                      12. Pension Contribution
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#EFF6FF] text-[#174EA6]">
                      13. Voluntary Pension Contribution
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#EFF6FF] text-[#174EA6] min-w-[165px]">
                      14. PAYE at Effective Tax Rate (ETR)
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">15. Loan Deduction</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#EFF6FF] text-[#174EA6]">
                      16. Development Levy
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-rose-50/70 text-[#9F1239]">
                      17. Total Deductions
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap bg-[#EFF6FF] text-[#174EA6] border-r border-blue-200/80">
                      18. Monthly Net Pay
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F7F6F2] text-[#334155]">
                      Employer Pension
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F7F6F2] text-[#334155] border-r border-[#E2E0DA]">
                      NSITF
                    </th>
                    <th className="py-3 px-3 text-center whitespace-nowrap">Controls</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100 bg-white">
                  {filteredComputedRows.length === 0 ? (
                    <tr>
                      <td colSpan={21} className="py-10 px-4 text-center text-xs text-slate-500">
                        No employees match this filter. Click &ldquo;All&rdquo; or clear the search box to see everyone in this run.
                      </td>
                    </tr>
                  ) : filteredComputedRows.map((row) => {
                    const rowError = serverRowErrors[row.item.id] || row.validationErrors[0] || null;
                    const isSaving = Boolean(savingRows[row.item.id]);
                    const justSaved = Boolean(savedRows[row.item.id]);

                    return (
                      <tr
                        key={row.item.id}
                        className={`transition-colors ${
                          rowError
                            ? 'bg-rose-50/60'
                            : row.isDirty
                              ? 'bg-[#EFF6FF]/50'
                              : 'hover:bg-slate-50/80'
                        }`}
                      >
                        {/* 1. Employee Name (Surname, Name) */}
                        <td className="py-3 px-4 sticky left-0 z-10 bg-white border-r border-slate-200/80 align-top">
                          <div className="font-bold text-slate-900 whitespace-nowrap">{row.employeeName}</div>
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                            {row.item.employee?.staff_id && (
                              <span className="text-[10px] font-mono text-slate-400">
                                {row.item.employee.staff_id}
                              </span>
                            )}
                            {row.item.has_qualifying_leave && (
                              <span
                                className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-blue-200 text-[#174EA6] text-[9px] font-bold"
                                title={
                                  row.item.qualifying_leave_dates
                                    ? `${row.item.qualifying_leave_type || 'Approved Leave'}: ${row.item.qualifying_leave_dates}`
                                    : 'Approved leave in this payroll month — Leave Allowance enabled'
                                }
                              >
                                Approved Leave
                              </span>
                            )}
                            {justSaved && !row.isDirty && (
                              <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-blue-200 text-[#174EA6] text-[9px] font-bold">
                                <Check className="w-2.5 h-2.5" />
                                Saved
                              </span>
                            )}
                          </div>
                          {rowError && (
                            <div role="alert" className="mt-1 text-[10px] font-semibold text-rose-700 leading-snug max-w-[190px]">
                              {rowError}
                            </div>
                          )}
                        </td>

                        {/* 2. Basic */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatNaira(row.basic)}
                        </td>

                        {/* 3. Housing */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatNaira(row.housing)}
                        </td>

                        {/* 4. Transport */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatNaira(row.transport)}
                        </td>

                        {/* 5. Total Monthly Gross Emolument */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900 bg-slate-50/60 whitespace-nowrap">
                          {formatNaira(row.monthlyGross)}
                        </td>

                        {/* 6. Number of Days in the Month */}
                        <td className="py-3 px-2.5 text-center font-mono tabular-nums text-slate-500">
                          {row.daysInMonth}
                        </td>

                        {/* 7. Number of Days Worked (HR Editable) */}
                        <td className="py-3 px-2 text-center bg-[#EFF6FF]/40">
                          {isDraft ? (
                            <input
                              type="number"
                              aria-label={`Days worked for ${row.employeeName}`}
                              min={0}
                              max={row.daysInMonth}
                              step={1}
                              value={row.draft.daysWorked}
                              onChange={(e) => handleFieldChange(row.item.id, 'daysWorked', e.target.value)}
                              onBlur={() => {
                                if (dirtyRows[row.item.id]) void persistRow(row.item.id);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void persistRow(row.item.id);
                              }}
                              className="w-16 px-2 py-1 text-right font-mono text-xs bg-white border border-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] text-slate-900 font-bold"
                            />
                          ) : (
                            <span className="font-mono tabular-nums font-bold text-[#174EA6]">{row.daysWorked}</span>
                          )}
                        </td>

                        {/* 8. Earning per Day */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatNaira(row.earningPerDay)}
                        </td>

                        {/* 9. Month Gross */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                          {formatNaira(row.monthGross)}
                        </td>

                        {/* 10. Leave Allowance (HR Editable ONLY for Qualifying Leave) */}
                        <td className="py-3 px-2 text-right bg-[#EFF6FF]/35">
                          {isDraft && row.item.has_qualifying_leave ? (
                            <div className="flex flex-col items-end">
                              <input
                                type="number"
                                aria-label={`Leave allowance for ${row.employeeName}`}
                                min={0}
                                step="0.01"
                                value={row.draft.leaveAllowance}
                                onChange={(e) => handleFieldChange(row.item.id, 'leaveAllowance', e.target.value)}
                                onBlur={() => {
                                  if (dirtyRows[row.item.id]) void persistRow(row.item.id);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void persistRow(row.item.id);
                                }}
                                className="w-24 px-2 py-1 text-right font-mono text-xs bg-white border border-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] text-slate-900 font-bold"
                              />
                              {row.item.qualifying_leave_dates && (
                                <span className="text-[9px] text-[#174EA6] mt-0.5 whitespace-nowrap">
                                  {row.item.qualifying_leave_dates}
                                </span>
                              )}
                            </div>
                          ) : isDraft ? (
                            <div
                              className="flex flex-col items-end"
                              title="Leave Allowance unlocks automatically once this employee has an Approved leave in this month."
                            >
                              <input
                                type="number"
                                aria-label={`Leave allowance for ${row.employeeName}`}
                                value="0"
                                disabled
                                className="w-24 px-2 py-1 text-right font-mono text-xs bg-slate-100 border border-slate-200 rounded-lg text-slate-400 cursor-not-allowed"
                              />
                              <span className="text-[9px] text-slate-400 mt-0.5 whitespace-nowrap">
                                Needs approved leave
                              </span>
                            </div>
                          ) : (
                            <span className="font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {formatNaira(row.leaveAllowance)}
                            </span>
                          )}
                        </td>

                        {/* 11. Total Gross Emolument with Leave */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-slate-900 bg-slate-50/60 border-r border-slate-200/80 whitespace-nowrap">
                          {formatNaira(row.totalGrossWithLeave)}
                        </td>

                        {/* 12. Pension Contribution (8% BHT) */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatNaira(row.pensionContribution)}
                        </td>

                        {/* 13. Voluntary Pension Contribution (HR Editable) */}
                        <td className="py-3 px-2 text-right bg-[#EFF6FF]/35">
                          {isDraft ? (
                            <input
                              type="number"
                              aria-label={`Voluntary pension for ${row.employeeName}`}
                              min={0}
                              step="0.01"
                              value={row.draft.voluntaryPension}
                              onChange={(e) => handleFieldChange(row.item.id, 'voluntaryPension', e.target.value)}
                              onBlur={() => {
                                if (dirtyRows[row.item.id]) void persistRow(row.item.id);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void persistRow(row.item.id);
                              }}
                              className="w-24 px-2 py-1 text-right font-mono text-xs bg-white border border-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] text-slate-900"
                            />
                          ) : (
                            <span className="font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {formatNaira(row.voluntaryPension)}
                            </span>
                          )}
                        </td>

                        {/* 14. PAYE at Effective Tax Rate (ETR Editable + Computed Amount) */}
                        <td className="py-3 px-2 text-right bg-[#EFF6FF]/35">
                          <div className="flex flex-col items-end gap-1">
                            {isDraft ? (
                              <div className="inline-flex items-center gap-1">
                                <span className="text-[10px] font-semibold text-slate-500">ETR</span>
                                <input
                                  type="number"
                                  aria-label={`ETR percentage for ${row.employeeName}`}
                                  min={0}
                                  max={100}
                                  step="0.0001"
                                  value={row.draft.payeEtr}
                                  onChange={(e) => handleFieldChange(row.item.id, 'payeEtr', e.target.value)}
                                  onBlur={() => {
                                    if (dirtyRows[row.item.id]) void persistRow(row.item.id);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void persistRow(row.item.id);
                                  }}
                                  className="w-20 px-1.5 py-1 text-right font-mono text-xs bg-white border border-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] text-slate-900 font-bold"
                                />
                                <span className="text-[10px] font-semibold text-slate-500">%</span>
                              </div>
                            ) : (
                              <span className="text-[10px] font-mono text-slate-500">
                                ETR: {row.payeEtr.toFixed(4)}%
                              </span>
                            )}
                            <span className="font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                              {formatNaira(row.payeTax)}
                            </span>
                          </div>
                        </td>

                        {/* 15. Loan Deduction */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatNaira(row.loanDeduction)}
                        </td>

                        {/* 16. Development Levy (HR Editable) */}
                        <td className="py-3 px-2 text-right bg-[#EFF6FF]/35">
                          {isDraft ? (
                            <input
                              type="number"
                              aria-label={`Development levy for ${row.employeeName}`}
                              min={0}
                              step="0.01"
                              value={row.draft.developmentLevy}
                              onChange={(e) => handleFieldChange(row.item.id, 'developmentLevy', e.target.value)}
                              onBlur={() => {
                                if (dirtyRows[row.item.id]) void persistRow(row.item.id);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void persistRow(row.item.id);
                              }}
                              className="w-22 px-2 py-1 text-right font-mono text-xs bg-white border border-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] text-slate-900"
                            />
                          ) : (
                            <span className="font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {formatNaira(row.developmentLevy)}
                            </span>
                          )}
                        </td>

                        {/* 17. Total Deductions */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums font-bold text-rose-700 bg-rose-50/40 whitespace-nowrap">
                          {formatNaira(row.totalDeductions)}
                        </td>

                        {/* 18. Monthly Net Pay */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-extrabold text-[#174EA6] bg-[#EFF6FF]/60 border-r border-blue-200/80 whitespace-nowrap">
                          {formatNaira(row.monthlyNetPay)}
                        </td>

                        {/* Separate Benefit 1: Employer Pension (10% BHT) */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 bg-slate-50/50 whitespace-nowrap">
                          {formatNaira(row.employerPension)}
                        </td>

                        {/* Separate Benefit 2: NSITF (1% Month Gross) */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 bg-slate-50/50 border-r border-slate-200/80 whitespace-nowrap">
                          {formatNaira(row.nsitf)}
                        </td>

                        {/* Row Actions */}
                        <td className="py-3 px-2.5 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1.5">
                            {isDraft && row.isDirty && (
                              <button
                                type="button"
                                disabled={isSaving || row.validationErrors.length > 0}
                                onClick={() => void persistRow(row.item.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-40 text-white rounded-lg text-[10px] font-semibold cursor-pointer"
                              >
                                <Save className="w-3 h-3" />
                                <span>{isSaving ? '...' : 'Save'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                onViewPayslip({
                                  ...row.item,
                                  payroll_run: row.item.payroll_run ?? {
                                    id: run.id,
                                    run_number: run.run_number,
                                    title: run.title,
                                    period_label: run.period_label || run.title,
                                    pay_date: run.pay_date,
                                    period_start: run.period_start,
                                    period_end: run.period_end,
                                    status: run.status,
                                  },
                                })
                              }
                              className="px-2.5 py-1 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-[10px] font-semibold cursor-pointer"
                            >
                              Payslip
                            </button>
                            {isDraft && onRemoveItem ? (
                              <button
                                type="button"
                                aria-label={`Remove ${row.employeeName} from payroll run`}
                                onClick={() => void handleRemoveRow(row.item.id, row.employeeName)}
                                className="p-1 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                                title="Remove employee from draft run"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ) : row.item.payment_status === 'paid' ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EFF6FF] border border-blue-200 text-[#174EA6]">
                                Paid
                              </span>
                            ) : !isDraft ? (
                              <button
                                type="button"
                                onClick={() => void onMarkPaid(row.item.id)}
                                className="px-2.5 py-1 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-[10px] font-semibold cursor-pointer"
                              >
                                Mark Paid
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>

                {/* Clean Totals Footer Row */}
                <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-bold text-slate-900">
                  <tr>
                    <td className="py-3 px-4 sticky left-0 z-10 bg-slate-50 border-r border-slate-200 uppercase text-[11px] tracking-wider">
                      TOTAL ({totals.headcount} Staff)
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.basic)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.housing)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.transport)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-extrabold">{formatNaira(totals.monthlyGross)}</td>
                    <td className="py-3 px-2.5 text-center font-mono text-slate-400">—</td>
                    <td className="py-3 px-2.5 text-center font-mono text-slate-400">—</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.earningPerDay)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.monthGross)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.leaveAllowance)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-extrabold border-r border-slate-200">
                      {formatNaira(totals.totalGrossWithLeave)}
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.pensionContribution)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.voluntaryPension)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.payeTax)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.loanDeduction)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.developmentLevy)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums font-extrabold text-rose-700">{formatNaira(totals.totalDeductions)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-extrabold text-[#174EA6] border-r border-blue-200">
                      {formatNaira(totals.monthlyNetPay)}
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700">{formatNaira(totals.employerPension)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums text-slate-700 border-r border-slate-200">
                      {formatNaira(totals.nsitf)}
                    </td>
                    <td className="py-3 px-2.5" />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        {/* Rejection Reason Bar (when returning pending/approved run to draft) */}
        {showRejectBox && (
          <div className="px-6 py-3 bg-[#EFF6FF] border-t border-blue-200 flex flex-wrap items-center gap-2 shrink-0 text-xs">
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Enter reason for returning payroll run to HR draft..."
              className="flex-1 min-w-[240px] px-3 py-1.5 bg-white border border-blue-200 rounded-xl text-xs text-slate-900"
            />
            <button
              type="button"
              disabled={isTransitioning}
              onClick={() => void handleRejectAction()}
              className="px-3.5 py-1.5 bg-[#0B1F3A] hover:bg-[#174EA6] text-white font-semibold rounded-xl cursor-pointer"
            >
              Confirm Return to Draft
            </button>
            <button
              type="button"
              onClick={() => setShowRejectBox(false)}
              className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 font-semibold rounded-xl cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Clean White Footer — Preserved Maker-Checker Approval Controls */}
        <div className="px-6 py-3 bg-white border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-500 font-medium">
            Employer Pension ({formatNaira(totals.employerPension)}) and NSITF ({formatNaira(totals.nsitf)}) are employer benefits and are excluded from employee deductions.
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isDraft && dirtyRowIds.length > 0 && (
              <button
                type="button"
                disabled={invalidRowCount > 0}
                onClick={() => void persistAllDirtyRows()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white hover:bg-slate-50 disabled:opacity-40 text-[#174EA6] border border-blue-200 font-semibold rounded-xl text-xs cursor-pointer"
              >
                <Save className="w-3.5 h-3.5 text-[#174EA6]" />
                <span>Save All Changes ({dirtyRowIds.length})</span>
              </button>
            )}

            {isDraft && useMakerCheckerFlow && onSubmitRun && (
              <button
                type="button"
                disabled={isTransitioning || invalidRowCount > 0 || computedRows.length === 0}
                onClick={() => void handleSubmitAction()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-40 text-white font-semibold rounded-xl shadow-xs text-xs cursor-pointer transition"
              >
                <Send className="w-3.5 h-3.5 text-white" />
                <span>Submit for Approval</span>
              </button>
            )}

            {isPendingApproval && onApproveRun && (
              <>
                {isPreparerOrSubmitter && (
                  <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-xl">
                    Self-approval blocked (preparer cannot approve own payroll)
                  </span>
                )}
                {onRejectRun && (
                  <button
                    type="button"
                    disabled={isTransitioning}
                    onClick={() => setShowRejectBox(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white hover:bg-slate-50 text-[#174EA6] border border-blue-200 font-semibold rounded-xl text-xs cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Return to Draft</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isTransitioning || isPreparerOrSubmitter}
                  onClick={() => void handleApproveAction()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-40 text-white font-semibold rounded-xl shadow-xs text-xs cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Approve Payroll</span>
                </button>
              </>
            )}

            {isApproved && onFinalizeRun && (
              <>
                {onRejectRun && (
                  <button
                    type="button"
                    disabled={isTransitioning}
                    onClick={() => setShowRejectBox(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white hover:bg-slate-50 text-[#174EA6] border border-blue-200 font-semibold rounded-xl text-xs cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Return to Draft</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isTransitioning}
                  onClick={() => void handleFinalizeAction()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#0B1F3A] hover:bg-[#174EA6] text-white font-semibold rounded-xl shadow-xs text-xs cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5 text-white" />
                  <span>Finalize &amp; Lock</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-semibold rounded-xl text-xs cursor-pointer transition"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
