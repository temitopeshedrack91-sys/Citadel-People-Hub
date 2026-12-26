import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ReceiptText,
  Plus,
  Search,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Trash2,
  X,
  Send,
  ChevronRight,
  ChevronDown,
  FolderKanban,
  Tag,
  Banknote,
} from 'lucide-react';
import { claimRepository, employeeRepository, auditRepository } from '../../services';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import {
  ClaimRequest,
  ClaimEvent,
  ExpenseType,
  Employee,
} from '../../types';
import {
  getClaimActionPermissions,
  isClaimOwnedByUser,
} from '../../utils/hrisAuditHelpers';

/** Safely coerce decimal strings returned by MySQL/Laravel (e.g. "145000.00") to finite numbers. */
function toMoneyNumber(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.-]/g, '');
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function getClaimTotal(claim: ClaimRequest): number {
  return toMoneyNumber(claim.total_amount ?? claim.totalAmount ?? 0);
}

function formatMoney(value: unknown): string {
  const num = toMoneyNumber(value);
  return `₦${num.toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function statusMeta(status: string): { label: string; dot: string; text: string; bg: string } {
  switch (status) {
    case 'PAID':
      return {
        label: 'Paid',
        dot: 'bg-emerald-500',
        text: 'text-emerald-700',
        bg: 'bg-emerald-50 border-emerald-200/80',
      };
    case 'APPROVED':
      return {
        label: 'Approved',
        dot: 'bg-[#174EA6]',
        text: 'text-[#174EA6]',
        bg: 'bg-[#EFF6FF] border-[#174EA6]/20',
      };
    case 'SUBMITTED':
      return {
        label: 'Submitted',
        dot: 'bg-amber-500',
        text: 'text-amber-700',
        bg: 'bg-amber-50 border-amber-200/80',
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        dot: 'bg-rose-500',
        text: 'text-rose-700',
        bg: 'bg-rose-50 border-rose-200/80',
      };
    case 'CANCELLED':
      return {
        label: 'Cancelled',
        dot: 'bg-slate-400',
        text: 'text-slate-600',
        bg: 'bg-slate-100 border-slate-200',
      };
    default:
      return {
        label: status === 'INITIATED' ? 'Draft' : status,
        dot: 'bg-slate-400',
        text: 'text-slate-700',
        bg: 'bg-slate-100 border-slate-200',
      };
  }
}

const CLAIM_LIFECYCLE_STEPS = ['INITIATED', 'SUBMITTED', 'APPROVED', 'PAID'] as const;

export const ClaimManagementView: React.FC = () => {
  const { currentUser } = useAuth();

  type TabKey = 'all' | 'my-claims' | 'pending' | 'approved' | 'paid' | 'events-types';
  const baseClaimPerms = useMemo(
    () => getClaimActionPermissions(currentUser, null),
    [currentUser]
  );
  const [activeTab, setActiveTab] = useState<TabKey>(() => baseClaimPerms.defaultTab);

  useEffect(() => {
    setActiveTab(baseClaimPerms.defaultTab);
  }, [baseClaimPerms.defaultTab]);

  // Core Data State
  const [claims, setClaims] = useState<ClaimRequest[]>([]);
  const [events, setEvents] = useState<ClaimEvent[]>([]);
  const [expenseTypes, setExpenseTypes] = useState<ExpenseType[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEventFilter, setSelectedEventFilter] = useState<string>('all');

  // Modals & Drawers
  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState(false);
  const [isAddEventModalOpen, setIsAddEventModalOpen] = useState(false);
  const [isAddTypeModalOpen, setIsAddTypeModalOpen] = useState(false);
  const [selectedClaim, setSelectedClaim] = useState<ClaimRequest | null>(null);
  const [isDetailDrawerOpen, setIsDetailDrawerOpen] = useState(false);
  const [rejectionReasonInput, setRejectionReasonInput] = useState('');
  const [isRejecting, setIsRejecting] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Form State for New Claim
  const [claimForm, setClaimForm] = useState({
    employee_id: '',
    claim_event_id: '',
    currency: 'NGN',
    description: '',
    remarks: '',
    expenses: [
      {
        expense_type_id: '',
        expense_date: new Date().toISOString().split('T')[0],
        amount: 25000,
        note: '',
        receipt_url: '',
      },
    ],
  });

  // Form State for Claim Event & Expense Type
  const [eventForm, setEventForm] = useState({ name: '', code: '', description: '' });
  const [typeForm, setTypeForm] = useState({ name: '', code: '', description: '' });
  const [submittingClaim, setSubmittingClaim] = useState(false);

  const activeEvents = useMemo(
    () =>
      events.filter(
        (ev) => ev.is_active !== false && (ev.status || 'Active').toLowerCase() !== 'inactive'
      ),
    [events]
  );

  const activeExpenseTypes = useMemo(
    () =>
      expenseTypes.filter(
        (t) => t.is_active !== false && (t.status || 'Active').toLowerCase() !== 'inactive'
      ),
    [expenseTypes]
  );

  const selectedEventObj = useMemo(
    () => activeEvents.find((ev) => String(ev.id) === String(claimForm.claim_event_id)) || null,
    [activeEvents, claimForm.claim_event_id]
  );

  const showToast = (msg: string) => {
    setErrorBanner(null);
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 4000);
  };

  const showError = (msg: string) => {
    setErrorBanner(msg);
  };

  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cList, eList, tList, empList] = await Promise.allSettled([
        claimRepository.getClaims(),
        claimRepository.getClaimEvents(false),
        claimRepository.getExpenseTypes(false),
        employeeRepository.getAll(),
      ]);

      if (cList.status === 'fulfilled') {
        setErrorBanner(null);
        const rawClaims = cList.value;
        const activeUser = currentUserRef.current;
        setClaims(
          baseClaimPerms.canViewAllClaimsTab
            ? rawClaims
            : rawClaims.filter((c) => isClaimOwnedByUser(activeUser, c))
        );
      } else {
        setClaims([]);
        const reason =
          cList.reason instanceof Error
            ? cList.reason.message
            : 'Unable to load claims from the server.';
        showError(reason);
      }
      if (eList.status === 'fulfilled') {
        setEvents(Array.isArray(eList.value) ? eList.value : []);
      } else if (cList.status === 'fulfilled') {
        showError('Unable to load claim events. Please retry or check server connection.');
      }
      if (tList.status === 'fulfilled') {
        setExpenseTypes(Array.isArray(tList.value) ? tList.value : []);
      } else if (cList.status === 'fulfilled') {
        showError('Unable to load expense types. Please retry or check server connection.');
      }
      if (empList.status === 'fulfilled') setEmployees(Array.isArray(empList.value) ? empList.value : []);
    } catch (err) {
      console.error('Failed to load claim data:', err);
      showError(err instanceof Error ? err.message : 'Failed to load claim data.');
    } finally {
      setLoading(false);
    }
  }, [
    currentUser?.id,
    currentUser?.employeeId,
    currentUser?.staffId,
    currentUser?.role,
    baseClaimPerms.canViewAllClaimsTab,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeTable('claim_requests', () => {
    void loadData();
  });

  // Summary KPI Metrics — strictly numeric addition (fixes decimal string concatenation)
  const metrics = useMemo(() => {
    const totalVolume = claims.reduce((acc, c) => acc + getClaimTotal(c), 0);
    const pendingClaims = claims.filter((c) => c.status === 'SUBMITTED');
    const pendingTotal = pendingClaims.reduce((acc, c) => acc + getClaimTotal(c), 0);
    const approvedClaims = claims.filter((c) => c.status === 'APPROVED');
    const approvedTotal = approvedClaims.reduce((acc, c) => acc + getClaimTotal(c), 0);
    const paidClaims = claims.filter((c) => c.status === 'PAID');
    const paidTotal = paidClaims.reduce((acc, c) => acc + getClaimTotal(c), 0);

    const safeTotal = totalVolume > 0 ? totalVolume : 1;
    const paidPct = totalVolume > 0 ? Math.min(100, (paidTotal / safeTotal) * 100) : 0;
    const approvedPct = totalVolume > 0 ? Math.min(100 - paidPct, (approvedTotal / safeTotal) * 100) : 0;
    const pendingPct =
      totalVolume > 0 ? Math.min(100 - paidPct - approvedPct, (pendingTotal / safeTotal) * 100) : 0;

    return {
      totalCount: claims.length,
      totalVolume,
      pendingCount: pendingClaims.length,
      pendingTotal,
      approvedCount: approvedClaims.length,
      approvedTotal,
      paidCount: paidClaims.length,
      paidTotal,
      paidPct,
      approvedPct,
      pendingPct,
      settlementRate: totalVolume > 0 ? Math.round((paidTotal / totalVolume) * 100) : 0,
    };
  }, [claims]);

  // Filtered Claims List
  const filteredClaims = useMemo(() => {
    return claims.filter((claim) => {
      if (activeTab === 'pending' && claim.status !== 'SUBMITTED') return false;
      if (activeTab === 'approved' && claim.status !== 'APPROVED') return false;
      if (activeTab === 'paid' && claim.status !== 'PAID') return false;
      if (activeTab === 'my-claims' && !isClaimOwnedByUser(currentUser, claim)) return false;

      const eventId = claim.claim_event_id ?? claim.claimEventId;
      if (selectedEventFilter !== 'all' && String(eventId) !== selectedEventFilter) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const claimNum = (claim.claim_number || claim.claimNumber || '').toLowerCase();
        const numMatch = claimNum.includes(q);
        const descMatch = (claim.description || '').toLowerCase().includes(q);
        const staffMatch =
          (claim.employee?.name || '').toLowerCase().includes(q) ||
          (claim.employee?.full_name || '').toLowerCase().includes(q) ||
          (claim.employee?.fullName || '').toLowerCase().includes(q) ||
          (claim.employee?.staff_id || '').toLowerCase().includes(q) ||
          (claim.employee?.staffId || '').toLowerCase().includes(q);
        return numMatch || descMatch || staffMatch;
      }

      return true;
    });
  }, [claims, activeTab, selectedEventFilter, searchQuery, currentUser]);

  const openSubmitModal = () => {
    setErrorBanner(null);
    const selfEmp = employees.find(
      (e) =>
        String(e.id) === String(currentUser?.employeeId || currentUser?.id) ||
        (currentUser?.staffId && e.staffId === currentUser.staffId)
    );
    setClaimForm({
      employee_id: selfEmp
        ? String(selfEmp.id)
        : String(currentUser?.employeeId || currentUser?.id || ''),
      claim_event_id: activeEvents[0]?.id ? String(activeEvents[0].id) : '',
      currency: 'NGN',
      description: '',
      remarks: '',
      expenses: [
        {
          expense_type_id: activeExpenseTypes[0]?.id ? String(activeExpenseTypes[0].id) : '',
          expense_date: new Date().toISOString().split('T')[0],
          amount: 25000,
          note: '',
          receipt_url: '',
        },
      ],
    });
    setIsSubmitModalOpen(true);
  };

  const handleAddExpenseRow = () => {
    setClaimForm((prev) => ({
      ...prev,
      expenses: [
        ...prev.expenses,
        {
          expense_type_id: activeExpenseTypes[0]?.id ? String(activeExpenseTypes[0].id) : '',
          expense_date: new Date().toISOString().split('T')[0],
          amount: 10000,
          note: '',
          receipt_url: '',
        },
      ],
    }));
  };

  const handleRemoveExpenseRow = (idx: number) => {
    if (claimForm.expenses.length <= 1) return;
    setClaimForm((prev) => ({
      ...prev,
      expenses: prev.expenses.filter((_, i) => i !== idx),
    }));
  };

  const handleSaveClaim = async (status: 'INITIATED' | 'SUBMITTED') => {
    setErrorBanner(null);
    if (!claimForm.claim_event_id) {
      showError(
        activeEvents.length === 0
          ? 'No active claim events exist yet. Create a Claim Event first before submitting.'
          : 'Please select a claim event/purpose before submitting.'
      );
      return;
    }
    if (claimForm.expenses.length === 0) {
      showError('Please include at least one expense line item.');
      return;
    }
    const missingTypeIdx = claimForm.expenses.findIndex((e) => !e.expense_type_id);
    if (missingTypeIdx !== -1) {
      showError(`Please select an expense type for line item #${missingTypeIdx + 1}.`);
      return;
    }
    const invalidAmountIdx = claimForm.expenses.findIndex((e) => toMoneyNumber(e.amount) <= 0);
    if (invalidAmountIdx !== -1) {
      showError(`Amount for line item #${invalidAmountIdx + 1} must be greater than ₦0.00.`);
      return;
    }

    setSubmittingClaim(true);
    try {
      const selfEmp = employees.find(
        (e) =>
          String(e.id) === String(currentUser?.employeeId || currentUser?.id) ||
          (currentUser?.staffId && e.staffId === currentUser.staffId)
      );
      const resolvedEmpId = baseClaimPerms.canManageConfig
        ? claimForm.employee_id || selfEmp?.id || currentUser?.employeeId || currentUser?.id || 1
        : selfEmp?.id || currentUser?.employeeId || currentUser?.id || 1;

      const created = await claimRepository.createClaim({
        employee_id: resolvedEmpId,
        claim_event_id: claimForm.claim_event_id,
        currency: claimForm.currency,
        description: claimForm.description,
        remarks: claimForm.remarks,
        status,
        expenses: claimForm.expenses.map((e) => ({
          expense_type_id: e.expense_type_id,
          expense_date: e.expense_date,
          amount: toMoneyNumber(e.amount),
          note: e.note,
          receipt_url: e.receipt_url,
        })),
      });

      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'EMPLOYEE',
        module: 'Claims',
        action: status === 'SUBMITTED' ? 'SUBMIT_CLAIM' : 'INITIATE_CLAIM',
        recordAffectedId: String(created.id),
        recordAffectedTitle: `${created.claim_number} - ${created.description || 'Expense Claim'}`,
        severity: 'Info',
      });

      setIsSubmitModalOpen(false);
      showToast(
        `Claim ${created.claim_number} successfully ${status === 'SUBMITTED' ? 'submitted' : 'drafted'}.`
      );
      loadData();
    } catch (err: any) {
      showError(`Error submitting claim: ${err.message}`);
    } finally {
      setSubmittingClaim(false);
    }
  };

  const handleWorkflowAction = async (
    action: 'SUBMIT' | 'APPROVE' | 'REJECT' | 'CANCEL' | 'PAY'
  ) => {
    if (!selectedClaim) return;
    setErrorBanner(null);
    if (action === 'REJECT' && !rejectionReasonInput.trim()) {
      showError('Please provide a reason for rejecting this claim.');
      return;
    }

    try {
      const updated = await claimRepository.performAction(
        selectedClaim.id,
        action,
        rejectionReasonInput.trim() || undefined
      );

      await auditRepository.logAction({
        userId: currentUser?.id || 'sys-admin',
        userName: currentUser?.name || 'Administrator',
        userRole: (currentUser?.role as any) || 'ADMIN',
        module: 'Claims',
        action: `CLAIM_ACTION_${action}`,
        recordAffectedId: String(updated.id),
        recordAffectedTitle: `Claim ${updated.claim_number} -> ${updated.status}`,
        severity: 'Info',
      });

      setSelectedClaim(updated);
      setIsRejecting(false);
      setRejectionReasonInput('');
      showToast(`Claim ${updated.claim_number} marked as ${updated.status}.`);
      loadData();
    } catch (err: any) {
      showError(`Failed to perform ${action}: ${err.message}`);
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventForm.name.trim()) return;
    setErrorBanner(null);
    try {
      const created = await claimRepository.createClaimEvent({
        name: eventForm.name.trim(),
        code: eventForm.code.trim() || undefined,
        description: eventForm.description.trim() || undefined,
        status: 'Active',
      });
      setEvents((prev) => {
        const exists = prev.some((item) => String(item.id) === String(created.id));
        return exists ? prev : [...prev, created];
      });
      if (isSubmitModalOpen) {
        setClaimForm((prev) => ({ ...prev, claim_event_id: String(created.id) }));
      }
      setIsAddEventModalOpen(false);
      setEventForm({ name: '', code: '', description: '' });
      showToast(`Claim event "${created.name}" created.`);
    } catch (err: any) {
      showError(`Failed to create event: ${err.message}`);
    }
  };

  const handleCreateType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!typeForm.name.trim()) return;
    setErrorBanner(null);
    try {
      const created = await claimRepository.createExpenseType({
        name: typeForm.name.trim(),
        code: typeForm.code.trim() || undefined,
        description: typeForm.description.trim() || undefined,
        status: 'Active',
      });
      setExpenseTypes((prev) => {
        const exists = prev.some((item) => String(item.id) === String(created.id));
        return exists ? prev : [...prev, created];
      });
      if (isSubmitModalOpen) {
        setClaimForm((prev) => ({
          ...prev,
          expenses: prev.expenses.map((row) =>
            !row.expense_type_id ? { ...row, expense_type_id: String(created.id) } : row
          ),
        }));
      }
      setIsAddTypeModalOpen(false);
      setTypeForm({ name: '', code: '', description: '' });
      showToast(`Expense type "${created.name}" created.`);
    } catch (err: any) {
      showError(`Failed to create expense type: ${err.message}`);
    }
  };

  const openClaimDetail = (claim: ClaimRequest) => {
    setSelectedClaim(claim);
    setIsRejecting(false);
    setRejectionReasonInput('');
    setIsDetailDrawerOpen(true);
  };

  return (
    <div className="space-y-6 animate-fade-in text-slate-900">
      {/* Toast Notification */}
      {successToast && (
        <div
          role="status"
          className="fixed top-5 right-4 sm:right-6 z-[60] flex items-center gap-2.5 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-lg border border-slate-700 max-w-[calc(100vw-2rem)]"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-xs font-medium">{successToast}</span>
          <button
            type="button"
            onClick={() => setSuccessToast(null)}
            aria-label="Dismiss notification"
            className="text-slate-400 hover:text-white ml-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Error / Validation Alert Banner */}
      {errorBanner && (
        <div
          role="alert"
          data-testid="claim-error-banner"
          className="fixed top-5 right-4 sm:right-6 z-[70] flex items-center gap-2.5 bg-rose-950 text-white px-4 py-3 rounded-xl shadow-lg border border-rose-800 max-w-[calc(100vw-2rem)] sm:max-w-md"
        >
          <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
          <span className="text-xs font-medium leading-snug">{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss error"
            className="text-rose-300 hover:text-white ml-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Bar — single locked accent, no yellow icon box or duplicated buttons */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Claims &amp; Expense Reimbursements
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            Employee expense claims, pastoral travel disbursements, medical reimbursements, and settlement approvals.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-start sm:self-auto">
          {baseClaimPerms.canManageConfig && activeTab !== 'events-types' && (
            <button
              type="button"
              onClick={() => setActiveTab('events-types')}
              className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium transition-colors cursor-pointer"
            >
              Manage Categories
            </button>
          )}
          {baseClaimPerms.canCreateClaim && (
            <button
              type="button"
              onClick={openSubmitModal}
              className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Submit Claim</span>
            </button>
          )}
        </div>
      </div>

      {/* Unified Reimbursement Ledger Summary & Settlement Pipeline Bar */}
      <section
        aria-label="Claims financial summary"
        className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80">
          <div className="p-4 sm:p-5 min-w-0">
            <span className="text-[11px] font-medium text-slate-500 block">Total Claims YTD</span>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold text-slate-900 tabular-nums tracking-tight truncate">
              {formatMoney(metrics.totalVolume)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              <span className="font-semibold text-slate-700">{metrics.totalCount}</span>{' '}
              {metrics.totalCount === 1 ? 'claim' : 'claims'} recorded
            </p>
          </div>

          <div className="p-4 sm:p-5 min-w-0 sm:border-t-0">
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              <span className="text-[11px] font-medium text-slate-500">Pending Review</span>
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold text-slate-900 tabular-nums tracking-tight truncate">
              {formatMoney(metrics.pendingTotal)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              <span className="font-semibold text-slate-700">{metrics.pendingCount}</span> awaiting sign-off
            </p>
          </div>

          <div className="p-4 sm:p-5 min-w-0 sm:border-t xl:border-t-0 border-slate-200/80">
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[#174EA6]" />
              <span className="text-[11px] font-medium text-slate-500">Approved for Pay</span>
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold text-slate-900 tabular-nums tracking-tight truncate">
              {formatMoney(metrics.approvedTotal)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              <span className="font-semibold text-slate-700">{metrics.approvedCount}</span> ready to disburse
            </p>
          </div>

          <div className="p-4 sm:p-5 min-w-0 sm:border-t xl:border-t-0 border-slate-200/80">
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <span className="text-[11px] font-medium text-slate-500">Settled / Paid</span>
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold text-slate-900 tabular-nums tracking-tight truncate">
              {formatMoney(metrics.paidTotal)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              <span className="font-semibold text-slate-700">{metrics.paidCount}</span> disbursed to staff
            </p>
          </div>
        </div>

        {/* Proportional Settlement Pipeline Track */}
        <div className="px-4 py-3 sm:px-5 bg-slate-50/70 border-t border-slate-200/70 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4">
          <div className="flex items-center justify-between sm:justify-start gap-2 text-[11px] shrink-0">
            <span className="font-medium text-slate-600">Settlement progress</span>
            <span className="font-semibold text-slate-900 tabular-nums">{metrics.settlementRate}%</span>
          </div>
          <div className="flex-1 h-2 rounded-full bg-slate-200/80 overflow-hidden flex">
            {metrics.paidPct > 0 && (
              <div
                style={{ width: `${metrics.paidPct}%` }}
                className="h-full bg-emerald-500 transition-all duration-200"
                title={`Settled / Paid: ${formatMoney(metrics.paidTotal)}`}
              />
            )}
            {metrics.approvedPct > 0 && (
              <div
                style={{ width: `${metrics.approvedPct}%` }}
                className="h-full bg-[#174EA6] transition-all duration-200"
                title={`Approved for Pay: ${formatMoney(metrics.approvedTotal)}`}
              />
            )}
            {metrics.pendingPct > 0 && (
              <div
                style={{ width: `${metrics.pendingPct}%` }}
                className="h-full bg-amber-400 transition-all duration-200"
                title={`Pending Review: ${formatMoney(metrics.pendingTotal)}`}
              />
            )}
          </div>
          <div className="hidden md:flex items-center gap-3 text-[11px] text-slate-500 shrink-0">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Paid
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#174EA6]" />
              Approved
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              Pending
            </span>
          </div>
        </div>
      </section>

      {/* Architectural Underline Navigation Tabs */}
      <div className="border-b border-slate-200 overflow-x-auto no-scrollbar -mx-1 px-1">
        <nav className="flex items-center gap-1" aria-label="Claims views">
          {[
            { key: 'all', label: 'All Claim Requests', count: claims.length, visible: baseClaimPerms.canViewAllTab },
            { key: 'my-claims', label: 'My Claims', visible: true },
            { key: 'pending', label: 'Pending Review', count: metrics.pendingCount, visible: true },
            { key: 'approved', label: 'Approved & Unsettled', count: metrics.approvedCount, visible: true },
            { key: 'paid', label: 'Settled / Paid', count: metrics.paidCount, visible: true },
            { key: 'events-types', label: 'Events & Expense Categories', visible: baseClaimPerms.canManageConfig },
          ]
            .filter((tab) => tab.visible)
            .map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key as TabKey)}
                  className={`relative px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer ${
                    isActive
                      ? 'text-[#174EA6]'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span
                      className={`text-[11px] tabular-nums px-1.5 py-0.25 rounded-full ${
                        isActive
                          ? 'bg-[#EFF6FF] text-[#174EA6] font-semibold'
                          : 'bg-slate-100 text-slate-600 font-medium'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                  {isActive && (
                    <span className="absolute inset-x-0 -bottom-px h-0.5 bg-[#174EA6] rounded-full" />
                  )}
                </button>
              );
            })}
        </nav>
      </div>

      {/* TAB CONTENT: CLAIMS LEDGER (Desktop Table + Responsive Mobile Cards) */}
      {activeTab !== 'events-types' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search claim code, description, or staff..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-9 pl-9 pr-3 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 transition"
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                aria-label="Filter by claim event"
                value={selectedEventFilter}
                onChange={(e) => setSelectedEventFilter(e.target.value)}
                className="w-full sm:w-auto h-9 bg-white border border-slate-200 text-xs text-slate-700 rounded-lg px-3 font-medium focus:outline-none focus:border-[#174EA6]"
              >
                <option value="all">All Events / Purposes</option>
                {events.map((ev) => (
                  <option key={ev.id} value={String(ev.id)}>
                    {ev.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
            {loading && claims.length === 0 ? (
              <div className="p-8 space-y-3">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : filteredClaims.length === 0 ? (
              <div className="px-4 py-12 text-center max-w-sm mx-auto">
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                  <ReceiptText className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-semibold text-slate-900">No claims match this view</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Adjust your filters or submit a new expense reimbursement request.
                </p>
                {baseClaimPerms.canCreateClaim && (
                  <button
                    type="button"
                    onClick={openSubmitModal}
                    className="mt-4 h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#174EA6]" />
                    <span>Submit Claim</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Desktop Ledger Header */}
                <div className="hidden md:grid md:grid-cols-12 items-center px-5 py-3 bg-slate-50/70 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                  <div className="col-span-3 pr-3">Claim &amp; Claimant</div>
                  <div className="col-span-3 pr-3">Claim Event / Purpose</div>
                  <div className="col-span-2 pr-3">Notes</div>
                  <div className="col-span-2 text-right pr-4">Claim Amount</div>
                  <div className="col-span-2 flex items-center justify-between">
                    <span>Status</span>
                    <span>Action</span>
                  </div>
                </div>

                {/* Single-DOM Responsive Rows (stacked card on mobile, 12-col ledger row on md+) */}
                <div className="divide-y divide-slate-100">
                  {filteredClaims.map((claim) => {
                    const meta = statusMeta(claim.status);
                    const staffName =
                      claim.employee?.name ||
                      claim.employee?.full_name ||
                      claim.employee?.fullName ||
                      'Staff Member';
                    const deptName =
                      claim.employee?.department_name ||
                      claim.employee?.departmentName ||
                      'CGCC';
                    const itemCount = claim.expenses?.length || 0;

                    return (
                      <div
                        key={claim.id}
                        onClick={() => openClaimDetail(claim)}
                        className="px-4 py-3.5 sm:px-5 hover:bg-slate-50/80 transition-colors cursor-pointer group"
                      >
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 md:gap-0 items-start md:items-center text-xs">
                          {/* Claim Code + Claimant */}
                          <div className="md:col-span-3 md:pr-3 flex items-start justify-between gap-2 md:block min-w-0">
                            <div className="min-w-0">
                              <div className="font-mono font-semibold text-slate-900 text-[12px]">
                                {claim.claim_number || claim.claimNumber}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                                {staffName} · {deptName}
                              </div>
                            </div>
                            {/* Mobile-only status placement in top-right */}
                            <span
                              className={`md:hidden inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border shrink-0 ${meta.bg} ${meta.text}`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                              <span>{meta.label}</span>
                            </span>
                          </div>

                          {/* Event / Purpose */}
                          <div className="md:col-span-3 md:pr-3 font-medium text-slate-800 truncate">
                            {claim.claim_event?.name || claim.claimEvent?.name || 'General Expense'}
                          </div>

                          {/* Notes */}
                          <div className="md:col-span-2 md:pr-3 text-slate-500 truncate">
                            {claim.description || claim.remarks || '—'}
                          </div>

                          {/* Amount + Items */}
                          <div className="md:col-span-2 md:pr-4 flex items-center justify-between md:block md:text-right pt-2 md:pt-0 border-t border-slate-100 md:border-t-0">
                            <div>
                              <span className="font-semibold text-slate-900 text-sm md:text-xs tabular-nums whitespace-nowrap">
                                {formatMoney(getClaimTotal(claim))}
                              </span>
                              <span className="block text-[11px] text-slate-400 tabular-nums">
                                {itemCount} {itemCount === 1 ? 'item' : 'items'}
                              </span>
                            </div>
                            <span className="md:hidden inline-flex items-center gap-1 text-xs font-medium text-[#174EA6]">
                              <span>Inspect</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </span>
                          </div>

                          {/* Desktop Status + Inspect Action */}
                          <div className="hidden md:flex md:col-span-2 items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text}`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                              <span>{meta.label}</span>
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openClaimDetail(claim);
                              }}
                              className="inline-flex items-center gap-0.5 text-xs font-medium text-slate-500 group-hover:text-[#174EA6] transition-colors cursor-pointer"
                            >
                              <span>Inspect</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT: EVENTS & EXPENSE CATEGORIES CATALOG */}
      {activeTab === 'events-types' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          {/* Claim Events & Purposes */}
          <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden flex flex-col">
            <div className="px-4 py-4 sm:px-5 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <FolderKanban className="w-4 h-4 text-[#174EA6] shrink-0" />
                  <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
                    Claim Events &amp; Purposes
                  </h2>
                  <span className="text-xs text-slate-400 tabular-nums">({events.length})</span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Business activities that qualify for expense reimbursement.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddEventModalOpen(true)}
                className="h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors self-start sm:self-auto shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Event</span>
              </button>
            </div>

            {events.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No claim events configured yet. Add an event to categorize reimbursements.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {events.map((ev) => {
                  const isActive = (ev.status || 'Active').toLowerCase() === 'active';
                  return (
                    <div
                      key={ev.id}
                      className="px-4 py-3.5 sm:px-5 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-slate-900 leading-snug">
                          {ev.name}
                        </div>
                        {ev.description && (
                          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                            {ev.description}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-1 sm:pt-0">
                        <span className="font-mono text-[11px] font-medium text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md whitespace-nowrap">
                          {ev.code || '—'}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActive ? 'bg-emerald-500' : 'bg-slate-300'
                            }`}
                          />
                          <span>{isActive ? 'Active' : ev.status}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Standard Expense Types */}
          <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden flex flex-col">
            <div className="px-4 py-4 sm:px-5 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Tag className="w-4 h-4 text-[#174EA6] shrink-0" />
                  <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
                    Standard Expense Types
                  </h2>
                  <span className="text-xs text-slate-400 tabular-nums">({expenseTypes.length})</span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Itemized line-item expense categories used on claim forms.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddTypeModalOpen(true)}
                className="h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors self-start sm:self-auto shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Type</span>
              </button>
            </div>

            {expenseTypes.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No expense categories configured yet. Add a type to standardize claim line items.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {expenseTypes.map((t) => {
                  const isActive = (t.status || 'Active').toLowerCase() === 'active';
                  return (
                    <div
                      key={t.id}
                      className="px-4 py-3.5 sm:px-5 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-slate-900 leading-snug">
                          {t.name}
                        </div>
                        {t.description && (
                          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                            {t.description}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-1 sm:pt-0">
                        <span className="font-mono text-[11px] font-medium text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md whitespace-nowrap">
                          {t.code || '—'}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActive ? 'bg-emerald-500' : 'bg-slate-300'
                            }`}
                          />
                          <span>{isActive ? 'Active' : t.status}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =========================================================================
          MODAL 1: SUBMIT NEW CLAIM
         ========================================================================= */}
      {isSubmitModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 pb-3.5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Submit Expense Claim Request</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Record out-of-pocket expenses and attach itemized receipt notes for approval.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsSubmitModalOpen(false)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              {errorBanner && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span className="font-medium leading-snug">{errorBanner}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="claimant-select" className="block font-medium text-slate-700 mb-1.5">
                    Employee / Claimant
                  </label>
                  {baseClaimPerms.canManageConfig ? (
                    <div className="relative">
                      <select
                        id="claimant-select"
                        value={claimForm.employee_id}
                        onChange={(e) => setClaimForm({ ...claimForm, employee_id: e.target.value })}
                        className="w-full h-10 pl-3 pr-9 appearance-none bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 outline-none transition cursor-pointer"
                      >
                        <option value="">-- Choose Claimant (Defaults to You) --</option>
                        {employees.map((emp) => {
                          const displayName =
                            emp.fullName ||
                            `${emp.firstName || ''} ${emp.lastName || ''}`.trim() ||
                            emp.email ||
                            `Employee #${emp.id}`;
                          return (
                            <option key={emp.id} value={String(emp.id)}>
                              {displayName}
                              {emp.staffId ? ` (${emp.staffId})` : ''}
                            </option>
                          );
                        })}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                    </div>
                  ) : (
                    <div className="w-full h-10 px-3 flex items-center bg-slate-50 border border-slate-200 rounded-lg font-medium text-slate-800">
                      {currentUser.name} ({currentUser.staffId || 'Self'})
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="claim-event-select" className="block font-medium text-slate-700">
                      Claim Event / Purpose *
                    </label>
                    {baseClaimPerms.canManageConfig && (
                      <button
                        type="button"
                        onClick={() => setIsAddEventModalOpen(true)}
                        className="text-[11px] font-semibold text-[#174EA6] hover:underline cursor-pointer"
                      >
                        + New Event
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <select
                      id="claim-event-select"
                      required
                      value={claimForm.claim_event_id}
                      onChange={(e) => setClaimForm({ ...claimForm, claim_event_id: e.target.value })}
                      className="w-full h-10 pl-3 pr-9 appearance-none bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 outline-none transition cursor-pointer"
                    >
                      <option value="">
                        {activeEvents.length === 0 ? '-- No active events configured --' : '-- Choose Event --'}
                      </option>
                      {activeEvents.map((ev) => (
                        <option key={ev.id} value={String(ev.id)}>
                          {ev.name}
                          {ev.code ? ` (${ev.code})` : ''}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                  {selectedEventObj?.description ? (
                    <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                      {selectedEventObj.description}
                    </p>
                  ) : activeEvents.length === 0 ? (
                    <p className="text-[11px] text-amber-700 mt-1">
                      {baseClaimPerms.canManageConfig
                        ? 'No active claim events found. Click "+ New Event" above to add one.'
                        : 'No active claim events configured. Ask HR/Admin to add claim events.'}
                    </p>
                  ) : null}
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1.5">
                  Claim Description / Business Justification
                </label>
                <textarea
                  rows={2}
                  placeholder="e.g. Outreach trip fueling, emergency clinic consultation, or switch hardware purchase"
                  value={claimForm.description}
                  onChange={(e) => setClaimForm({ ...claimForm, description: e.target.value })}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-[#174EA6] outline-none"
                />
              </div>

              {/* Itemized Expenses */}
              <div className="space-y-2.5 pt-3 border-t border-slate-200/80">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">
                    Itemized Expenses ({claimForm.expenses.length})
                  </span>
                  <div className="flex items-center gap-3">
                    {baseClaimPerms.canManageConfig && (
                      <button
                        type="button"
                        onClick={() => setIsAddTypeModalOpen(true)}
                        className="text-[11px] font-medium text-slate-600 hover:text-[#174EA6] hover:underline cursor-pointer"
                      >
                        + New Type
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleAddExpenseRow}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#174EA6] hover:underline cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Expense Line</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {claimForm.expenses.map((row, idx) => (
                    <div
                      key={idx}
                      className="p-3 bg-slate-50 rounded-lg border border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                    >
                      <div className="sm:col-span-5 relative">
                        <select
                          aria-label={`Expense type for line ${idx + 1}`}
                          value={row.expense_type_id}
                          onChange={(e) => {
                            const val = e.target.value;
                            setClaimForm((prev) => ({
                              ...prev,
                              expenses: prev.expenses.map((item, i) =>
                                i === idx ? { ...item, expense_type_id: val } : item
                              ),
                            }));
                          }}
                          className="w-full h-9 pl-2.5 pr-8 appearance-none bg-white border border-slate-200 rounded-lg text-xs text-slate-900 focus:border-[#174EA6] outline-none cursor-pointer"
                        >
                          <option value="">
                            {activeExpenseTypes.length === 0 ? 'No expense types' : 'Select Expense Type'}
                          </option>
                          {activeExpenseTypes.map((t) => (
                            <option key={t.id} value={String(t.id)}>
                              {t.name}
                              {t.code ? ` (${t.code})` : ''}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>

                      <div className="sm:col-span-3">
                        <input
                          type="date"
                          value={row.expense_date}
                          onChange={(e) => {
                            const val = e.target.value;
                            setClaimForm((prev) => ({
                              ...prev,
                              expenses: prev.expenses.map((item, i) =>
                                i === idx ? { ...item, expense_date: val } : item
                              ),
                            }));
                          }}
                          className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-mono"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <input
                          type="number"
                          placeholder="Amount ₦"
                          value={row.amount}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setClaimForm((prev) => ({
                              ...prev,
                              expenses: prev.expenses.map((item, i) =>
                                i === idx ? { ...item, amount: val } : item
                              ),
                            }));
                          }}
                          className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold tabular-nums text-slate-900"
                        />
                      </div>

                      <div className="sm:col-span-1 flex items-center justify-end">
                        <button
                          type="button"
                          onClick={() => handleRemoveExpenseRow(idx)}
                          disabled={claimForm.expenses.length <= 1}
                          aria-label="Remove expense line"
                          className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="sm:col-span-12">
                        <input
                          type="text"
                          placeholder="Note or receipt reference / vendor description"
                          value={row.note}
                          onChange={(e) => {
                            const val = e.target.value;
                            setClaimForm((prev) => ({
                              ...prev,
                              expenses: prev.expenses.map((item, i) =>
                                i === idx ? { ...item, note: val } : item
                              ),
                            }));
                          }}
                          className="w-full h-8 px-2.5 bg-white border border-slate-200 rounded-lg text-xs"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Calculated Total Claim */}
                <div className="mt-3 px-4 py-3 bg-[#EFF6FF]/60 border border-[#174EA6]/20 rounded-lg flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">Calculated Total Claim</span>
                  <span className="text-base font-bold text-[#174EA6] tabular-nums">
                    {formatMoney(
                      claimForm.expenses.reduce((acc, item) => acc + toMoneyNumber(item.amount), 0)
                    )}
                  </span>
                </div>
              </div>
            </div>

            {/* Modal Controls */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 pt-4 border-t border-slate-200/80">
              <button
                type="button"
                onClick={() => setIsSubmitModalOpen(false)}
                className="h-9 px-4 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-medium rounded-lg text-xs cursor-pointer"
              >
                Cancel
              </button>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <button
                  type="button"
                  disabled={submittingClaim}
                  onClick={() => handleSaveClaim('INITIATED')}
                  className="h-9 px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-lg text-xs disabled:opacity-60 cursor-pointer"
                >
                  Save as Draft
                </button>
                <button
                  type="button"
                  disabled={submittingClaim}
                  onClick={() => handleSaveClaim('SUBMITTED')}
                  className="h-9 px-5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg text-xs transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {submittingClaim ? 'Submitting...' : 'Submit for Approval'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          DRAWER: CLAIM DETAIL & WORKFLOW REVIEW
         ========================================================================= */}
      {isDetailDrawerOpen && selectedClaim && (
        <div className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/45 backdrop-blur-xs animate-fade-in">
          <div className="bg-white w-full max-w-xl h-full shadow-2xl p-5 sm:p-6 overflow-y-auto space-y-5 animate-slide-left">
            <div className="flex items-start justify-between border-b border-slate-200/80 pb-4">
              <div>
                <span className="text-[11px] font-medium text-slate-500 block">Claim File</span>
                <h2 className="text-lg font-bold text-slate-900 font-mono">
                  {selectedClaim.claim_number || selectedClaim.claimNumber}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsDetailDrawerOpen(false)}
                aria-label="Close drawer"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Visual Lifecycle Stepper */}
            {selectedClaim.status !== 'REJECTED' && selectedClaim.status !== 'CANCELLED' && (
              <div className="grid grid-cols-4 gap-1.5">
                {CLAIM_LIFECYCLE_STEPS.map((step, idx) => {
                  const currentIdx = CLAIM_LIFECYCLE_STEPS.indexOf(
                    selectedClaim.status as (typeof CLAIM_LIFECYCLE_STEPS)[number]
                  );
                  const reached = currentIdx >= idx;
                  const labels = ['Draft', 'Submitted', 'Approved', 'Paid'];
                  return (
                    <div key={step} className="space-y-1">
                      <div
                        className={`h-1.5 rounded-full ${
                          reached ? 'bg-[#174EA6]' : 'bg-slate-200'
                        }`}
                      />
                      <span
                        className={`block text-[10px] font-medium ${
                          reached ? 'text-slate-900' : 'text-slate-400'
                        }`}
                      >
                        {labels[idx]}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Status & Claimant Summary */}
            <div className="bg-slate-50/80 rounded-xl p-4 border border-slate-200/80 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-[11px] font-medium text-slate-500 block">Claimant</span>
                  <span className="font-semibold text-sm text-slate-900 block">
                    {selectedClaim.employee?.name ||
                      selectedClaim.employee?.full_name ||
                      selectedClaim.employee?.fullName ||
                      'Staff Member'}
                  </span>
                  <span className="text-xs text-slate-500 block">
                    {selectedClaim.employee?.staff_id || selectedClaim.employee?.staffId} ·{' '}
                    {selectedClaim.employee?.department_name ||
                      selectedClaim.employee?.departmentName ||
                      'CGCC'}
                  </span>
                </div>
                {(() => {
                  const meta = statusMeta(selectedClaim.status);
                  return (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border shrink-0 ${meta.bg} ${meta.text}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                      <span>{meta.label}</span>
                    </span>
                  );
                })()}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-200/80 text-xs">
                <div>
                  <span className="text-[11px] text-slate-500 block">Event / Purpose</span>
                  <span className="font-semibold text-slate-900">
                    {selectedClaim.claim_event?.name || selectedClaim.claimEvent?.name || 'General'}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 block">Total Amount</span>
                  <span className="font-bold text-slate-900 text-sm tabular-nums">
                    {formatMoney(getClaimTotal(selectedClaim))}
                  </span>
                </div>
              </div>

              {selectedClaim.description && (
                <div className="pt-3 border-t border-slate-200/80 text-xs">
                  <span className="text-[11px] text-slate-500 block">Justification</span>
                  <p className="text-slate-700 mt-0.5 leading-relaxed">{selectedClaim.description}</p>
                </div>
              )}

              {selectedClaim.rejection_reason && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-900">
                  <span className="font-semibold block">Rejection Reason</span>
                  <p className="mt-0.5">{selectedClaim.rejection_reason}</p>
                </div>
              )}
            </div>

            {/* Line Items */}
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-700">
                Itemized Expenses ({selectedClaim.expenses?.length || 0})
              </h3>
              <div className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50/70 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                    <tr>
                      <th className="py-2.5 px-3.5">Expense Type</th>
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedClaim.expenses?.map((exp) => (
                      <tr key={exp.id}>
                        <td className="py-2.5 px-3.5">
                          <div className="font-medium text-slate-900">
                            {exp.expense_type?.name || exp.expenseType?.name || 'Expense'}
                          </div>
                          {exp.note && <div className="text-[11px] text-slate-500">{exp.note}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 font-mono text-[11px] whitespace-nowrap">
                          {exp.expense_date || exp.expenseDate}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatMoney(exp.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Rejection Input Box */}
            {isRejecting && (
              <div className="p-3.5 bg-rose-50/60 border border-rose-200 rounded-xl space-y-2.5 text-xs">
                <label className="block font-semibold text-rose-950">Reason for Rejection *</label>
                <textarea
                  rows={2}
                  placeholder="Explain why this claim cannot be approved (required)"
                  value={rejectionReasonInput}
                  onChange={(e) => setRejectionReasonInput(e.target.value)}
                  className="w-full p-2.5 bg-white border border-rose-200 rounded-lg text-xs text-slate-900"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsRejecting(false)}
                    className="h-8 px-3 bg-white border border-slate-200 text-slate-700 font-medium rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => handleWorkflowAction('REJECT')}
                    className="h-8 px-3 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-lg cursor-pointer"
                  >
                    Confirm Rejection
                  </button>
                </div>
              </div>
            )}

            {/* Workflow Action Controls */}
            {(() => {
              const selectedPerms = getClaimActionPermissions(currentUser, selectedClaim);
              const hasAnyAction =
                selectedPerms.canSubmitDraft ||
                selectedPerms.canApproveOrReject ||
                selectedPerms.canMarkPaid ||
                selectedPerms.canCancel;
              return (
                <div className="pt-4 border-t border-slate-200/80 space-y-2.5">
                  <span className="text-[11px] font-medium text-slate-500 block">Workflow Actions</span>
                  {hasAnyAction ? (
                    <div className="flex flex-wrap gap-2">
                      {selectedPerms.canSubmitDraft && (
                        <button
                          type="button"
                          onClick={() => handleWorkflowAction('SUBMIT')}
                          className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Submit Claim for Review</span>
                        </button>
                      )}

                      {selectedPerms.canApproveOrReject && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleWorkflowAction('APPROVE')}
                            className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Approve Claim</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsRejecting(true)}
                            className="h-9 px-4 bg-white hover:bg-rose-50 text-rose-700 font-semibold border border-rose-200 rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Reject Claim</span>
                          </button>
                        </>
                      )}

                      {selectedPerms.canMarkPaid && (
                        <button
                          type="button"
                          onClick={() => handleWorkflowAction('PAY')}
                          className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Banknote className="w-4 h-4" />
                          <span>Mark as Paid / Settled</span>
                        </button>
                      )}

                      {selectedPerms.canCancel && (
                        <button
                          type="button"
                          onClick={() => handleWorkflowAction('CANCEL')}
                          className="h-9 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium rounded-lg text-xs sm:ml-auto cursor-pointer"
                        >
                          Cancel Claim
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">
                      {selectedClaim.status === 'SUBMITTED'
                        ? 'Awaiting line manager or HR approval. Claimants cannot self-approve their own expense claims.'
                        : selectedClaim.status === 'APPROVED'
                        ? 'Approved and queued for Finance/HR settlement.'
                        : 'No further workflow actions available for this claim.'}
                    </p>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 2: ADD CLAIM EVENT
         ========================================================================= */}
      {isAddEventModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <h2 className="text-base font-semibold text-slate-900">Create Claim Event</h2>
              <button
                type="button"
                onClick={() => setIsAddEventModalOpen(false)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateEvent} className="space-y-3.5">
              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Event Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Media Production Field Shoot"
                  value={eventForm.name}
                  onChange={(e) => setEventForm({ ...eventForm, name: e.target.value })}
                  className="w-full h-10 px-3 bg-white border border-slate-200 rounded-lg focus:border-[#174EA6] outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Event Code (Optional)</label>
                <input
                  type="text"
                  placeholder="e.g. EVT-MEDIA-01"
                  value={eventForm.code}
                  onChange={(e) => setEventForm({ ...eventForm, code: e.target.value })}
                  className="w-full h-10 px-3 bg-white border border-slate-200 rounded-lg font-mono focus:border-[#174EA6] outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Description</label>
                <textarea
                  rows={2}
                  placeholder="Scope or policy guideline"
                  value={eventForm.description}
                  onChange={(e) => setEventForm({ ...eventForm, description: e.target.value })}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:border-[#174EA6] outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setIsAddEventModalOpen(false)}
                  className="h-9 px-4 bg-white border border-slate-200 text-slate-700 font-medium rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg cursor-pointer"
                >
                  Save Event
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 3: ADD EXPENSE TYPE
         ========================================================================= */}
      {isAddTypeModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <h2 className="text-base font-semibold text-slate-900">Create Expense Type</h2>
              <button
                type="button"
                onClick={() => setIsAddTypeModalOpen(false)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateType} className="space-y-3.5">
              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Expense Type Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Flight & Airfare"
                  value={typeForm.name}
                  onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })}
                  className="w-full h-10 px-3 bg-white border border-slate-200 rounded-lg focus:border-[#174EA6] outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Code (Optional)</label>
                <input
                  type="text"
                  placeholder="e.g. EXP-AIR"
                  value={typeForm.code}
                  onChange={(e) => setTypeForm({ ...typeForm, code: e.target.value })}
                  className="w-full h-10 px-3 bg-white border border-slate-200 rounded-lg font-mono focus:border-[#174EA6] outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Description</label>
                <textarea
                  rows={2}
                  placeholder="Itemized expense notes"
                  value={typeForm.description}
                  onChange={(e) => setTypeForm({ ...typeForm, description: e.target.value })}
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:border-[#174EA6] outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setIsAddTypeModalOpen(false)}
                  className="h-9 px-4 bg-white border border-slate-200 text-slate-700 font-medium rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg cursor-pointer"
                >
                  Save Expense Type
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
