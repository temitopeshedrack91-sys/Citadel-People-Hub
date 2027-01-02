import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  CalendarDays,
  Plus,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  FileText,
  ShieldCheck,
  Download,
  X,
  MessageSquare,
  Ban,
  GitBranch,
  Loader2,
} from 'lucide-react';
import {
  LeaveRequest,
  LeaveType,
  LeaveBalanceRecord,
  LeaveCategoryRecord,
  WorkflowStatus,
  Employee,
} from '../../types';
import { leaveRepository, employeeRepository, auditRepository } from '../../services';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { isHrOrAdminUser, isManagerUser } from '../../utils/rbac';
import { ListDetailLayout, ListItem } from '../common/ListDetailLayout';
import { StatusPill } from '../common/StatusPill';
import { ProgressRing } from '../common/ProgressRing';
import { getWorkbookLeavePolicy, validateLeaveApplication } from '../../domain/workbook';
import {
  getDefaultLeaveDateRange,
  filterEligibleManagers,
  serializeCsv,
} from '../../utils/hrisAuditHelpers';

interface LeaveManagementViewProps {
  isApplyModalOpen?: boolean;
  onCloseApplyModal?: () => void;
}

const DEFAULT_LEAVE_TYPES: LeaveType[] = [
  'Annual Leave',
  'Casual Leave',
  'Sick Leave',
  'Maternity Leave',
  'Paternity Leave',
  'Compassionate Leave',
  'Exam Leave',
];

const isStageManager = (stage?: string | null): boolean =>
  stage === 'MANAGER' ||
  stage === 'LINE_MANAGER' ||
  stage === 'DEPARTMENT_HEAD' ||
  stage === 'BUSINESS_HEAD';

const formatStageLabel = (stage?: string | null): string => {
  if (!stage) return 'Review';
  if (isStageManager(stage)) return 'Stage 1 — Direct Supervisor';
  if (stage === 'HR') return 'Stage 2 — HR Final Review';
  if (stage === 'COMPLETE') return 'Completed';
  return stage;
};

const formatDateTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return String(iso);
  }
};

const LEAVE_PAGE_SIZE = 25;

