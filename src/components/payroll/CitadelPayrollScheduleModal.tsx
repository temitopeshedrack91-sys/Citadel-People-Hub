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
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-[#0D1117]/75 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={`Payroll Schedule ${run.run_number || run.id}`}
    >
      <div className="payroll-ledger-surface rounded-xl w-full max-w-[96vw] h-[93vh] border border-[#D8D0C0] shadow-[0_24px_64px_rgba(12,16,22,0.38)] flex flex-col overflow-hidden text-[#1C2129]">
        {/* Deep Ink Private-Bank Masthead with Monogram Crest */}
        <div className="px-6 py-4 bg-[#141920] text-[#F7F4EE] flex flex-wrap items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            {/* Octagonal Citadel Monogram Crest */}
            <div
              aria-hidden="true"
              className="w-10 h-10 shrink-0 flex items-center justify-center relative"
            >
              <svg viewBox="0 0 40 40" className="w-10 h-10">
                <polygon
                  points="12,2 28,2 38,12 38,28 28,38 12,38 2,28 2,12"
                  fill="#191F28"
                  stroke="#B89658"
                  strokeWidth="1.2"
                />
                <polygon
                  points="13.5,5 26.5,5 35,13.5 35,26.5 26.5,35 13.5,35 5,26.5 5,13.5"
                  fill="none"
                  stroke="#B89658"
                  strokeOpacity="0.38"
                  strokeWidth="0.75"
                />
                <text
                  x="20"
                  y="25.5"
                  textAnchor="middle"
                  fill="#D2B274"
                  fontFamily="Newsreader, Georgia, serif"
                  fontSize="18"
                  fontWeight="500"
                >
                  C
                </text>
              </svg>
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="font-editorial text-xl sm:text-[22px] font-medium tracking-[-0.01em] text-[#FAF7F0] leading-tight">
                  {run.title || run.period_label || `Payroll Schedule — ${run.run_number || `PR-${run.id}`}`}
                </h2>
                <span className="text-[11px] font-mono tracking-wider text-[#C7B89B] border border-[#343C48] bg-[#1B222C] px-2 py-0.5 rounded">
                  {run.run_number || `PR-${run.id}`}
                </span>
                <span className="text-[11px] text-[#9AA1AC] font-mono tabular-nums">
                  {run.period_start} → {run.period_end} ({runDaysInMonth} days)
                </span>
              </div>
              <p className="text-xs text-[#9EA4AE] mt-0.5 truncate">
                Approved Citadel 18-Column Schedule + Separate Employer Benefits
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={handleExportScheduleXlsx}
              disabled={computedRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1A2029] hover:bg-[#222936] disabled:opacity-40 text-[#EDE7DB] border border-[#3A4250] hover:border-[#B89658]/70 rounded-md text-xs font-medium tracking-wide cursor-pointer transition"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#C8A86B]" strokeWidth={1.6} />
              <span>Export Excel (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => void onExportBankCsv(run, items)}
              disabled={items.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#B49254] hover:bg-[#9E7E43] disabled:opacity-40 text-[#141920] border border-[#C6A76C] rounded-md text-xs font-semibold tracking-wide cursor-pointer transition"
            >
              <Download className="w-3.5 h-3.5 text-[#141920]" strokeWidth={1.8} />
              <span>Export Bank CSV</span>
            </button>
            <button
              type="button"
              aria-label="Close pay run breakdown"
              onClick={onClose}
              className="p-2 text-[#9AA1AC] hover:text-[#FAF7F0] hover:bg-white/5 rounded-md cursor-pointer transition"
            >
              <X className="w-4 h-4" strokeWidth={1.7} />
            </button>
          </div>
        </div>
        {/* Signature Fine Aged-Gold Rule */}
        <div className="payroll-gold-rule shrink-0" />

        {/* Document Ledger Approval Stepper */}
        <div className="px-6 py-2.5 bg-[#F4EFE4] border-b border-[#E3DCCD] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Step 1 */}
            <span
              className={`inline-flex items-center gap-1.5 tracking-tight ${
                isDraft
                  ? 'font-semibold text-[#141920]'
                  : 'font-medium text-[#5C616B]'
              }`}
            >
              {!isDraft ? (
                <Check className="w-3.5 h-3.5 text-[#8D6E35]" strokeWidth={2} />
              ) : (
                <span className="w-2 h-2 rounded-full bg-[#A8894C]" />
              )}
              <span>1. Prepare &amp; Edit Draft</span>
            </span>

            <span aria-hidden="true" className="w-7 h-px bg-[#CFC6B4]" />

            {/* Step 2 */}
            <span
              className={`inline-flex items-center gap-1.5 tracking-tight ${
                isPendingApproval
                  ? 'font-semibold text-[#141920]'
                  : isApproved || (!isDraft && !isPendingApproval)
                    ? 'font-medium text-[#5C616B]'
                    : 'font-normal text-[#8D929A]'
              }`}
            >
              {isApproved || (!isDraft && !isPendingApproval) ? (
                <Check className="w-3.5 h-3.5 text-[#8D6E35]" strokeWidth={2} />
              ) : isPendingApproval ? (
                <span className="w-2 h-2 rounded-full bg-[#A8894C]" />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-[#C7BFAE]" />
              )}
              <span>2. Approver Review</span>
            </span>

            <span aria-hidden="true" className="w-7 h-px bg-[#CFC6B4]" />

            {/* Step 3 — Embossed Brass Seal Mark when Approved & Locked */}
            <span
              className={`inline-flex items-center gap-2 tracking-tight ${
                !isDraft && !isPendingApproval
                  ? 'font-semibold text-[#141920]'
                  : 'font-normal text-[#8D929A]'
              }`}
            >
              {!isDraft && !isPendingApproval ? (
                <span
                  aria-hidden="true"
                  className="payroll-ledger-seal w-5 h-5 rounded-full inline-flex items-center justify-center border border-[#7E612D]/40 shrink-0"
                  title="Sealed & Locked Record"
                >
                  <Lock className="w-2.5 h-2.5 text-[#FDF8EA]" strokeWidth={2.2} />
                </span>
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-[#C7BFAE]" />
              )}
              <span>3. Approved &amp; Locked</span>
            </span>
          </div>

          <span className="text-[11px] text-[#666B73]">
            {isDraft
              ? 'Type in any highlighted field and press Enter (or click out) — totals recalculate and save automatically.'
              : isPendingApproval
                ? 'Awaiting independent approver verification before locking.'
                : 'Schedule is approved and locked. Export Excel (.xlsx) or Bank CSV anytime.'}
          </span>
        </div>

        {/* Engraved 7-Metric Summary Band — 100% reconciled to table footer */}
        <div className="px-6 py-3.5 border-b border-[#E5DFD3] grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 shrink-0">
          <div className="payroll-ledger-card rounded-md border px-3.5 py-2.5">
            <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-[#7A7E86]">Employees</div>
            <div className="text-[15px] font-semibold text-[#141920] tabular-nums mt-1">{totals.headcount}</div>
          </div>
          <div className="payroll-ledger-card rounded-md border px-3.5 py-2.5">
            <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-[#7A7E86]">Monthly Gross</div>
            <div className="text-[15px] font-semibold text-[#141920] tabular-nums mt-1">{formatNaira(totals.monthlyGross)}</div>
          </div>
          <div className="payroll-ledger-card rounded-md border px-3.5 py-2.5">
            <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-[#7A7E86]">Gross Incl. Leave</div>
            <div className="text-[15px] font-semibold text-[#141920] tabular-nums mt-1">{formatNaira(totals.totalGrossWithLeave)}</div>
          </div>
          <div className="payroll-ledger-card rounded-md border px-3.5 py-2.5">
            <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-[#7A7E86]">Employee Deductions</div>
            <div className="text-[15px] font-semibold text-[#8B2635] tabular-nums mt-1">{formatNaira(totals.totalDeductions)}</div>
          </div>
          <div className="bg-[#F5EFE1] rounded-md border border-[#C5A66B] px-3.5 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#7E622E]">Monthly Net Pay</div>
            <div className="font-editorial text-[19px] font-semibold text-[#141920] tabular-nums leading-snug mt-0.5">
              {formatNaira(totals.monthlyNetPay)}
            </div>
          </div>
          <div className="payroll-ledger-card rounded-md border px-3.5 py-2.5">
            <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-[#7A7E86]">Employer Pension</div>
            <div className="text-[15px] font-semibold text-[#2A303A] tabular-nums mt-1">{formatNaira(totals.employerPension)}</div>
          </div>
          <div className="payroll-ledger-card rounded-md border px-3.5 py-2.5">
            <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-[#7A7E86]">NSITF (1%)</div>
            <div className="text-[15px] font-semibold text-[#2A303A] tabular-nums mt-1">{formatNaira(totals.nsitf)}</div>
          </div>
        </div>

        {/* Status / Immutability Strip & Draft Employee Add Toolbar */}
        <div className="px-6 pt-3 pb-1 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
          <div className="flex-1 min-w-[260px] flex items-center gap-2.5 flex-wrap px-3.5 py-2 bg-[#F3EEE2] border border-[#E2DAC8] rounded-md">
            {isDraft ? (
              <span className="inline-flex items-center gap-2 flex-wrap text-[#4F545C]">
                <span className="inline-flex items-center gap-1 text-[#846630] font-semibold text-[11px]">
                  <Pencil className="w-3.5 h-3.5" strokeWidth={1.7} />
                  Editable Ledger Inputs:
                </span>
                <span className="text-[11px] text-[#5C616B]">
                  Days Worked, Leave Allowance (unlocks automatically for staff with Approved Leave), ETR %, Voluntary Pension, and Development Levy.
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 text-[#444952] font-normal">
                <Lock className="w-3.5 h-3.5 text-[#9A7B3E] shrink-0" strokeWidth={1.7} />
                <span>
                  {isPendingApproval
                    ? 'Submitted for higher-level approval. Editing is locked unless returned to draft.'
                    : 'Approved / finalized payroll record is immutable. Create an Adjustment Run for any post-approval corrections.'}
                </span>
              </span>
            )}
            {run.rejection_reason && isDraft && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#FBF4E4] border border-[#DFC68E] text-[#7A5B22] text-[11px] font-medium">
                <AlertCircle className="w-3.5 h-3.5" />
                Returned: {run.rejection_reason}
              </span>
            )}
          </div>

          {isDraft && onAddEmployee && addableEmployees.length > 0 && (
            <div className="flex items-center gap-2">
              <UserPlus className="w-3.5 h-3.5 text-[#7A7E86] shrink-0" strokeWidth={1.6} />
              <select
                aria-label="Add employee to draft payroll run"
                value={addingEmployeeId}
                onChange={(e) => setAddingEmployeeId(e.target.value)}
                className="px-2.5 py-1.5 bg-[#FCFBF8] border border-[#DCD4C3] rounded-md text-xs text-[#1C2129] max-w-[210px]"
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
                className="w-16 px-2 py-1.5 bg-[#FFFDF8] border border-[#C8AE79] rounded-md text-xs text-right font-mono text-[#141920]"
                title="Days worked"
              />
              <button
                type="button"
                disabled={!addingEmployeeId || isAddingEmployee}
                onClick={() => void handleAddEmployeeSubmit()}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#141920] hover:bg-[#232A35] disabled:opacity-40 text-[#FAF7F0] rounded-md text-xs font-medium cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
          )}
        </div>

        {/* Global Alerts */}
        {(globalError || globalNotice || invalidRowCount > 0) && (
          <div className="px-6 pt-2 space-y-1.5 shrink-0">
            {globalError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 px-3.5 py-2 bg-[#FBF2F3] border border-[#DFB6BC] text-[#7D2230] rounded-md text-xs font-medium"
              >
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {globalError}
                </span>
                <button type="button" onClick={() => setGlobalError(null)} className="text-[#9E4552] hover:text-[#6B1A26] cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {globalNotice && (
              <div className="flex items-center gap-1.5 px-3.5 py-2 bg-[#EEF5F1] border border-[#C5DACD] text-[#1F563D] rounded-md text-xs font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {globalNotice}
              </div>
            )}
            {invalidRowCount > 0 && isDraft && (
              <div className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#FAF4E4] border border-[#DEC790] text-[#7A5B22] rounded-md text-xs font-medium">
                <AlertCircle className="w-4 h-4 shrink-0 text-[#9A7B3E]" />
                {invalidRowCount} employee row(s) have validation errors. Resolve highlighted inputs before submitting payroll.
              </div>
            )}
          </div>
        )}

        {/* Main 18-Column Schedule Table + Separate Employer Benefits */}
        <div className="flex-1 overflow-auto px-6 py-3 flex flex-col gap-3">
          {/* Minimal Utility Rail: Hairline Search, Underlined Quick Filters & Column-Group Tabs */}
          {!loading && computedRows.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-2.5 shrink-0">
              <div className="flex flex-wrap items-center gap-5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#8A8E96] absolute left-2.5 top-1/2 -translate-y-1/2" strokeWidth={1.6} />
                  <input
                    type="text"
                    value={rowSearch}
                    onChange={(e) => setRowSearch(e.target.value)}
                    placeholder="Find employee..."
                    aria-label="Find employee in payroll schedule"
                    className="pl-8 pr-3 py-1.5 w-48 bg-[#FCFBF8] border border-[#DDD6C7] rounded-md text-xs text-[#1C2129] placeholder-[#9498A0] focus:bg-white focus:outline-none focus:border-[#A8894C]"
                  />
                </div>
                <div className="inline-flex items-center gap-4 text-xs">
                  <button
                    type="button"
                    onClick={() => setRowFilter('all')}
                    className={`pb-1.5 -mb-[11px] border-b-2 font-medium cursor-pointer transition ${
                      rowFilter === 'all'
                        ? 'border-[#141920] text-[#141920] font-semibold'
                        : 'border-transparent text-[#6A6F78] hover:text-[#141920]'
                    }`}
                  >
                    All ({computedRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRowFilter('partial')}
                    className={`pb-1.5 -mb-[11px] border-b-2 font-medium cursor-pointer transition ${
                      rowFilter === 'partial'
                        ? 'border-[#A8894C] text-[#141920] font-semibold'
                        : 'border-transparent text-[#6A6F78] hover:text-[#141920]'
                    }`}
                  >
                    Partial Month ({partialMonthCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRowFilter('leave')}
                    className={`pb-1.5 -mb-[11px] border-b-2 font-medium cursor-pointer transition ${
                      rowFilter === 'leave'
                        ? 'border-[#255940] text-[#1F563D] font-semibold'
                        : 'border-transparent text-[#6A6F78] hover:text-[#141920]'
                    }`}
                  >
                    On Leave ({onLeaveCount})
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-4 flex-wrap text-xs">
                <span className="text-[11px] text-[#8B8F97] font-medium">Jump to:</span>
                {(
                  [
                    { id: 'salary', label: '1–5 Salary' },
                    { id: 'days', label: '6–11 Days & Leave' },
                    { id: 'deductions', label: '12–16 Tax & Deductions' },
                    { id: 'net', label: '17–18 Net Pay' },
                    { id: 'benefits', label: 'Employer Benefits' },
                  ] as const
                ).map((sec) => (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => scrollTableToSection(sec.id)}
                    className={`pb-1.5 -mb-[11px] border-b-2 font-medium cursor-pointer transition ${
                      activeJumpSection === sec.id
                        ? 'border-[#A8894C] text-[#141920] font-semibold'
                        : 'border-transparent text-[#6A6F78] hover:text-[#141920]'
                    }`}
                  >
                    {sec.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-16 text-center text-xs text-[#6A6F78]">
              Loading approved Citadel payroll schedule...
            </div>
          ) : computedRows.length === 0 ? (
            <div className="py-16 text-center text-xs text-[#6A6F78]">
              No employees are currently included in this payroll run. Use the &ldquo;Add eligible employee&rdquo; bar above to add staff.
            </div>
          ) : (
            <div ref={tableScrollRef} className="border border-[#DFD8C9] rounded-lg overflow-x-auto bg-[#FCFBF8] flex-1">
              <table className="min-w-[2150px] w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-20">
                  {/* Super-Header Grouping Row */}
                  <tr className="text-[10px] font-medium uppercase tracking-[0.12em]">
                    <th
                      colSpan={11}
                      className="py-2.5 px-4 bg-[#141920] text-[#F1ECE1] border-r border-[#2B323E]"
                    >
                      Emoluments, Proration &amp; Leave Allowance (Columns 1–11)
                    </th>
                    <th
                      colSpan={7}
                      className="py-2.5 px-4 bg-[#202630] text-[#EAE4D8] border-r border-[#353D4B]"
                    >
                      Employee Deductions &amp; Net Pay (Columns 12–18)
                    </th>
                    <th
                      colSpan={2}
                      className="py-2.5 px-4 bg-[#EDE6D8] text-[#3F3629] border-r border-[#D8CEBA] border-b border-[#D8CEBA]"
                    >
                      Employer Benefits (Separate — Not Deducted)
                    </th>
                    <th className="py-2.5 px-3 bg-[#F6F2E9] text-[#6B6F76] border-b border-[#DFD8C9] text-center">
                      Actions
                    </th>
                  </tr>

                  {/* Exact 18 Approved Column Headers + Separate Employer Benefits */}
                  <tr className="bg-[#FAF7F1] border-b border-[#DFD8C9] text-[10px] font-semibold text-[#5C616B] uppercase tracking-[0.06em]">
                    <th className="py-3 px-4 sticky left-0 z-30 bg-[#FAF7F1] border-r border-[#E6DFD1] min-w-[210px]">
                      1. Employee Name (Surname, Name)
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">2. Basic</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">3. Housing</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">4. Transport</th>
                    <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F4EFE4]/80 text-[#3F3A31]">
                      5. Total Monthly Gross Emolument
                    </th>
                    <th className="py-3 px-2.5 text-center whitespace-nowrap">
                      6. Number of Days in the Month
                    </th>
                    <th className="py-3 px-2.5 text-center whitespace-nowrap bg-[#F7F1E3] text-[#8A6B30]">
                      7. Number of Days Worked
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">8. Earning per Day</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">9. Month Gross</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F7F1E3] text-[#8A6B30]">
                      10. Leave Allowance
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F4EFE4]/80 text-[#3F3A31] border-r border-[#E6DFD1]">
                      11. Total Gross Emolument with Leave
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">
                      12. Pension Contribution
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F7F1E3] text-[#8A6B30]">
                      13. Voluntary Pension Contribution
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F7F1E3] text-[#8A6B30] min-w-[165px]">
                      14. PAYE at Effective Tax Rate (ETR)
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap">15. Loan Deduction</th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F7F1E3] text-[#8A6B30]">
                      16. Development Levy
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#FBF3F4] text-[#8B2635]">
                      17. Total Deductions
                    </th>
                    <th className="py-3 px-3 text-right whitespace-nowrap bg-[#EFF5F1] text-[#1F563D] border-r border-[#D8D0C0]">
                      18. Monthly Net Pay
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F3EFE6] text-[#4C473F]">
                      Employer Pension
                    </th>
                    <th className="py-3 px-2.5 text-right whitespace-nowrap bg-[#F3EFE6] text-[#4C473F] border-r border-[#E5DFD3]">
                      NSITF
                    </th>
                    <th className="py-3 px-3 text-center whitespace-nowrap">Controls</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-[#ECE7DC] bg-[#FCFBF8]">
                  {filteredComputedRows.length === 0 ? (
                    <tr>
                      <td colSpan={21} className="py-10 px-4 text-center text-xs text-[#6A6F78]">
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
                            ? 'bg-[#FDF4F5]'
                            : row.isDirty
                              ? 'bg-[#FAF5E8]/60'
                              : 'hover:bg-[#F7F3EA]/70'
                        }`}
                      >
                        {/* 1. Employee Name (Surname, Name) */}
                        <td className="py-3 px-4 sticky left-0 z-10 bg-[#FCFBF8] border-r border-[#E6DFD1] align-top">
                          <div className="font-semibold text-[#141920] whitespace-nowrap">{row.employeeName}</div>
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                            {row.item.employee?.staff_id && (
                              <span className="text-[10px] font-mono text-[#8A8E96]">
                                {row.item.employee.staff_id}
                              </span>
                            )}
                            {row.item.has_qualifying_leave && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded-xs bg-[#EEF4F0] border border-[#C6D8CC] text-[#24543C] text-[9px] font-semibold tracking-wide"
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
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs bg-[#EEF5F1] border border-[#C6D8CC] text-[#1F563D] text-[9px] font-semibold">
                                <Check className="w-2.5 h-2.5" />
                                Saved
                              </span>
                            )}
                          </div>
                          {rowError && (
                            <div role="alert" className="mt-1 text-[10px] font-medium text-[#8B2635] leading-snug max-w-[190px]">
                              {rowError}
                            </div>
                          )}
                        </td>

                        {/* 2. Basic */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                          {formatNaira(row.basic)}
                        </td>

                        {/* 3. Housing */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                          {formatNaira(row.housing)}
                        </td>

                        {/* 4. Transport */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                          {formatNaira(row.transport)}
                        </td>

                        {/* 5. Total Monthly Gross Emolument */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#141920] bg-[#F6F2E8]/60 whitespace-nowrap">
                          {formatNaira(row.monthlyGross)}
                        </td>

                        {/* 6. Number of Days in the Month */}
                        <td className="py-3 px-2.5 text-center font-mono tabular-nums text-[#5C616B]">
                          {row.daysInMonth}
                        </td>

                        {/* 7. Number of Days Worked (HR Editable) */}
                        <td className="py-3 px-2 text-center bg-[#FAF5EA]/70">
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
                              className="w-16 px-2 py-1 text-right font-mono text-xs bg-white border border-[#C9AE79] rounded focus:outline-none focus:ring-2 focus:ring-[#A8894C]/25 focus:border-[#9A7B3E] text-[#141920] font-semibold"
                            />
                          ) : (
                            <span className="font-mono tabular-nums font-semibold text-[#8A6B30]">{row.daysWorked}</span>
                          )}
                        </td>

                        {/* 8. Earning per Day */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                          {formatNaira(row.earningPerDay)}
                        </td>

                        {/* 9. Month Gross */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums font-semibold text-[#141920] whitespace-nowrap">
                          {formatNaira(row.monthGross)}
                        </td>

                        {/* 10. Leave Allowance (HR Editable ONLY for Qualifying Leave) */}
                        <td className="py-3 px-2 text-right bg-[#FAF5EA]/50">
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
                                className="w-24 px-2 py-1 text-right font-mono text-xs bg-white border border-[#C9AE79] rounded focus:outline-none focus:ring-2 focus:ring-[#A8894C]/25 focus:border-[#9A7B3E] text-[#141920] font-semibold"
                              />
                              {row.item.qualifying_leave_dates && (
                                <span className="text-[9px] text-[#24543C] mt-0.5 whitespace-nowrap">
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
                                className="w-24 px-2 py-1 text-right font-mono text-xs bg-[#F2EEE6] border border-[#E2DACB] rounded text-[#9A9DA4] cursor-not-allowed"
                              />
                              <span className="text-[9px] text-[#91959D] mt-0.5 whitespace-nowrap">
                                Needs approved leave
                              </span>
                            </div>
                          ) : (
                            <span className="font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                              {formatNaira(row.leaveAllowance)}
                            </span>
                          )}
                        </td>

                        {/* 11. Total Gross Emolument with Leave */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#141920] bg-[#F6F2E8]/60 border-r border-[#E6DFD1] whitespace-nowrap">
                          {formatNaira(row.totalGrossWithLeave)}
                        </td>

                        {/* 12. Pension Contribution (8% BHT) */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                          {formatNaira(row.pensionContribution)}
                        </td>

                        {/* 13. Voluntary Pension Contribution (HR Editable) */}
                        <td className="py-3 px-2 text-right bg-[#FAF5EA]/50">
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
                              className="w-24 px-2 py-1 text-right font-mono text-xs bg-white border border-[#C9AE79] rounded focus:outline-none focus:ring-2 focus:ring-[#A8894C]/25 focus:border-[#9A7B3E] text-[#141920]"
                            />
                          ) : (
                            <span className="font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                              {formatNaira(row.voluntaryPension)}
                            </span>
                          )}
                        </td>

                        {/* 14. PAYE at Effective Tax Rate (ETR Editable + Computed Amount) */}
                        <td className="py-3 px-2 text-right bg-[#FAF5EA]/50">
                          <div className="flex flex-col items-end gap-1">
                            {isDraft ? (
                              <div className="inline-flex items-center gap-1">
                                <span className="text-[10px] font-medium text-[#7A7E86]">ETR</span>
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
                                  className="w-20 px-1.5 py-1 text-right font-mono text-xs bg-white border border-[#C9AE79] rounded focus:outline-none focus:ring-2 focus:ring-[#A8894C]/25 focus:border-[#9A7B3E] text-[#141920] font-semibold"
                                />
                                <span className="text-[10px] font-semibold text-[#7A7E86]">%</span>
                              </div>
                            ) : (
                              <span className="text-[10px] font-mono text-[#7A7E86]">
                                ETR: {row.payeEtr.toFixed(4)}%
                              </span>
                            )}
                            <span className="font-mono tabular-nums font-semibold text-[#141920] whitespace-nowrap">
                              {formatNaira(row.payeTax)}
                            </span>
                          </div>
                        </td>

                        {/* 15. Loan Deduction */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                          {formatNaira(row.loanDeduction)}
                        </td>

                        {/* 16. Development Levy (HR Editable) */}
                        <td className="py-3 px-2 text-right bg-[#FAF5EA]/50">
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
                              className="w-22 px-2 py-1 text-right font-mono text-xs bg-white border border-[#C9AE79] rounded focus:outline-none focus:ring-2 focus:ring-[#A8894C]/25 focus:border-[#9A7B3E] text-[#141920]"
                            />
                          ) : (
                            <span className="font-mono tabular-nums text-[#353B45] whitespace-nowrap">
                              {formatNaira(row.developmentLevy)}
                            </span>
                          )}
                        </td>

                        {/* 17. Total Deductions */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums font-semibold text-[#8B2635] bg-[#FDF6F7]/70 whitespace-nowrap">
                          {formatNaira(row.totalDeductions)}
                        </td>

                        {/* 18. Monthly Net Pay */}
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-[#1F563D] bg-[#F2F7F4]/80 border-r border-[#D8D0C0] whitespace-nowrap">
                          {formatNaira(row.monthlyNetPay)}
                        </td>

                        {/* Separate Benefit 1: Employer Pension (10% BHT) */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#4C473F] bg-[#F6F2EA]/75 whitespace-nowrap">
                          {formatNaira(row.employerPension)}
                        </td>

                        {/* Separate Benefit 2: NSITF (1% Month Gross) */}
                        <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#4C473F] bg-[#F6F2EA]/75 border-r border-[#E5DFD3] whitespace-nowrap">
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
                                className="inline-flex items-center gap-1 px-2 py-1 bg-[#141920] hover:bg-[#232A35] disabled:opacity-40 text-[#FAF7F0] rounded text-[10px] font-semibold cursor-pointer"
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
                              className="px-2.5 py-1 bg-[#F4EFE4] hover:bg-[#E9E1D0] border border-[#DDD4C2] text-[#2A303A] rounded text-[10px] font-semibold cursor-pointer"
                            >
                              Payslip
                            </button>
                            {isDraft && onRemoveItem ? (
                              <button
                                type="button"
                                aria-label={`Remove ${row.employeeName} from payroll run`}
                                onClick={() => void handleRemoveRow(row.item.id, row.employeeName)}
                                className="p-1 text-[#8A8E96] hover:text-[#8B2635] hover:bg-[#FBF2F3] rounded cursor-pointer"
                                title="Remove employee from draft run"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ) : row.item.payment_status === 'paid' ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-xs text-[10px] font-semibold bg-[#EEF4F0] border border-[#C6D8CC] text-[#24543C]">
                                Paid
                              </span>
                            ) : !isDraft ? (
                              <button
                                type="button"
                                onClick={() => void onMarkPaid(row.item.id)}
                                className="px-2.5 py-1 bg-[#141920] hover:bg-[#232A35] text-[#FAF7F0] rounded text-[10px] font-semibold cursor-pointer"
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

                {/* Double-Ruled Accounting Totals Footer Row */}
                <tfoot className="bg-[#F3EEE3] border-t-2 border-double border-[#141920] font-semibold text-[#141920]">
                  <tr>
                    <td className="py-3 px-4 sticky left-0 z-10 bg-[#F3EEE3] border-r border-[#D8D0C0] uppercase text-[11px] tracking-[0.06em]">
                      TOTAL ({totals.headcount} Staff)
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.basic)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.housing)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.transport)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-bold">{formatNaira(totals.monthlyGross)}</td>
                    <td className="py-3 px-2.5 text-center font-mono text-[#7A7E86]">—</td>
                    <td className="py-3 px-2.5 text-center font-mono text-[#7A7E86]">—</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.earningPerDay)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.monthGross)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.leaveAllowance)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-bold border-r border-[#D8D0C0]">
                      {formatNaira(totals.totalGrossWithLeave)}
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.pensionContribution)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.voluntaryPension)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.payeTax)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.loanDeduction)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums">{formatNaira(totals.developmentLevy)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums font-bold text-[#8B2635]">{formatNaira(totals.totalDeductions)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-[#1F563D] border-r border-[#D8D0C0]">
                      {formatNaira(totals.monthlyNetPay)}
                    </td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#3F3A31]">{formatNaira(totals.employerPension)}</td>
                    <td className="py-3 px-2.5 text-right font-mono tabular-nums text-[#3F3A31] border-r border-[#D8D0C0]">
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
          <div className="px-6 py-3 bg-[#FAF4E4] border-t border-[#DEC790] flex flex-wrap items-center gap-2 shrink-0 text-xs">
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Enter reason for returning payroll run to HR draft..."
              className="flex-1 min-w-[240px] px-3 py-1.5 bg-white border border-[#CFAF6C] rounded-md text-xs text-[#141920]"
            />
            <button
              type="button"
              disabled={isTransitioning}
              onClick={() => void handleRejectAction()}
              className="px-3.5 py-1.5 bg-[#8A682B] hover:bg-[#725521] text-white font-semibold rounded-md cursor-pointer"
            >
              Confirm Return to Draft
            </button>
            <button
              type="button"
              onClick={() => setShowRejectBox(false)}
              className="px-3 py-1.5 bg-[#FCFBF8] border border-[#DDD4C2] text-[#353B45] font-medium rounded-md cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Restrained Ledger Footer — Preserved Maker-Checker Approval Controls */}
        <div className="px-6 py-3 bg-[#FAF7F1] border-t border-[#E5DFD3] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-[#666B73]">
            Employer Pension ({formatNaira(totals.employerPension)}) and NSITF ({formatNaira(totals.nsitf)}) are employer benefits and are excluded from employee deductions.
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isDraft && dirtyRowIds.length > 0 && (
              <button
                type="button"
                disabled={invalidRowCount > 0}
                onClick={() => void persistAllDirtyRows()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#FCFBF8] hover:bg-[#F3EEE2] disabled:opacity-40 text-[#141920] border border-[#B89658] font-semibold rounded-md text-xs cursor-pointer"
              >
                <Save className="w-3.5 h-3.5 text-[#9A7B3E]" />
                <span>Save All Changes ({dirtyRowIds.length})</span>
              </button>
            )}

            {isDraft && useMakerCheckerFlow && onSubmitRun && (
              <button
                type="button"
                disabled={isTransitioning || invalidRowCount > 0 || computedRows.length === 0}
                onClick={() => void handleSubmitAction()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#141920] hover:bg-[#232A35] disabled:opacity-40 text-[#FAF7F0] border border-[#141920] font-semibold rounded-md text-xs cursor-pointer transition"
              >
                <Send className="w-3.5 h-3.5 text-[#C8A86B]" />
                <span>Submit for Approval</span>
              </button>
            )}

            {isPendingApproval && onApproveRun && (
              <>
                {isPreparerOrSubmitter && (
                  <span className="text-[11px] font-medium text-[#7A5B22] bg-[#FAF4E4] border border-[#DFC790] px-2.5 py-1 rounded-md">
                    Self-approval blocked (preparer cannot approve own payroll)
                  </span>
                )}
                {onRejectRun && (
                  <button
                    type="button"
                    disabled={isTransitioning}
                    onClick={() => setShowRejectBox(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#FCFBF8] hover:bg-[#FAF4E4] text-[#7A5B22] border border-[#D4BD88] font-semibold rounded-md text-xs cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Return to Draft</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isTransitioning || isPreparerOrSubmitter}
                  onClick={() => void handleApproveAction()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#1F563D] hover:bg-[#184430] disabled:opacity-40 text-[#FAF7F0] font-semibold rounded-md text-xs cursor-pointer"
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
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#FCFBF8] hover:bg-[#FAF4E4] text-[#7A5B22] border border-[#D4BD88] font-semibold rounded-md text-xs cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Return to Draft</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isTransitioning}
                  onClick={() => void handleFinalizeAction()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#141920] hover:bg-[#232A35] text-[#FAF7F0] font-semibold rounded-md text-xs cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5 text-[#C8A86B]" />
                  <span>Finalize &amp; Lock</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-[#FCFBF8] hover:bg-[#EFEAE0] text-[#2A303A] border border-[#D7CFC0] font-medium rounded-md text-xs cursor-pointer transition"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