export const LeaveManagementView: React.FC<LeaveManagementViewProps> = ({
  isApplyModalOpen = false,
  onCloseApplyModal,
}) => {
  const { currentUser, currentRole, isManager, isAuthenticated } = useAuth();

  const isHrOrAdmin = isHrOrAdminUser(currentUser);
  const hasManagerCapability = isManager || isManagerUser(currentUser);
  const currentActorId = String(currentUser.employeeId || currentUser.id || '');

  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [balances, setBalances] = useState<LeaveBalanceRecord[]>([]);
  const [categories, setCategories] = useState<LeaveCategoryRecord[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [isLoadingOptions, setIsLoadingOptions] = useState(true);
  const [isLoadingRequests, setIsLoadingRequests] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [bucketCounts, setBucketCounts] = useState<Record<string, number> | null>(null);
  const [directoryLoadError, setDirectoryLoadError] = useState<string | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showApplyModal, setShowApplyModal] = useState(isApplyModalOpen);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [showLeaveTypeModal, setShowLeaveTypeModal] = useState(false);
  const [ltEditingId, setLtEditingId] = useState<string | number | null>(null);
  const [ltName, setLtName] = useState('');
  const [ltAnnualQuota, setLtAnnualQuota] = useState(15);
  const [ltIsPaid, setLtIsPaid] = useState(true);
  const [ltEncashable, setLtEncashable] = useState(true);
  const [ltCarryForward, setLtCarryForward] = useState(5);
  const [ltError, setLtError] = useState<string | null>(null);
  const [ltSaving, setLtSaving] = useState(false);

  // Form & amendment state
  const [editingCorrectionId, setEditingCorrectionId] = useState<string | null>(null);
  const defaultLeaveDates = useMemo(() => getDefaultLeaveDateRange(), []);
  const [leaveType, setLeaveType] = useState<LeaveType>('Annual Leave');
  const [startDate, setStartDate] = useState(() => defaultLeaveDates.startDate);
  const [endDate, setEndDate] = useState(() => defaultLeaveDates.endDate);
  const [daysRequested, setDaysRequested] = useState(() => defaultLeaveDates.daysRequested);
  const [reason, setReason] = useState('');
  const [handoverColleague, setHandoverColleague] = useState('');
  const [attachmentName, setAttachmentName] = useState('');
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [selectedManagerId, setSelectedManagerId] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [policyWarnings, setPolicyWarnings] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (startDate && endDate) {
      const [sy, sm, sd] = startDate.split('-').map(Number);
      const [ey, em, ed] = endDate.split('-').map(Number);
      if (sy && sm && sd && ey && em && ed) {
        const startUtc = Date.UTC(sy, sm - 1, sd);
        const endUtc = Date.UTC(ey, em - 1, ed);
        const diffDays = Math.max(1, Math.round((endUtc - startUtc) / 86400000) + 1);
        setDaysRequested(diffDays);
      }
    }
  }, [startDate, endDate]);

  useEffect(() => {
    setShowApplyModal(isApplyModalOpen);
    if (isApplyModalOpen) {
      setSubmitError(null);
    }
  }, [isApplyModalOpen]);

  const reloadTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestEpochRef = React.useRef(0);
  const isMountedRef = React.useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadMetadata = useCallback(async () => {
    setIsLoadingOptions(true);
    setDirectoryLoadError(null);
    try {
      const [balRes, catRes, empRes] = await Promise.allSettled([
        leaveRepository.getBalances(currentActorId || undefined),
        leaveRepository.getCategories(),
        employeeRepository.getDirectory
          ? employeeRepository.getDirectory()
          : employeeRepository.getAll(),
      ]);
      if (!isMountedRef.current) return;

      if (balRes.status === 'fulfilled') setBalances(balRes.value);
      if (catRes.status === 'fulfilled') setCategories(catRes.value);
      if (empRes.status === 'fulfilled') {
        setEmployees(empRes.value);
      } else {
        setDirectoryLoadError('Unable to load manager directory options. Retry to refresh.');
      }
    } finally {
      if (isMountedRef.current) {
        setIsLoadingOptions(false);
      }
    }
  }, [currentActorId, isAuthenticated]);

  const loadRequestsPage = useCallback(
    async (cursor: number | null = null, append = false) => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      const epoch = ++requestEpochRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setIsLoadingRequests(true);
      }
      setListError(null);

      try {
        const page = leaveRepository.getPage
          ? await leaveRepository.getPage({
              limit: LEAVE_PAGE_SIZE,
              cursor,
              status: activeTab,
              search: debouncedSearch || undefined,
            })
          : {
              data: await leaveRepository.getAll(),
              hasMore: false,
              nextCursor: null,
            };

        if (!isMountedRef.current || epoch !== requestEpochRef.current) return;

        setRequests((prev) => {
          if (!append) return page.data;
          const existingIds = new Set(prev.map((item) => String(item.id)));
          const additions = page.data.filter((item) => !existingIds.has(String(item.id)));
          return [...prev, ...additions];
        });
        setHasMore(Boolean(page.hasMore));
        setNextCursor(page.nextCursor ?? null);
        if (page.counts) {
          setBucketCounts(page.counts);
        }

        if (!append) {
          setSelectedRequestId((prev) => {
            if (prev && page.data.some((r) => String(r.id) === String(prev))) return String(prev);
            return page.data.length > 0 ? String(page.data[0].id) : null;
          });
        }
      } catch (err: any) {
        if (!isMountedRef.current || epoch !== requestEpochRef.current) return;
        const msg = err?.message || 'Unable to load leave requests.';
        setListError(msg);
      } finally {
        if (isMountedRef.current && epoch === requestEpochRef.current) {
          setIsLoadingRequests(false);
          setLoadingMore(false);
        }
      }
    },
    [activeTab, debouncedSearch]
  );

  const loadData = useCallback(async () => {
    await Promise.all([loadMetadata(), loadRequestsPage(null, false)]);
  }, [loadMetadata, loadRequestsPage]);

  const scheduleReload = useCallback(
    (includeMetadata = false) => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
      }
      reloadTimerRef.current = setTimeout(() => {
        reloadTimerRef.current = null;
        if (includeMetadata) {
          void loadMetadata();
        }
        void loadRequestsPage(null, false);
      }, 150);
    },
    [loadMetadata, loadRequestsPage]
  );

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    void loadRequestsPage(null, false);
    return () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
    };
  }, [loadRequestsPage]);

  useEffect(() => {
    const onAuthChanged = () => void loadData();
    window.addEventListener('citadel:auth-changed', onAuthChanged);
    return () => window.removeEventListener('citadel:auth-changed', onAuthChanged);
  }, [loadData]);

  useRealtimeTable('leave_requests', () => {
    scheduleReload(false);
  });

  useRealtimeTable('leave_balances', () => {
    void loadMetadata();
  });

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Resolve current employee's Phase 1 supervisor directly from directory/user
  const selfEmployee = useMemo(
    () =>
      employees.find(
        (e) =>
          (currentUser.employeeId && String(e.id) === String(currentUser.employeeId)) ||
          (currentUser.id && String(e.id) === String(currentUser.id)) ||
          (currentUser.staffId && e.staffId === currentUser.staffId)
      ),
    [employees, currentUser]
  );

  const directSupervisorId = selfEmployee?.managerId || currentUser.managerId || '';
  const directSupervisorName = selfEmployee?.managerName || currentUser.managerName || '';

  const availableManagers = useMemo(
    () =>
      filterEligibleManagers(
        employees,
        currentActorId,
        currentUser.staffId,
        directSupervisorId
      ),
    [employees, currentActorId, currentUser.staffId, directSupervisorId]
  );

  // Sync default selected manager to direct supervisor when modal opens
  useEffect(() => {
    if (showApplyModal && !selectedManagerId && directSupervisorId) {
      setSelectedManagerId(String(directSupervisorId));
    }
  }, [showApplyModal, directSupervisorId, selectedManagerId]);

  const effectiveManager = useMemo(() => {
    if (selectedManagerId) {
      return availableManagers.find((m) => String(m.id) === String(selectedManagerId)) || null;
    }
    return null;
  }, [selectedManagerId, availableManagers]);

  const effectiveManagerId = selectedManagerId || directSupervisorId || '';
  const effectiveManagerName =
    effectiveManager?.fullName ||
    (selectedManagerId === String(directSupervisorId) ? directSupervisorName : '') ||
    (!selectedManagerId ? directSupervisorName : '');

  const personalBalances = useMemo(() => {
    const own = balances.filter(
      (b) =>
        (currentActorId && String(b.employee_id) === currentActorId) ||
        (currentUser.staffId && b.employee?.staff_id === currentUser.staffId)
    );
    return own.length > 0 ? own : isHrOrAdmin ? [] : balances;
  }, [balances, currentActorId, currentUser.staffId, isHrOrAdmin]);

  const primaryAnnualBalance = useMemo(() => {
    const annual = personalBalances.find((b) =>
      (b.category?.name || '').toLowerCase().includes('annual')
    );
    return annual || personalBalances[0] || null;
  }, [personalBalances]);

  const gaugeTotal = primaryAnnualBalance ? Number(primaryAnnualBalance.total_days) || 0 : 0;
  const gaugeRemaining = primaryAnnualBalance
    ? Math.max(0, Number(primaryAnnualBalance.remaining_days) || 0)
    : 0;
  const gaugePct =
    gaugeTotal > 0 ? Math.min(100, Math.round((gaugeRemaining / gaugeTotal) * 100)) : 0;

  const categoryOptions = useMemo(() => {
    const names = categories.filter((c) => c.is_active !== false).map((c) => c.name as LeaveType);
    return names.length > 0 ? names : DEFAULT_LEAVE_TYPES;
  }, [categories]);

  const selectedCategoryRecord = useMemo(
    () => categories.find((c) => c.name.toLowerCase() === leaveType.toLowerCase()) || null,
    [categories, leaveType]
  );

  // LVE-03: Prefer authoritative DB-backed policy from GET /api/v1/leave/categories; fall back to workbook reference only offline
  const activeLeavePolicy = useMemo(() => {
    const workbookFallback = getWorkbookLeavePolicy(leaveType);
    const serverPolicy = selectedCategoryRecord?.effectivePolicy;
    if (!serverPolicy) {
      return workbookFallback;
    }
    return {
      leaveType,
      entitlementLabel: `${serverPolicy.daysAllowed} ${serverPolicy.countCalendarDays ? 'Calendar' : 'Working'} Days`,
      entitlementDays: serverPolicy.daysAllowed,
      approvalRoute: serverPolicy.approvalRoute,
      attachmentRequirement: serverPolicy.requiresAttachment ? ('REQUIRED' as const) : ('OPTIONAL' as const),
      attachmentLabel: workbookFallback?.attachmentLabel || 'Supporting Document',
      requiresConfirmed: serverPolicy.requiresConfirmed,
      minServiceMonths: serverPolicy.minServiceMonths,
      notes:
        workbookFallback?.notes ||
        selectedCategoryRecord?.description ||
        `${serverPolicy.requiresConfirmed ? 'Confirmed staff only. ' : ''}${
          serverPolicy.minServiceMonths > 0 ? `Minimum ${serverPolicy.minServiceMonths} months service. ` : ''
        }${serverPolicy.requiresAttachment ? 'Supporting document upload required.' : ''}`.trim() ||
        'Configured organizational leave policy.',
    };
  }, [selectedCategoryRecord, leaveType]);

  const isDirectHrLeave = activeLeavePolicy?.approvalRoute === 'DIRECT_HR';

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setPolicyWarnings([]);

    if (!reason.trim()) {
      setSubmitError('Please provide a reason for your leave request.');
      return;
    }

    const matchingBal = personalBalances.find(
      (b) => (b.category?.name || '').toLowerCase() === leaveType.toLowerCase()
    );
    const ownLeaves = requests.filter(
      (r) => String(r.employeeId) === String(currentUser.employeeId || currentUser.id)
    );

    const validation = validateLeaveApplication({
      employee: selfEmployee || {
        id: currentUser.employeeId || currentUser.id,
        fullName: currentUser.name,
        status: 'Confirmed',
        contractStatus: 'Permanent',
        yearsOfService: 2,
      },
      leaveType,
      startDate,
      endDate,
      attachmentName: attachmentName.trim() || null,
      availableBalanceDays: matchingBal ? Number(matchingBal.remaining_days) : undefined,
      existingLeaves: ownLeaves,
      managerId: isDirectHrLeave ? null : effectiveManagerId || null,
    });

    if (validation.warnings.length > 0) {
      setPolicyWarnings(validation.warnings);
    }

    if (!validation.valid) {
      setSubmitError(validation.errors[0]);
      return;
    }

    setIsSubmitting(true);
    try {
      const created =
        editingCorrectionId && leaveRepository.resubmitRequest
          ? await leaveRepository.resubmitRequest(editingCorrectionId, {
              leaveType,
              startDate,
              endDate,
              totalDays: daysRequested,
              reason: reason.trim(),
              handoverColleague: handoverColleague.trim() || undefined,
            })
          : await leaveRepository.submitRequest({
              employeeId: currentUser.employeeId || currentUser.id,
              employeeName: currentUser.name,
              employeeStaffId: currentUser.staffId,
              departmentName: currentUser.departmentName,
              entityName: currentUser.entityName,
              leaveType,
              startDate,
              endDate,
              totalDays: daysRequested,
              daysRequested,
              approvalStage: validation.initialApprovalStage,
              managerId: !isDirectHrLeave && !directSupervisorId && selectedManagerId ? selectedManagerId : undefined,
              managerName: !isDirectHrLeave && !directSupervisorId && effectiveManagerName ? effectiveManagerName : undefined,
              reason: reason.trim(),
              attachmentFile: attachmentFile || undefined,
              handoverColleague: handoverColleague.trim() || undefined,
            });

      await auditRepository.logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Leave Management',
        action: editingCorrectionId ? 'Resubmitted Leave Request' : 'Submitted Leave Request',
        recordAffectedId: created.id,
        recordAffectedTitle: `${leaveType} for ${currentUser.name} (${daysRequested} days)`,
        previousValue: editingCorrectionId ? 'Requires Correction' : 'Draft',
        newValue: created.status,
        severity: 'Info',
      });

      setShowApplyModal(false);
      setEditingCorrectionId(null);
      onCloseApplyModal?.();
      setReason('');
      setHandoverColleague('');
      setAttachmentName('');
      setAttachmentFile(null);
      setPolicyWarnings([]);
      await loadData();
      window.dispatchEvent(new CustomEvent('citadel:leave-updated', { detail: { id: created.id } }));
      setSelectedRequestId(created.id);
      // LVE-04: Always report the actual server-returned approver/stage
      const routedTarget =
        created.approvalStage === 'HR' || isDirectHrLeave
          ? 'HR Final Review'
          : created.managerName || 'HR Final Review';
      showToast(`Leave request submitted and routed to ${routedTarget}.`);
    } catch (err: any) {
      const msg = err?.message || 'Unable to submit leave request.';
      setSubmitError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const canActOnRequest = (req: LeaveRequest): { canAct: boolean; stageLabel: string; waitingReason?: string } => {
    const pending = isRequestPending(req.status);
    if (!pending) return { canAct: false, stageLabel: '' };

    const stage = req.approvalStage || (req.status === 'Pending Review' ? 'HR' : 'MANAGER');
    const isRequester =
      (currentActorId && String(req.employeeId) === currentActorId) ||
      (currentUser.staffId && req.employeeStaffId === currentUser.staffId);
    const isDirectSupervisor =
      !isRequester &&
      (Boolean(req.managerId && currentActorId && String(req.managerId) === currentActorId) ||
        Boolean(
          !req.managerId &&
            req.managerName &&
            currentUser.name &&
            req.managerName.toLowerCase().includes(currentUser.name.toLowerCase())
        ));

    if (stage === 'HR') {
      if (isHrOrAdmin && !isRequester) {
        return { canAct: true, stageLabel: 'HR Final Approve' };
      }
      if (isHrOrAdmin && isRequester) {
        return {
          canAct: false,
          stageLabel: '',
          waitingReason: 'Self-approval blocked. Another HR administrator must review your request.',
        };
      }
      return {
        canAct: false,
        stageLabel: '',
        waitingReason: 'Stage 1 approved. Awaiting HR final decision.',
      };
    }

    if (isStageManager(stage)) {
      if (isDirectSupervisor) {
        return { canAct: true, stageLabel: 'Approve & Forward to HR' };
      }
      return {
        canAct: false,
        stageLabel: '',
        waitingReason: `Awaiting Stage 1 review by direct supervisor (${req.managerName || 'Assigned Manager'}) before HR final approval.`,
      };
    }

    return { canAct: false, stageLabel: '' };
  };

  const handleApprove = async (req: LeaveRequest) => {
    setActionError(null);
    setProcessingId(req.id);
    try {
      const stage = req.approvalStage || (req.status === 'Pending Review' ? 'HR' : 'MANAGER');
      const customNote = (reviewComments[req.id] || '').trim();
      const comments =
        customNote ||
        (stage === 'HR'
          ? `Final HR approval confirmed by ${currentUser.name}.`
          : `Stage 1 direct supervisor approval granted by ${currentUser.name}. Forwarded to HR.`);

      // Backend strictly expects 'Approved' and handles MANAGER -> HR -> COMPLETE state transitions
      const updated = await leaveRepository.updateStatus(
        req.id,
        'Approved',
        currentUser.name,
        comments
      );

      await auditRepository.logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Leave Management',
        action: stage === 'HR' ? 'Approved Leave Request (HR)' : 'Approved Leave Request (Manager)',
        recordAffectedId: req.id,
        recordAffectedTitle: `Leave for ${req.employeeName}`,
        previousValue: req.status,
        newValue: updated.status,
        severity: 'Info',
      });

      setReviewComments((prev) => ({ ...prev, [req.id]: '' }));
      await loadData();
      showToast(
        updated.status === 'Pending Review'
          ? `Manager approved leave for ${req.employeeName}; forwarded to HR for final approval.`
          : `Leave request for ${req.employeeName} approved.`
      );
    } catch (err: any) {
      const msg = err?.message || 'Unable to approve leave request.';
      setActionError(msg);
    } finally {
      setProcessingId(null);
    }
  };

  const handleReject = async (req: LeaveRequest) => {
    setActionError(null);
    setProcessingId(req.id);
    try {
      const customNote = (reviewComments[req.id] || '').trim();
      const comments =
        customNote || `Rejected at ${formatStageLabel(req.approvalStage)} by ${currentUser.name}.`;

      const updated = await leaveRepository.updateStatus(
        req.id,
        'Rejected',
        currentUser.name,
        comments
      );

      await auditRepository.logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Leave Management',
        action: 'Rejected Leave Request',
        recordAffectedId: req.id,
        recordAffectedTitle: `Leave for ${req.employeeName}`,
        previousValue: req.status,
        newValue: 'Rejected',
        severity: 'Warning',
      });

      setReviewComments((prev) => ({ ...prev, [req.id]: '' }));
      await loadData();
      showToast(
        `Leave request for ${req.employeeName} rejected at ${formatStageLabel(
          updated.stoppedAtStage || updated.approvalStage
        )}.`
      );
    } catch (err: any) {
      const msg = err?.message || 'Unable to reject leave request.';
      setActionError(msg);
    } finally {
      setProcessingId(null);
    }
  };

  const handleRequestCorrection = async (req: LeaveRequest) => {
    setActionError(null);
    setProcessingId(req.id);
    try {
      const customNote = (reviewComments[req.id] || '').trim();
      const comment =
        customNote || `Returned for correction at ${formatStageLabel(req.approvalStage)} by ${currentUser.name}.`;

      await leaveRepository.updateStatus(
        req.id,
        'Requires Correction',
        currentUser.name,
        comment
      );
      await auditRepository.logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Leave Management',
        action: 'Requested Correction on Leave Request',
        recordAffectedId: req.id,
        recordAffectedTitle: `${req.leaveType} for ${req.employeeName}`,
        previousValue: req.status,
        newValue: 'Requires Correction',
        severity: 'Info',
      });

      setReviewComments((prev) => ({ ...prev, [req.id]: '' }));
      await loadData();
      showToast(`Leave request for ${req.employeeName} returned for correction.`);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to request correction.');
    } finally {
      setProcessingId(null);
    }
  };

  const handleCancel = async (req: LeaveRequest) => {
    setActionError(null);
    setProcessingId(req.id);
    try {
      await leaveRepository.updateStatus(
        req.id,
        'Cancelled',
        currentUser.name,
        'Cancelled by requester.'
      );
      await loadData();
      showToast(`Leave request #${req.id} cancelled.`);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to cancel leave request.');
    } finally {
      setProcessingId(null);
    }
  };

  const handleSaveLeaveType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ltName.trim()) return;
    setLtError(null);
    setLtSaving(true);
    try {
      if (ltEditingId !== null && leaveRepository.updateCategory) {
        await leaveRepository.updateCategory(ltEditingId, {
          name: ltName.trim(),
          isPaid: ltIsPaid,
          annualQuota: Number(ltAnnualQuota),
          encashable: ltEncashable,
          carryForwardLimit: Number(ltCarryForward),
        });
        showToast(`Updated leave type "${ltName.trim()}".`);
      } else if (leaveRepository.createCategory) {
        await leaveRepository.createCategory({
          name: ltName.trim(),
          isPaid: ltIsPaid,
          annualQuota: Number(ltAnnualQuota),
          encashable: ltEncashable,
          carryForwardLimit: Number(ltCarryForward),
        });
        showToast(`Added leave type "${ltName.trim()}".`);
      }
      setLtEditingId(null);
      setLtName('');
      setLtAnnualQuota(15);
      setLtIsPaid(true);
      setLtEncashable(true);
      setLtCarryForward(5);
      await loadData();
    } catch (err: any) {
      setLtError(err?.message || 'Unable to save leave type.');
    } finally {
      setLtSaving(false);
    }
  };

  const handleDeleteLeaveType = async (id: string | number, name: string) => {
    try {
      await leaveRepository.deleteCategory?.(id);
      await loadData();
      showToast(`Deleted leave type "${name}".`);
    } catch (err: any) {
      setLtError(err?.message || 'Unable to delete leave type.');
    }
  };

  const isRequestPending = (status: WorkflowStatus | string) =>
    status === 'Pending' || status === 'Pending Review' || status === 'Submitted';

  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (activeTab === 'pending' && !isRequestPending(r.status)) return false;
      if (activeTab === 'manager_stage' && !(isRequestPending(r.status) && isStageManager(r.approvalStage))) {
        return false;
      }
      if (activeTab === 'hr_stage' && !(isRequestPending(r.status) && r.approvalStage === 'HR')) {
        return false;
      }
      if (activeTab === 'approved' && r.status !== 'Approved') return false;
      if (activeTab === 'rejected' && r.status !== 'Rejected') return false;

      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          r.employeeName.toLowerCase().includes(q) ||
          r.leaveType.toLowerCase().includes(q) ||
          r.departmentName?.toLowerCase().includes(q) ||
          (r.employeeStaffId || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [requests, activeTab, search]);

  const filterTabs = [
    {
      id: 'all',
      label: 'All Requests',
      count: bucketCounts?.all ?? requests.length,
    },
    {
      id: 'pending',
      label: 'In Progress',
      count: bucketCounts?.pending ?? requests.filter((r) => isRequestPending(r.status)).length,
    },
    {
      id: 'manager_stage',
      label: 'Stage 1: Manager',
      count:
        bucketCounts?.manager_stage ??
        requests.filter((r) => isRequestPending(r.status) && isStageManager(r.approvalStage)).length,
    },
    {
      id: 'hr_stage',
      label: 'Stage 2: HR',
      count:
        bucketCounts?.hr_stage ??
        requests.filter((r) => isRequestPending(r.status) && r.approvalStage === 'HR').length,
    },
    {
      id: 'approved',
      label: 'Approved',
      count: bucketCounts?.approved ?? requests.filter((r) => r.status === 'Approved').length,
    },
    {
      id: 'rejected',
      label: 'Rejected',
      count: bucketCounts?.rejected ?? requests.filter((r) => r.status === 'Rejected').length,
    },
  ];

  const listItems: ListItem<LeaveRequest>[] = filteredRequests.map((req) => ({
    id: String(req.id),
    title: req.employeeName,
    subtitle: `${req.leaveType} • ${req.totalDays || req.daysRequested} Days (${req.startDate} to ${req.endDate})`,
    timestamp: req.appliedDate || 'Recent',
    avatar: (
      <div className="w-9 h-9 rounded-lg bg-[#174EA6] text-white font-semibold flex items-center justify-center text-xs shrink-0">
        {req.employeeName
          .split(' ')
          .map((n) => n[0])
          .slice(0, 2)
          .join('')}
      </div>
    ),
    badge: (
      <div className="flex items-center gap-2 flex-wrap">
        <StatusPill
          status={
            req.status === 'Approved'
              ? 'confirmed'
              : req.status === 'Rejected'
              ? 'rejected'
              : req.status === 'Cancelled'
              ? 'cancelled'
              : 'pending'
          }
          label={
            req.status === 'Rejected' && req.stoppedAtStage
              ? `Rejected (${req.stoppedAtStage})`
              : req.status
          }
          showDot
          size="sm"
        />
        <span className="text-[11px] font-medium text-slate-500">
          · {req.departmentName || 'Citadel'}
        </span>
      </div>
    ),
    data: req,
  }));

  const renderDetail = (item: ListItem<LeaveRequest>) => {
    const req = item.data;
    if (!req) return null;

    const isPending = isRequestPending(req.status);
    const { canAct, stageLabel, waitingReason } = canActOnRequest(req);
    const isRequester =
      (currentActorId && String(req.employeeId) === currentActorId) ||
      (currentUser.staffId && req.employeeStaffId === currentUser.staffId);

    const stoppedStage = req.stoppedAtStage || (req.status === 'Rejected' ? req.approvalStage : null);
    const rejectedAtManager =
      req.status === 'Rejected' && isStageManager(stoppedStage || req.approvalStage);
    const rejectedAtHr = req.status === 'Rejected' && stoppedStage === 'HR';
    const managerApproved =
      Boolean(req.managerActedAt && !rejectedAtManager) ||
      req.approvalStage === 'HR' ||
      req.approvalStage === 'COMPLETE' ||
      req.status === 'Approved';
    const hrApproved = req.status === 'Approved' || req.approvalStage === 'COMPLETE';
    const isProcessing = processingId !== null && String(processingId) === String(req.id);

    return (
      <div className="space-y-6 animate-fade-in" data-testid="leave-detail-panel">
        {/* Header with Action Buttons */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-12 h-12 rounded-xl bg-[#174EA6] text-white font-display font-bold text-base flex items-center justify-center shrink-0">
              {req.employeeName
                .split(' ')
                .map((n) => n[0])
                .slice(0, 2)
                .join('')}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-display text-lg font-bold text-slate-900 tracking-tight">
                  {req.employeeName}
                </h3>
                <StatusPill
                  status={
                    req.status === 'Approved'
                      ? 'confirmed'
                      : req.status === 'Rejected'
                      ? 'rejected'
                      : req.status === 'Cancelled'
                      ? 'cancelled'
                      : 'pending'
                  }
                  label={req.status}
                  showDot
                  size="sm"
                />
              </div>
              <p className="text-xs font-semibold text-[#174EA6] mt-0.5">{req.leaveType}</p>
              <span className="text-xs text-slate-500 font-mono mt-0.5 block truncate">
                {req.employeeStaffId} · {req.departmentName} · {req.entityName}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {canAct && (
              <>
                <button
                  onClick={() => handleReject(req)}
                  disabled={isProcessing}
                  data-testid="leave-reject-btn"
                  className="px-3.5 py-2 rounded-lg bg-white hover:bg-[#F5F7FA] text-[#111827] border border-[#111827]/25 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <XCircle className="w-3.5 h-3.5 text-[#111827]" />
                  <span>Decline</span>
                </button>
                <button
                  onClick={() => handleRequestCorrection(req)}
                  disabled={isProcessing}
                  data-testid="leave-correction-btn"
                  className="px-3.5 py-2 rounded-lg bg-[#FAF5EB] hover:bg-[#F3E8D0] text-[#926812] border border-[#E9D59A] text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-[#B88A24]" />
                  <span>Request Correction</span>
                </button>
                <button
                  onClick={() => handleApprove(req)}
                  disabled={isProcessing}
                  data-testid="leave-approve-btn"
                  className="px-4 py-2 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold flex items-center gap-1.5 shadow-2xs transition cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-white" />
                  <span>{stageLabel}</span>
                </button>
              </>
            )}

            {isRequester && req.status === 'Requires Correction' && (
              <button
                type="button"
                onClick={() => {
                  setEditingCorrectionId(String(req.id));
                  setLeaveType((req.leaveType || 'Annual Leave') as LeaveType);
                  setStartDate(req.startDate);
                  setEndDate(req.endDate);
                  setReason((req.reason || '').replace(/\s*\[Attachment:[^\]]*\]\s*$/, '').trim());
                  setHandoverColleague(req.handoverColleague || req.relievingStaffName || '');
                  setSubmitError(null);
                  setShowApplyModal(true);
                }}
                data-testid="leave-resubmit-btn"
                className="px-3.5 py-2 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>Amend &amp; Resubmit</span>
              </button>
            )}

            {isRequester && isPending && (
              <button
                onClick={() => handleCancel(req)}
                disabled={isProcessing}
                data-testid="leave-cancel-btn"
                className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>Cancel Request</span>
              </button>
            )}
          </div>
        </div>

        {/* Review Comments & Feedback */}
        {actionError && (
          <div className="p-3 rounded-lg bg-[#F5F7FA] border border-[#111827]/25 text-[#111827] text-xs font-medium flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-[#111827]" />
            <span>{actionError}</span>
          </div>
        )}

        {canAct && (
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Reviewer Comment / Decision Note (Optional)
            </label>
            <input
              type="text"
              value={reviewComments[req.id] || ''}
              onChange={(e) =>
                setReviewComments((prev) => ({ ...prev, [req.id]: e.target.value }))
              }
              placeholder="Add operational handover notes or rejection reason..."
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
            />
          </div>
        )}

        {!canAct && waitingReason && (
          <div className="p-3 rounded-lg bg-[#FAF5EB] border border-[#E9D59A] text-[#B88A24] text-xs font-medium flex items-center gap-2">
            <Clock className="w-4 h-4 shrink-0 text-[#B88A24]" />
            <span>{waitingReason}</span>
          </div>
        )}

        {/* Rejection Stop Alert */}
        {req.status === 'Rejected' && (
          <div
            data-testid="leave-rejection-banner"
            className="p-4 rounded-xl bg-[#F5F7FA] border border-[#111827]/25 text-[#111827] space-y-1"
          >
            <div className="flex items-center gap-2 text-xs font-bold">
              <XCircle className="w-4 h-4 text-[#111827]" />
              <span>Stopped at {formatStageLabel(stoppedStage)}</span>
            </div>
            {req.approverComments && (
              <p className="text-xs text-[#111827]">Reason: {req.approverComments}</p>
            )}
          </div>
        )}

        {/* Payroll Leave Allowance Eligibility Banner (when Approved) */}
        {req.status === 'Approved' && (
          <div className="p-3 rounded-lg bg-[#EFF6FF] border border-blue-200 text-[#0B1F3A] text-xs flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 text-[#174EA6] shrink-0" />
              <span>
                Approved leave — <strong>Leave Allowance</strong> is now unlocked for this employee in Payroll for{' '}
                <strong>{req.startDate?.slice(0, 7) || 'this month'}</strong>.
              </span>
            </span>
          </div>
        )}

        {/* Two-Stage Approval Lifecycle Tracker */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#174EA6]" />
              <span>Approval Progress</span>
            </h4>
            <span className="text-[11px] text-slate-500">
              1. Applied → 2. {req.managerName || 'Direct HR'} → 3. HR Final
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Step 1: Submission */}
            <div className="p-3 rounded-lg border bg-[#EFF6FF] border-[#BFDBFE]">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#174EA6]">
                <span>1. Submitted</span>
                <CheckCircle2 className="w-3.5 h-3.5 text-[#174EA6]" />
              </div>
              <p className="text-xs text-slate-800 font-medium mt-1 truncate">
                {req.employeeName}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">{req.appliedDate}</p>
            </div>

            {/* Step 2: Stage 1 Direct Supervisor */}
            <div
              className={`p-3 rounded-lg border ${
                rejectedAtManager
                  ? 'bg-[#F5F7FA] border-[#111827]/25'
                  : managerApproved
                  ? 'bg-[#EFF6FF] border-[#BFDBFE]'
                  : 'bg-[#FAF5EB] border-[#E9D59A]'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-900">
                <span>2. Stage 1: Manager</span>
                {rejectedAtManager ? (
                  <XCircle className="w-3.5 h-3.5 text-[#111827]" />
                ) : managerApproved ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#174EA6]" />
                ) : (
                  <Clock className="w-3.5 h-3.5 text-[#B88A24]" />
                )}
              </div>
              <p className="text-xs text-slate-800 font-medium mt-1 truncate">
                {req.managerActorName || req.managerName || 'Direct to HR'}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {rejectedAtManager
                  ? `Declined ${req.managerActedAt ? `(${formatDateTime(req.managerActedAt)})` : ''}`
                  : req.managerActedAt
                  ? `Approved ${formatDateTime(req.managerActedAt)}`
                  : managerApproved
                  ? 'Sent to HR'
                  : 'Waiting for Manager'}
              </p>
            </div>

            {/* Step 3: Stage 2 HR Final Approval */}
            <div
              className={`p-3 rounded-lg border ${
                rejectedAtHr
                  ? 'bg-[#F5F7FA] border-[#111827]/25'
                  : hrApproved
                  ? 'bg-[#EFF6FF] border-[#BFDBFE]'
                  : req.approvalStage === 'HR' && isPending
                  ? 'bg-[#FAF5EB] border-[#E9D59A]'
                  : 'bg-slate-50/70 border-slate-200/80'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-900">
                <span>3. Stage 2: HR Final</span>
                {rejectedAtHr ? (
                  <XCircle className="w-3.5 h-3.5 text-[#111827]" />
                ) : hrApproved ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#174EA6]" />
                ) : req.approvalStage === 'HR' && isPending ? (
                  <Clock className="w-3.5 h-3.5 text-[#B88A24]" />
                ) : (
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                )}
              </div>
              <p className="text-xs text-slate-800 font-medium mt-1 truncate">
                {req.hrActorName || 'HR Review Desk'}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {rejectedAtHr
                  ? `Declined ${req.hrActedAt ? `(${formatDateTime(req.hrActedAt)})` : ''}`
                  : rejectedAtManager
                  ? 'Stopped at Manager review'
                  : hrApproved
                  ? `Approved ${req.hrActedAt ? `(${formatDateTime(req.hrActedAt)})` : ''}`
                  : req.approvalStage === 'HR' && isPending
                  ? 'Waiting for HR Approval'
                  : 'Next after Manager approves'}
              </p>
            </div>
          </div>

          {req.approvalHistory && req.approvalHistory.length > 0 && (
            <div className="pt-3 border-t border-slate-100">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mb-2">
                <MessageSquare className="w-3.5 h-3.5" />
                Stage Action Log
              </span>
              <div className="divide-y divide-slate-100">
                {req.approvalHistory.map((entry, idx) => (
                  <div
                    key={`${entry.stage}-${idx}`}
                    className="py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">{entry.actor}</span>{' '}
                      <span className="text-slate-500">
                        ({entry.stage}) — {entry.decision || entry.status}
                      </span>
                      {entry.comments && (
                        <span className="block text-slate-600 mt-0.5">{entry.comments}</span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {formatDateTime(entry.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Dates & Handover Metadata */}
        <div className="pt-5 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-3">
            <h4 className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
              <CalendarDays className="w-3.5 h-3.5 text-slate-400" />
              <span>Leave Application Dates</span>
            </h4>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
              <div>
                <dt className="text-slate-500 font-medium">Start Date</dt>
                <dd className="font-semibold text-slate-900 tabular-nums mt-0.5">{req.startDate}</dd>
              </div>
              <div>
                <dt className="text-slate-500 font-medium">End Date</dt>
                <dd className="font-semibold text-slate-900 tabular-nums mt-0.5">{req.endDate}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500 font-medium">Total Duration</dt>
                <dd className="font-bold text-[#174EA6] tabular-nums mt-0.5">
                  {req.totalDays || req.daysRequested} Calendar Days
                </dd>
              </div>
            </dl>
          </div>

          <div className="space-y-3">
            <h4 className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-slate-400" />
              <span>Handover &amp; Coverage</span>
            </h4>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
              <div>
                <dt className="text-slate-500 font-medium">Covering Colleague</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {req.handoverColleague || req.relievingStaffName || 'Not specified'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 font-medium">Line Manager</dt>
                <dd className="font-semibold text-slate-800 mt-0.5">
                  {req.managerName || 'Direct HR Route'}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500 font-medium">Current Step</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {req.status === 'Rejected'
                    ? `Stopped at ${req.stoppedAtStage || req.approvalStage}`
                    : formatStageLabel(req.approvalStage)}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Reason for Leave */}
        <div className="pt-5 border-t border-slate-100 space-y-2">
          <h4 className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            Reason for Leave
          </h4>
          <p className="text-[13px] text-slate-700 leading-relaxed">
            {req.reason}
          </p>
        </div>

        {/* Supporting Attachment Download */}
        {(req.hasAttachment || req.attachmentName) && (
          <div className="pt-5 border-t border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <FileText className="w-4 h-4 text-[#174EA6] shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 truncate">
                  {req.attachmentName || 'Supporting Attachment'}
                </p>
                <span className="text-[11px] text-slate-500">
                  Attached verification document
                </span>
              </div>
            </div>
            {leaveRepository.downloadAttachment && (
              <button
                type="button"
                data-testid="leave-download-attachment-btn"
                onClick={async () => {
                  try {
                    const blob = await leaveRepository.downloadAttachment!(String(req.id));
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement('a');
                    link.href = url;
                    link.download = req.attachmentName || `leave_attachment_${req.id}`;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    URL.revokeObjectURL(url);
                  } catch (err: any) {
                    setActionError(err?.message || 'Unable to download supporting attachment.');
                  }
                }}
                className="text-xs text-[#174EA6] hover:text-[#0B1F3A] hover:underline font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Attachment</span>
              </button>
            )}
          </div>
        )}

        {/* Summary download */}
        <div className="pt-5 border-t border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <FileText className="w-4 h-4 text-slate-400 shrink-0" />
            <div>
              <p className="text-xs font-semibold text-slate-900">Leave Summary</p>
              <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                Ref #{req.id} · {req.status}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              const csv = serializeCsv(
                [
                  'Leave Reference',
                  'Employee Name',
                  'Staff ID',
                  'Department',
                  'Leave Type',
                  'Start Date',
                  'End Date',
                  'Total Days',
                  'Status',
                  'Stage',
                  'Manager',
                  'Reason',
                ],
                [
                  [
                    req.id,
                    req.employeeName,
                    req.employeeStaffId || '',
                    req.departmentName || '',
                    req.leaveType,
                    req.startDate,
                    req.endDate,
                    req.totalDays,
                    req.status,
                    req.approvalStage || '',
                    req.managerName || '',
                    req.reason || '',
                  ],
                ]
              );
              const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = `citadel_leave_record_${req.id}.csv`;
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
              URL.revokeObjectURL(url);
              showToast(`Downloaded leave summary CSV for #${req.id}.`);
            }}
            className="text-xs text-[#174EA6] hover:text-[#0B1F3A] hover:underline font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5 animate-fade-in font-sans">
      {toastMessage && (
        <div role="status" className="fixed bottom-6 right-6 z-50 bg-[#0B1F3A] text-white px-4 py-3 rounded-xl shadow-xl flex items-center gap-2.5 text-xs font-semibold animate-slide-up border border-slate-800">
          <CheckCircle2 className="w-4 h-4 text-white" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Top Banner: Leave Balance & Actions */}
      <div className="bg-white p-5 rounded-xl border border-slate-200/80 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-1 min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900 tracking-tight leading-tight">
              Leave Requests &amp; Approvals
            </h1>
            <p className="text-xs text-slate-500 max-w-2xl">
              {isHrOrAdmin
                ? '1. Staff applies → 2. Manager reviews → 3. HR approves. Approved leave automatically unlocks Leave Allowance for that employee in Payroll.'
                : hasManagerCapability
                ? 'Review team leave requests waiting for your approval, and apply for or track your own leave.'
                : 'Apply for leave, see your remaining leave days, and track Manager and HR approval status.'}
            </p>
          </div>

          <div className="flex items-center gap-5 shrink-0 flex-wrap">
            <ProgressRing
              value={gaugePct}
              max={100}
              label={`${gaugePct}%`}
              subtext={`${gaugeRemaining} of ${gaugeTotal} days`}
              type="semicircle"
            />
            {isHrOrAdmin && (
              <button
                type="button"
                onClick={() => {
                  setLtError(null);
                  setLtEditingId(null);
                  setLtName('');
                  setShowLeaveTypeModal(true);
                }}
                data-testid="manage-leave-types-btn"
                className="px-3.5 py-2.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1.5 shadow-2xs transition min-h-[40px] cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[#174EA6]" />
                <span>Leave Types ({categories.length})</span>
              </button>
            )}
            {currentRole !== 'VIEWER' && (
              <button
                onClick={() => {
                  setEditingCorrectionId(null);
                  setSubmitError(null);
                  setShowApplyModal(true);
                }}
                data-testid="leave-apply-btn"
                className="px-4 py-2.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold flex items-center gap-1.5 shadow-2xs transition active:scale-[0.98] shrink-0 min-h-[40px] cursor-pointer"
              >
                <Plus className="w-4 h-4 text-white stroke-[2.25]" />
                <span>Apply for Leave</span>
              </button>
            )}
          </div>
        </div>

        {/* Live Balance Breakdown */}
        {personalBalances.length > 0 && (
          <div className="pt-3.5 border-t border-slate-100 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs tabular-nums">
            {personalBalances.map((bal) => (
              <div key={String(bal.id)} className="flex items-baseline gap-1.5">
                <span className="font-medium text-slate-600">{bal.category?.name || 'Leave'}</span>
                <span className="font-mono font-semibold text-[#174EA6]">
                  {Number(bal.remaining_days)}/{Number(bal.total_days)}d
                </span>
                {Number(bal.pending_days) > 0 && (
                  <span className="text-[11px] text-[#B88A24] font-medium">
                    ({Number(bal.pending_days)} pending)
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <ListDetailLayout<LeaveRequest>
        items={listItems}
        selectedId={selectedRequestId}
        onSelectItem={(item) => {
          setActionError(null);
          setSelectedRequestId(String(item.id));
        }}
        renderDetail={renderDetail}
        searchPlaceholder="Search requests by employee name, type, or department..."
        searchValue={search}
        onSearchChange={setSearch}
        filterTabs={filterTabs}
        activeFilterTab={activeTab}
        onFilterTabChange={setActiveTab}
        emptyState={
          isLoadingRequests ? (
            <div className="py-12 px-4 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#174EA6]" />
              <span>Loading leave requests...</span>
            </div>
          ) : listError ? (
            <div
              data-testid="leave-list-error"
              className="m-4 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-2 text-center"
            >
              <p className="font-semibold">{listError}</p>
              <button
                type="button"
                onClick={() => void loadRequestsPage(null, false)}
                className="px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="py-12 px-4 text-center text-xs text-slate-500">
              No leave requests match this filter.
            </div>
          )
        }
        listFooter={
          (requests.length > 0 || (hasMore && nextCursor !== null)) ? (
            <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3 space-y-2">
              {listError && requests.length > 0 && (
                <div
                  data-testid="leave-list-error"
                  className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] flex items-center justify-between gap-2"
                >
                  <span className="font-medium truncate">{listError}</span>
                  <button
                    type="button"
                    onClick={() => void loadRequestsPage(nextCursor, nextCursor !== null)}
                    className="px-2.5 py-1 rounded bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100 shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 font-medium tabular-nums">
                  Showing {filteredRequests.length} loaded request{filteredRequests.length === 1 ? '' : 's'}
                  {bucketCounts && typeof bucketCounts[activeTab] === 'number'
                    ? ` of ${bucketCounts[activeTab]}`
                    : ''}
                </span>
                {hasMore && nextCursor !== null && (
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void loadRequestsPage(nextCursor, true)}
                    data-testid="leave-load-more-btn"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {loadingMore ? 'Loading...' : 'Load More Requests'}
                  </button>
                )}
              </div>
            </div>
          ) : undefined
        }
      />

      {/* Apply for Leave Modal */}
      {showApplyModal && (
        <div
          data-testid="leave-apply-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Submit Leave Application"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setEditingCorrectionId(null);
              setShowApplyModal(false);
              onCloseApplyModal?.();
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
        >
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[90vh] flex flex-col">
            <div className="bg-[#0B1F3A] text-white p-5 relative border-b border-slate-800 shrink-0">
              <button
                type="button"
                aria-label="Close leave modal"
                onClick={() => {
                  setEditingCorrectionId(null);
                  setShowApplyModal(false);
                  onCloseApplyModal?.();
                }}
                className="absolute top-4 right-4 text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-white" />
                <span>{editingCorrectionId ? 'Amend & Resubmit Leave Application' : 'Submit Leave Application'}</span>
              </h3>
              <p className="text-xs text-slate-300 mt-0.5">
                Staff: {currentUser.name} ({currentUser.staffId}) · {currentUser.departmentName}
              </p>
            </div>

            <form onSubmit={handleApply} className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
              {submitError && (
                <div
                  data-testid="leave-submit-error"
                  className="p-3 rounded-lg bg-[#F5F7FA] border border-[#111827]/25 text-[#111827] text-xs font-medium flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 text-[#111827]" />
                  <span>{submitError}</span>
                </div>
              )}

              <div>
                <label className="block text-slate-800 font-semibold mb-1.5">Leave Category *</label>
                <select
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value as LeaveType)}
                  data-testid="leave-type-select"
                  className="w-full p-2.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                >
                  {categoryOptions.map((catName) => {
                    const matchBal = personalBalances.find(
                      (b) => (b.category?.name || '').toLowerCase() === catName.toLowerCase()
                    );
                    const suffix = matchBal
                      ? ` (${Number(matchBal.remaining_days)} / ${Number(matchBal.total_days)} days available)`
                      : '';
                    return (
                      <option key={catName} value={catName}>
                        {catName}
                        {suffix}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-800 font-semibold mb-1.5">Start Date *</label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    data-testid="leave-start-date"
                    className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 font-medium focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                  />
                </div>
                <div>
                  <label className="block text-slate-800 font-semibold mb-1.5">End Date *</label>
                  <input
                    type="date"
                    required
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    data-testid="leave-end-date"
                    className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 font-medium focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                  />
                </div>
              </div>

              {activeLeavePolicy && (
                <div
                  data-testid="leave-policy-summary"
                  className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      {activeLeavePolicy.leaveType} · {activeLeavePolicy.entitlementLabel}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded font-semibold ${
                        isDirectHrLeave
                          ? 'bg-[#FAF5EB] text-[#B88A24]'
                          : 'bg-[#DBEAFE] text-[#174EA6]'
                      }`}
                    >
                      {isDirectHrLeave ? 'Direct HR Approval' : 'Manager → HR'}
                    </span>
                  </div>
                  <p className="text-slate-600">{activeLeavePolicy.notes}</p>
                </div>
              )}

              {!isDirectHrLeave ? (
                <div>
                  <label className="block text-slate-800 font-semibold mb-1.5">
                    {directSupervisorName
                      ? 'Assigned Reviewing Manager (Stage 1 Approver)'
                      : 'Select Reviewing Manager (Stage 1 Approver)'}
                  </label>
                  {directSupervisorName ? (
                    <div
                      data-testid="leave-manager-display"
                      className="w-full p-2.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 font-medium flex items-center justify-between gap-2"
                    >
                      <span>{directSupervisorName} (Assigned Line Manager)</span>
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 shrink-0">
                        Reporting Line
                      </span>
                    </div>
                  ) : (
                    <select
                      data-testid="leave-manager-select"
                      value={selectedManagerId}
                      onChange={(e) => setSelectedManagerId(e.target.value)}
                      disabled={isLoadingOptions}
                      className="w-full p-2.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                    >
                      <option value="">
                        {isLoadingOptions
                          ? 'Loading managers...'
                          : availableManagers.length > 0
                          ? '— Select Reviewing Manager (or leave blank for Direct HR) —'
                          : 'No managers loaded — routes directly to HR Final Review'}
                      </option>
                      {availableManagers.map((mgr) => (
                        <option key={mgr.id} value={String(mgr.id)}>
                          {mgr.fullName} — {mgr.jobTitle || mgr.departmentName || 'Supervisor'}
                        </option>
                      ))}
                    </select>
                  )}
                  {directoryLoadError && (
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#111827] font-medium">
                      <span>{directoryLoadError}</span>
                      <button
                        type="button"
                        onClick={() => void loadMetadata()}
                        className="underline font-bold cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              ) : null}

              <div className="p-3 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] space-y-1">
                <span className="font-semibold text-[#174EA6] flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5" />
                  {isDirectHrLeave ? 'Direct HR Approval Route (Sheet 7)' : 'Approval Route (Two-Stage Workflow)'}
                </span>
                <p className="text-[11px] text-slate-700" data-testid="leave-route-preview">
                  {isDirectHrLeave
                    ? `${leaveType} bypasses Line Manager review and routes directly to HR for approval.`
                    : effectiveManagerName
                      ? `Stage 1: ${effectiveManagerName} (Manager Review) → Stage 2: HR Final Approval`
                      : 'No line manager selected — routes directly to HR Final Approval.'}
                </p>
              </div>

              <div>
                <label className="block text-slate-800 font-semibold mb-1.5">
                  Supporting Attachment ({activeLeavePolicy?.attachmentLabel || 'Supporting Document'})
                  {activeLeavePolicy?.attachmentRequirement === 'REQUIRED' ? ' *' : ' (Optional)'}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={attachmentName}
                    onChange={(e) => setAttachmentName(e.target.value)}
                    data-testid="leave-attachment-input"
                    placeholder={`e.g. ${activeLeavePolicy?.attachmentLabel || 'Document'}.pdf`}
                    className="flex-1 p-2.5 rounded-lg border border-slate-200 text-slate-900 font-medium placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                  />
                  <label className="px-3 py-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer shrink-0">
                    Choose File
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx"
                      className="sr-only"
                      onChange={(ev) => {
                        const file = ev.target.files?.[0] || null;
                        setAttachmentFile(file);
                        if (file) setAttachmentName(file.name);
                      }}
                    />
                  </label>
                </div>
              </div>

              {policyWarnings.length > 0 && (
                <div className="p-2.5 rounded-lg bg-[#FAF5EB] border border-[#E9D59A] text-[#B88A24] text-[11px]">
                  {policyWarnings.join(' ')}
                </div>
              )}

              <div>
                <label className="block text-slate-800 font-semibold mb-1.5">
                  Handover Colleague (Optional)
                </label>
                <input
                  type="text"
                  value={handoverColleague}
                  onChange={(e) => setHandoverColleague(e.target.value)}
                  placeholder="Colleague who will cover responsibilities"
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 font-medium placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                />
              </div>

              <div>
                <label className="block text-slate-800 font-semibold mb-1.5">Reason for Leave *</label>
                <textarea
                  rows={3}
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Please state details regarding your leave request..."
                  data-testid="leave-reason-input"
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 font-medium placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setEditingCorrectionId(null);
                    setShowApplyModal(false);
                    onCloseApplyModal?.();
                  }}
                  className="px-4 py-2 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  data-testid="leave-submit-btn"
                  className="px-5 py-2 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition shadow-2xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Submitting...' : `Submit (${daysRequested} day${daysRequested === 1 ? '' : 's'})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showLeaveTypeModal && isHrOrAdmin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Leave Types"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
            <div className="bg-[#0B1F3A] text-white p-4 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-bold">Leave Types &amp; Annual Quotas</h3>
              <button
                type="button"
                onClick={() => setShowLeaveTypeModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 overflow-y-auto text-xs">
              {ltError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-medium">
                  {ltError}
                </div>
              )}

              <form onSubmit={handleSaveLeaveType} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 bg-slate-50 p-3 rounded-xl border border-slate-200 items-end">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Leave Type Name *</label>
                  <input
                    type="text"
                    required
                    value={ltName}
                    onChange={(e) => setLtName(e.target.value)}
                    placeholder="e.g. Study Leave"
                    className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Days per Year</label>
                  <input
                    type="number"
                    min={0}
                    max={366}
                    required
                    value={ltAnnualQuota}
                    onChange={(e) => setLtAnnualQuota(Number(e.target.value))}
                    className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Rollover Days</label>
                  <input
                    type="number"
                    min={0}
                    max={366}
                    required
                    value={ltCarryForward}
                    onChange={(e) => setLtCarryForward(Number(e.target.value))}
                    className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ltIsPaid}
                      onChange={(e) => {
                        setLtIsPaid(e.target.checked);
                        setLtEncashable(e.target.checked);
                      }}
                    />
                    <span>Paid Leave</span>
                  </label>
                  <button
                    type="submit"
                    disabled={ltSaving}
                    className="px-3 py-2 rounded-lg bg-[#174EA6] text-white font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {ltSaving ? 'Saving...' : ltEditingId !== null ? 'Update' : 'Add Type'}
                  </button>
                </div>
              </form>

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="py-2.5 px-3">Leave Type</th>
                      <th className="py-2.5 px-3">Days per Year</th>
                      <th className="py-2.5 px-3">Paid Leave</th>
                      <th className="py-2.5 px-3">Rollover Days</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {categories.map((cat) => (
                      <tr key={String(cat.id)}>
                        <td className="py-2.5 px-3 font-semibold text-slate-900">{cat.name}</td>
                        <td className="py-2.5 px-3 font-mono">{cat.annualQuota ?? cat.annual_quota ?? cat.policies?.[0]?.days_allowed ?? 0} days</td>
                        <td className="py-2.5 px-3">{(cat.encashable ?? cat.is_paid) ? 'Yes' : 'No'}</td>
                        <td className="py-2.5 px-3 font-mono">{cat.carryForwardLimit ?? cat.carry_forward_limit ?? 0} days</td>
                        <td className="py-2.5 px-3 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              setLtEditingId(cat.id);
                              setLtName(cat.name);
                              setLtAnnualQuota(Number(cat.annualQuota ?? cat.annual_quota ?? cat.policies?.[0]?.days_allowed ?? 0));
                              setLtIsPaid(Boolean(cat.is_paid ?? cat.isPaid ?? cat.encashable));
                              setLtEncashable(Boolean(cat.encashable ?? cat.is_paid));
                              setLtCarryForward(Number(cat.carryForwardLimit ?? cat.carry_forward_limit ?? 0));
                            }}
                            className="text-[#174EA6] font-semibold hover:underline cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteLeaveType(cat.id, cat.name)}
                            className="text-rose-600 font-semibold hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LeaveManagementView;
