import React, { useState, useEffect, useMemo } from 'react';
import {
  CheckCircle2,
  ShieldCheck,
  Plus,
  Calendar,
  Clock,
  Check,
  X,
  AlertCircle,
  FileCheck2,
  Laptop,
  CreditCard,
  Key,
  ChevronDown,
  UserRoundX,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { Employee, ExitRequest } from '../../types';
import { employeeRepository, offboardingRepository } from '../../services';
import { isHrOrAdminUser } from '../../utils/rbac';

export type { ExitRequest };

function addDaysIso(baseIso: string, days: number): string {
  const base = new Date(`${baseIso}T00:00:00`);
  if (Number.isNaN(base.getTime())) return baseIso;
  base.setDate(base.getDate() + days);
  return base.toISOString().split('T')[0];
}

function diffDaysBetween(startIso: string, endIso: string): number {
  const s = new Date(`${startIso}T00:00:00`);
  const e = new Date(`${endIso}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 0;
  return Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24));
}

function formatShortExitRef(id: string): string {
  const compact = String(id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase();
  return compact ? `EXT-${compact}` : 'EXT-REF';
}

function exitStatusMeta(status: string): { label: string; dot: string; text: string; bg: string } {
  switch (status) {
    case 'OFFBOARDED':
      return {
        label: 'Offboarded',
        dot: 'bg-emerald-500',
        text: 'text-emerald-700',
        bg: 'bg-emerald-50 border-emerald-200/80',
      };
    case 'INTERVIEW_SCHEDULED':
      return {
        label: 'Interview Scheduled',
        dot: 'bg-[#174EA6]',
        text: 'text-[#174EA6]',
        bg: 'bg-[#EFF6FF] border-[#174EA6]/20',
      };
    case 'NOTICE_VERIFIED':
      return {
        label: 'Notice Verified',
        dot: 'bg-[#174EA6]',
        text: 'text-[#174EA6]',
        bg: 'bg-[#EFF6FF] border-[#174EA6]/20',
      };
    case 'MANAGER_ENDORSED':
      return {
        label: 'Manager Endorsed',
        dot: 'bg-amber-500',
        text: 'text-amber-700',
        bg: 'bg-amber-50 border-amber-200/80',
      };
    default:
      return {
        label: 'Submitted',
        dot: 'bg-amber-500',
        text: 'text-amber-700',
        bg: 'bg-amber-50 border-amber-200/80',
      };
  }
}

const SOP_CHARTER_STEPS = [
  {
    step: '01',
    title: 'Resignation Submission',
    owner: 'Employee / HR',
    sla: 'Day 0',
    detail:
      'Employee submits written notice with proposed effective date and designated reviewing Line Manager.',
  },
  {
    step: '02',
    title: 'Line Manager Endorsement',
    owner: 'Direct Manager',
    sla: '48 Hours',
    detail:
      'Manager conducts handover review, documents coverage commitments, and forwards endorsement to PCCM HR.',
  },
  {
    step: '03',
    title: 'Contract & Notice Verification',
    owner: 'PCCM HR',
    sla: 'Day 3',
    detail:
      'HR validates contractual notice compliance (30 days confirmed staff, 14 days probationers) and records buyout/waiver if applicable.',
  },
  {
    step: '04',
    title: 'Exit Interview & Feedback',
    owner: 'PCCM HR',
    sla: 'Prior to Exit',
    detail:
      'Formal exit interview scheduled (campus or MS Teams) and synced directly to the departing employee dashboard.',
  },
  {
    step: '05',
    title: 'Multi-Department Clearance & Finalization',
    owner: 'IT · Facilities · Finance · HR',
    sla: 'Last Working Day',
    detail:
      'Hardware return, M365 revocation, badge surrender, loan reconciliation, final payroll proration, and Service Certificate release.',
  },
];

export const OffboardingView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();
  const [exitRequests, setExitRequests] = useState<ExitRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [activeTab, setActiveTab] = useState<'requests' | 'clearance' | 'lifecycle'>('requests');
  const [notification, setNotification] = useState<string | null>(null);

  // Modals state
  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState(false);
  const [selectedExitForReview, setSelectedExitForReview] = useState<ExitRequest | null>(null);
  const [selectedExitForInterview, setSelectedExitForInterview] = useState<ExitRequest | null>(null);
  const [selectedExitForClearance, setSelectedExitForClearance] = useState<ExitRequest | null>(null);

  const todayIso = useMemo(() => new Date().toISOString().split('T')[0], []);

  // Resignation Form state
  const [resignationEmpId, setResignationEmpId] = useState('');
  const [resignationNoticeDate, setResignationNoticeDate] = useState(todayIso);
  const [resignationLastDay, setResignationLastDay] = useState(() => addDaysIso(todayIso, 30));
  const [resignationReason, setResignationReason] = useState('');
  const [resignationManagerId, setResignationManagerId] = useState('');

  // Exit Interview Form state
  const [interviewDate, setInterviewDate] = useState(() => addDaysIso(todayIso, 5));
  const [interviewTime, setInterviewTime] = useState('10:00 AM');
  const [interviewMode, setInterviewMode] = useState<'In-Person' | 'MS Teams'>('In-Person');
  const [interviewerName, setInterviewerName] = useState('Sussan Afuwape (PCCM Manager)');
  const [interviewFeedbackNotes, setInterviewFeedbackNotes] = useState('');

  // Manager Review Form state
  const [managerRemarks, setManagerRemarks] = useState('');

  const isHrOrAdmin = isHrOrAdminUser(currentUser);

  const loadOffboardingData = React.useCallback(async () => {
    try {
      const fetchDirectoryOrAll = () =>
        employeeRepository.getDirectory
          ? employeeRepository.getDirectory().catch(() => employeeRepository.getAll())
          : employeeRepository.getAll();
      const [exitList, empList] = await Promise.all([
        offboardingRepository.getAll(),
        isHrOrAdmin ? employeeRepository.getAll() : fetchDirectoryOrAll(),
      ]);
      setExitRequests(exitList);
      setEmployees(empList);
      setSelectedExitForClearance((prev) =>
        prev ? exitList.find((r) => r.id === prev.id) ?? null : null
      );
      if (empList.length > 0 && !resignationEmpId) {
        const selfMatch =
          empList.find(
            (e) => String(e.id) === String(currentUser.id) || e.staffId === currentUser.staffId
          ) ?? empList[0];
        setResignationEmpId(selfMatch.id);
        if (selfMatch.managerId) {
          setResignationManagerId(String(selfMatch.managerId));
        }
      }
      setActionError(null);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to load offboarding records.');
    } finally {
      setLoading(false);
    }
  }, [currentUser.id, currentUser.staffId, resignationEmpId]);

  useEffect(() => {
    void loadOffboardingData();
  }, [loadOffboardingData]);

  useRealtimeTable('offboarding_requests', () => {
    void loadOffboardingData();
  });

  useRealtimeTable('employees', () => {
    void loadOffboardingData();
  });

  const showToast = (msg: string) => {
    setActionError(null);
    setNotification(msg);
    window.dispatchEvent(new CustomEvent('citadel:offboarding-updated'));
    setTimeout(() => setNotification(null), 4000);
  };

  const calculatedNoticeDays = useMemo(
    () => diffDaysBetween(resignationNoticeDate, resignationLastDay),
    [resignationNoticeDate, resignationLastDay]
  );

  // Submit Resignation
  const handleSubmitResignation = async (e: React.FormEvent) => {
    e.preventDefault();
    const emp = employees.find((item) => String(item.id) === String(resignationEmpId));
    if (!emp) {
      setActionError('Please select an employee to initiate offboarding.');
      return;
    }
    if (calculatedNoticeDays < 0) {
      setActionError('Proposed last working day cannot precede the notice date.');
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      const created = await offboardingRepository.create({
        employeeId: emp.id,
        resignationDate: resignationNoticeDate,
        proposedLastDay: resignationLastDay,
        reason: resignationReason.trim(),
        ...(resignationManagerId ? { managerId: resignationManagerId } : {}),
      });
      setExitRequests((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
      setIsSubmitModalOpen(false);
      setResignationReason('');
      showToast(
        `Resignation submitted for ${created.employeeName} and routed to ${created.managerName}.`
      );
    } catch (err: any) {
      setActionError(err?.message || 'Failed to submit resignation.');
    } finally {
      setSubmitting(false);
    }
  };

  // Manager Forwards to HR
  const handleManagerEndorse = async (exit: ExitRequest) => {
    setSubmitting(true);
    setActionError(null);
    try {
      const updated = await offboardingRepository.endorseByManager(exit.id, {
        comments:
          managerRemarks.trim() || 'Handover plan verified by manager and recommended to HR.',
        version: exit.version,
      });
      setExitRequests((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      setSelectedExitForReview(null);
      setManagerRemarks('');
      showToast(`Resignation for ${updated.employeeName} endorsed and forwarded to PCCM HR.`);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to endorse offboarding request.');
    } finally {
      setSubmitting(false);
    }
  };

  // HR Verifies Contract & Notice Period
  const handleHrVerifyNotice = async (exit: ExitRequest) => {
    setSubmitting(true);
    setActionError(null);
    try {
      const updated = await offboardingRepository.verifyNotice(exit.id, {
        noticeCompliant: exit.noticeCompliant,
        version: exit.version,
      });
      setExitRequests((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      showToast(
        `Contract and notice period verified for ${updated.employeeName}. Ready for exit interview scheduling.`
      );
    } catch (err: any) {
      setActionError(err?.message || 'Unable to verify notice compliance.');
    } finally {
      setSubmitting(false);
    }
  };

  // HR Schedules Exit Interview
  const handleScheduleInterview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExitForInterview) return;

    setSubmitting(true);
    setActionError(null);
    try {
      const updated = await offboardingRepository.scheduleInterview(selectedExitForInterview.id, {
        date: interviewDate,
        time: interviewTime,
        interviewer: interviewerName,
        mode: interviewMode,
        feedback: interviewFeedbackNotes.trim() || undefined,
        version: selectedExitForInterview.version,
      });
      setExitRequests((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      setSelectedExitForInterview(null);
      showToast(
        `Exit interview scheduled for ${updated.employeeName} on ${interviewDate} at ${interviewTime}.`
      );
    } catch (err: any) {
      setActionError(err?.message || 'Unable to schedule exit interview.');
    } finally {
      setSubmitting(false);
    }
  };

  // Update Department Clearance
  const handleToggleClearance = async (
    exitId: string,
    departmentKey: keyof ExitRequest['clearances']
  ) => {
    const target =
      exitRequests.find((r) => r.id === exitId) ??
      (selectedExitForClearance?.id === exitId ? selectedExitForClearance : undefined);
    if (!target) return;

    setActionError(null);
    try {
      const updated = await offboardingRepository.updateClearance(
        exitId,
        departmentKey,
        !target.clearances[departmentKey],
        { version: target.version }
      );
      setExitRequests((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      setSelectedExitForClearance((prev) => (prev && prev.id === updated.id ? updated : prev));
      showToast('Department clearance sign-off updated.');
    } catch (err: any) {
      setActionError(err?.message || 'Unable to update clearance sign-off.');
    }
  };

  // Finalize Offboarding
  const handleFinalizeExit = async (exit: ExitRequest) => {
    setSubmitting(true);
    setActionError(null);
    try {
      const updated = await offboardingRepository.finalize(exit.id, { version: exit.version });
      setExitRequests((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      showToast(`Offboarding finalized for ${updated.employeeName}.`);
    } catch (err: any) {
      setActionError(err?.message || 'Unable to finalize offboarding.');
    } finally {
      setSubmitting(false);
    }
  };

  const pendingExitsCount = exitRequests.filter((r) => r.status !== 'OFFBOARDED').length;
  const scheduledInterviewsCount = exitRequests.filter((r) => Boolean(r.exitInterview)).length;
  const compliantCount = exitRequests.filter((r) => r.noticeCompliant).length;
  const fullyClearCount = exitRequests.filter((r) => r.status === 'OFFBOARDED').length;

  return (
    <div className="space-y-6 animate-fade-in font-sans text-slate-900">
      {/* Header Bar — single clear CTA (eliminated duplicate Initiate Exit button) */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Offboarding &amp; Exit Management
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            Resignation submissions, manager endorsement, notice verification, exit interviews, and multi-department asset clearance.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setActionError(null);
            setIsSubmitModalOpen(true);
          }}
          className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors self-start sm:self-auto shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
          <span>Submit Resignation</span>
        </button>
      </div>

      {notification && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{notification}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            aria-label="Dismiss notification"
            className="text-emerald-600 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionError && !isSubmitModalOpen && !selectedExitForReview && !selectedExitForInterview && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="text-rose-500 hover:text-rose-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Unified Exit Operations Summary Strip */}
      <section
        aria-label="Offboarding summary metrics"
        className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/80">
          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Active Exit Processes</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">{pendingExitsCount}</div>
            <p className="text-xs text-slate-500 mt-0.5">In sequential workflow</p>
          </div>

          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Exit Interviews</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
              {scheduledInterviewsCount}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">Synced to employee dashboard</p>
          </div>

          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Notice Compliance (30d)</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
              {compliantCount} <span className="text-sm font-medium text-slate-400">/ {exitRequests.length}</span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">Contract period verified</p>
          </div>

          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Completed Clearances</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">{fullyClearCount}</div>
            <p className="text-xs text-slate-500 mt-0.5">Service certificates issued</p>
          </div>
        </div>
      </section>

      {/* Architectural Underline Navigation */}
      <div className="border-b border-slate-200 overflow-x-auto no-scrollbar -mx-1 px-1">
        <nav className="flex items-center gap-1" role="tablist" aria-label="Offboarding sections">
          {[
            { id: 'requests' as const, label: 'Active Exits', count: exitRequests.length },
            { id: 'clearance' as const, label: 'Department Clearances' },
            { id: 'lifecycle' as const, label: 'SOP Policy Charter' },
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`relative px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer ${
                  active ? 'text-[#174EA6]' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span
                    className={`text-[11px] tabular-nums px-1.5 py-0.25 rounded-full ${
                      active ? 'bg-[#EFF6FF] text-[#174EA6]' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
                {active && (
                  <span className="absolute inset-x-0 -bottom-px h-0.5 bg-[#174EA6] rounded-full" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* TAB 1: ACTIVE EXIT REQUESTS WORKFLOW */}
      {activeTab === 'requests' && (
        <div className="space-y-4">
          {loading && exitRequests.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
              <div className="h-6 w-48 bg-slate-100 rounded animate-pulse" />
              <div className="h-24 bg-slate-100 rounded-lg animate-pulse" />
            </div>
          ) : exitRequests.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 px-6 py-12 text-center max-w-md mx-auto">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                <UserRoundX className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">No active exit processes</h3>
              <p className="text-xs text-slate-500 mt-1">
                Submit an employee resignation to start the 5-stage endorsement, notice verification, exit interview, and clearance workflow.
              </p>
              <button
                type="button"
                onClick={() => setIsSubmitModalOpen(true)}
                className="mt-4 h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#174EA6]" />
                <span>Submit Resignation</span>
              </button>
            </div>
          ) : (
            exitRequests.map((req) => {
              const meta = exitStatusMeta(req.status);
              const clearedCount = Object.values(req.clearances).filter(Boolean).length;
              const daysUntilExit = diffDaysBetween(todayIso, req.proposedLastDay);
              const stages = [
                { num: 1, label: 'Resignation', done: true },
                { num: 2, label: 'Manager Review', done: Boolean(req.managerEndorsed) },
                { num: 3, label: 'Contract Check', done: Boolean(req.hrVerified) },
                { num: 4, label: 'Exit Interview', done: Boolean(req.exitInterview) },
                { num: 5, label: 'Final Clearance', done: req.status === 'OFFBOARDED' },
              ];
              const canManagerEndorse =
                !req.managerEndorsed &&
                (isHrOrAdmin ||
                  String(currentUser.id) === String(req.managerId || '') ||
                  employees.some(
                    (e) =>
                      String(e.id) === String(req.employeeId) &&
                      String(e.managerId || '') === String(currentUser.id)
                  ));

              return (
                <article
                  key={req.id}
                  className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
                >
                  {/* Top Identity & Status Bar */}
                  <div className="px-4 py-4 sm:px-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-[15px] font-semibold text-slate-900">
                          {req.employeeName}
                        </h3>
                        <span className="font-mono text-[11px] text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md">
                          {req.staffId}
                        </span>
                        <span className="text-xs text-slate-500">{req.departmentName}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-slate-500">
                        <span>
                          Manager: <strong className="font-medium text-slate-800">{req.managerName}</strong>
                        </span>
                        <span className="tabular-nums">
                          Last Working Day:{' '}
                          <strong className="font-semibold text-slate-900">{req.proposedLastDay}</strong>
                          {req.status !== 'OFFBOARDED' && (
                            <span className="text-slate-400">
                              {' '}
                              ({daysUntilExit >= 0 ? `${daysUntilExit}d remaining` : `${Math.abs(daysUntilExit)}d past`})
                            </span>
                          )}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                            req.noticeCompliant ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              req.noticeCompliant ? 'bg-emerald-500' : 'bg-amber-500'
                            }`}
                          />
                          Notice: {req.noticePeriodDays}d ({req.noticeCompliant ? 'Compliant' : 'Short Notice'})
                        </span>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border self-start shrink-0 ${meta.bg} ${meta.text}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                      <span>{meta.label}</span>
                    </span>
                  </div>

                  {/* Body: Connected 5-Stage Progress Track + Notes */}
                  <div className="p-4 sm:px-6 space-y-5">
                    {/* Connected 5-Stage Journey Stepper */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      {stages.map((st, idx) => {
                        const isNextActive =
                          !st.done && (idx === 0 || stages[idx - 1].done);
                        return (
                          <div key={st.num} className="space-y-1.5">
                            <div
                              className={`h-1.5 rounded-full transition-colors ${
                                st.done
                                  ? 'bg-[#174EA6]'
                                  : isNextActive
                                    ? 'bg-[#174EA6]/35'
                                    : 'bg-slate-200'
                              }`}
                            />
                            <div className="flex items-center gap-1.5 text-[11px]">
                              {st.done ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#174EA6] shrink-0" />
                              ) : (
                                <Clock
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    isNextActive ? 'text-[#174EA6]' : 'text-slate-300'
                                  }`}
                                />
                              )}
                              <span
                                className={`truncate ${
                                  st.done
                                    ? 'font-semibold text-slate-900'
                                    : isNextActive
                                      ? 'font-semibold text-[#174EA6]'
                                      : 'text-slate-400'
                                }`}
                              >
                                {st.num}. {st.label}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Reason & Handover Remarks */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="p-3.5 rounded-lg bg-slate-50/80 border border-slate-200/70">
                        <span className="text-[11px] font-medium text-slate-500 block">
                          Stated Reason for Resignation
                        </span>
                        <p className="text-slate-800 mt-1 leading-relaxed">“{req.reason}”</p>
                      </div>
                      <div className="p-3.5 rounded-lg bg-slate-50/80 border border-slate-200/70">
                        <span className="text-[11px] font-medium text-slate-500 block">
                          Line Manager Endorsement &amp; Handover
                        </span>
                        <p className="text-slate-700 mt-1 leading-relaxed">
                          {req.managerComments ||
                            (req.managerEndorsed
                              ? 'Manager endorsed handover plan.'
                              : 'Awaiting line manager review.')}
                        </p>
                      </div>
                    </div>

                    {/* Exit Interview Banner if Scheduled */}
                    {req.exitInterview && (
                      <div className="px-4 py-3 rounded-lg bg-[#EFF6FF]/60 border border-[#174EA6]/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="flex items-start sm:items-center gap-2">
                          <Calendar className="w-4 h-4 text-[#174EA6] shrink-0 mt-0.5 sm:mt-0" />
                          <span className="text-slate-800">
                            <strong className="font-semibold text-slate-900">Exit Interview:</strong>{' '}
                            {req.exitInterview.date} at {req.exitInterview.time} ({req.exitInterview.mode}) with{' '}
                            {req.exitInterview.interviewer}
                          </span>
                        </div>
                        <span className="text-[11px] font-medium text-[#174EA6] shrink-0">
                          Synced to dashboard
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Action Footer — clean short reference ID + contextual workflow actions */}
                  <div className="px-4 py-3 sm:px-6 bg-slate-50/70 border-t border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3 text-[11px] text-slate-500">
                      <span className="font-mono font-medium text-slate-600" title={req.id}>
                        {formatShortExitRef(req.id)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Clearance sign-offs: <strong className="text-slate-800">{clearedCount}/4</strong>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {canManagerEndorse && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionError(null);
                            setSelectedExitForReview(req);
                            setManagerRemarks('Handover verified and recommended to HR.');
                          }}
                          className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Manager Forward to HR</span>
                        </button>
                      )}

                      {req.managerEndorsed && !req.hrVerified && isHrOrAdmin && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleHrVerifyNotice(req)}
                          className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>HR Verify Contract &amp; Notice</span>
                        </button>
                      )}

                      {req.hrVerified && !req.exitInterview && isHrOrAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionError(null);
                            setSelectedExitForInterview(req);
                            setInterviewFeedbackNotes('');
                          }}
                          className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Calendar className="w-3.5 h-3.5" />
                          <span>Schedule Exit Interview</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setSelectedExitForClearance(req)}
                        className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <FileCheck2 className="w-3.5 h-3.5 text-[#174EA6]" />
                        <span>Clearance Checklist ({clearedCount}/4)</span>
                      </button>

                      {req.hrVerified &&
                        req.exitInterview &&
                        clearedCount === 4 &&
                        req.status !== 'OFFBOARDED' &&
                        isHrOrAdmin && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleFinalizeExit(req)}
                            className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Finalize Offboarding</span>
                          </button>
                        )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: MULTI-DEPARTMENT CLEARANCE MATRIX (Single-DOM Responsive) */}
      {activeTab === 'clearance' && (
        <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
          <div className="px-4 py-4 sm:px-6 border-b border-slate-200/80">
            <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
              Inter-Departmental Asset &amp; Access Clearance
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign off hardware returns, credential deactivation, loan reconciliation, and service certificate issuance once Stages 1–4 are complete.
            </p>
          </div>

          {exitRequests.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No offboarding clearance records available.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {exitRequests.map((r) => {
                const stageReady = Boolean(
                  r.managerEndorsed && r.hrVerified && r.exitInterview && r.status !== 'OFFBOARDED'
                );
                const isOwnExit = String(currentUser.id) === String(r.employeeId);
                const canSignItOrFac =
                  stageReady &&
                  !isOwnExit &&
                  (isHrOrAdmin ||
                    currentRole === 'DEPARTMENT_HEAD' ||
                    currentRole === 'BUSINESS_HEAD' ||
                    currentRole === 'MANAGER');
                const canSignFinOrHr = stageReady && !isOwnExit && isHrOrAdmin;

                const deptItems: Array<{
                  key: keyof ExitRequest['clearances'];
                  label: string;
                  doneLabel: string;
                  canSign: boolean;
                }> = [
                  { key: 'it', label: 'IT Hardware & Email', doneLabel: 'Returned', canSign: canSignItOrFac },
                  { key: 'facilities', label: 'Facilities & ID Card', doneLabel: 'Returned', canSign: canSignItOrFac },
                  { key: 'finance', label: 'Finance & Loans', doneLabel: 'Settled', canSign: canSignFinOrHr },
                  { key: 'hr', label: 'HR Service Letter', doneLabel: 'Issued', canSign: canSignFinOrHr },
                ];

                return (
                  <div key={r.id} className="p-4 sm:px-6 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-semibold text-slate-900">{r.employeeName}</span>
                        <span className="text-xs text-slate-500 ml-2">
                          {r.staffId} · {r.departmentName} · Last day{' '}
                          <span className="font-mono font-medium text-slate-700">{r.proposedLastDay}</span>
                        </span>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border self-start sm:self-auto ${
                          r.status === 'OFFBOARDED'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            r.status === 'OFFBOARDED' ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                        />
                        {r.status === 'OFFBOARDED' ? 'Fully Cleared' : 'In Progress'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {deptItems.map((dept) => {
                        const cleared = Boolean(r.clearances[dept.key]);
                        return (
                          <button
                            key={dept.key}
                            type="button"
                            disabled={!dept.canSign}
                            title={
                              !stageReady
                                ? 'Complete Stages 1–4 before clearance sign-off'
                                : !dept.canSign
                                  ? 'Insufficient role permissions for this sign-off'
                                  : `Toggle ${dept.label}`
                            }
                            onClick={() => void handleToggleClearance(r.id, dept.key)}
                            className={`p-3 rounded-lg border text-left transition-colors flex items-center justify-between gap-2 ${
                              dept.canSign ? 'cursor-pointer hover:border-[#174EA6]/40' : 'opacity-65 cursor-not-allowed'
                            } ${
                              cleared
                                ? 'bg-[#EFF6FF]/60 border-[#174EA6]/30'
                                : 'bg-slate-50/70 border-slate-200'
                            }`}
                          >
                            <div className="min-w-0">
                              <span className="block text-xs font-medium text-slate-900 truncate">
                                {dept.label}
                              </span>
                              <span
                                className={`block text-[11px] mt-0.5 ${
                                  cleared ? 'text-[#174EA6] font-semibold' : 'text-slate-500'
                                }`}
                              >
                                {cleared ? dept.doneLabel : 'Pending'}
                              </span>
                            </div>
                            {cleared ? (
                              <CheckCircle2 className="w-4 h-4 text-[#174EA6] shrink-0" />
                            ) : (
                              <Clock className="w-4 h-4 text-slate-300 shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: SOP POLICY CHARTER (Structured 5-Step Protocol) */}
      {activeTab === 'lifecycle' && (
        <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
          <div className="px-4 py-4 sm:px-6 border-b border-slate-200/80">
            <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
              Personnel Exit &amp; Offboarding Protocol
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Standard five-stage resignation, notice verification, interview, and inter-departmental clearance charter.
            </p>
          </div>
          <div className="divide-y divide-slate-100">
            {SOP_CHARTER_STEPS.map((item) => (
              <div
                key={item.step}
                className="px-4 py-4 sm:px-6 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 items-start"
              >
                <div className="md:col-span-4 flex items-start gap-3">
                  <span className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-200/80 font-mono text-xs font-semibold text-slate-700 flex items-center justify-center shrink-0">
                    {item.step}
                  </span>
                  <div>
                    <h3 className="text-[13px] font-semibold text-slate-900">{item.title}</h3>
                    <span className="text-[11px] text-slate-500 block mt-0.5">{item.owner}</span>
                  </div>
                </div>
                <p className="md:col-span-6 text-xs text-slate-600 leading-relaxed pl-10 md:pl-0">
                  {item.detail}
                </p>
                <div className="md:col-span-2 md:text-right pl-10 md:pl-0">
                  <span className="font-mono text-[11px] font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md">
                    {item.sla}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* MODAL 1: SUBMIT RESIGNATION */}
      {isSubmitModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Submit Employee Resignation"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsSubmitModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in"
        >
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Submit Employee Resignation</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Initiate formal exit notice and route to designated reviewing manager.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close resignation modal"
                onClick={() => setIsSubmitModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitResignation} className="p-5 space-y-4 text-xs">
              {actionError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{actionError}</span>
                </div>
              )}

              <div>
                <label htmlFor="resignation-emp-select" className="block text-slate-700 font-medium mb-1.5">
                  Employee *
                </label>
                <div className="relative">
                  <select
                    id="resignation-emp-select"
                    value={resignationEmpId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setResignationEmpId(nextId);
                      const matched = employees.find((item) => String(item.id) === String(nextId));
                      setResignationManagerId(matched?.managerId ? String(matched.managerId) : '');
                    }}
                    className="w-full h-10 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 text-slate-900 font-medium bg-white focus:border-[#174EA6] outline-none cursor-pointer"
                  >
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.fullName} ({emp.staffId}) · {emp.departmentName}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Date of Notice *</label>
                  <input
                    type="date"
                    required
                    value={resignationNoticeDate}
                    onChange={(e) => setResignationNoticeDate(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Proposed Last Day *</label>
                  <input
                    type="date"
                    required
                    value={resignationLastDay}
                    onChange={(e) => setResignationLastDay(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono text-slate-900"
                  />
                </div>
              </div>

              {/* Live Notice Period Telemetry */}
              <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 flex items-center justify-between text-xs">
                <span className="text-slate-600">Calculated Notice Window</span>
                <span
                  className={`font-semibold tabular-nums ${
                    calculatedNoticeDays >= 30
                      ? 'text-emerald-700'
                      : calculatedNoticeDays >= 0
                        ? 'text-amber-700'
                        : 'text-rose-700'
                  }`}
                >
                  {calculatedNoticeDays >= 0
                    ? `${calculatedNoticeDays} days · ${calculatedNoticeDays >= 30 ? 'Policy Compliant' : 'Short Notice (< 30d)'}`
                    : 'Invalid date range'}
                </span>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1.5">Designated Reviewing Manager</label>
                <div className="relative">
                  <select
                    value={resignationManagerId}
                    onChange={(e) => setResignationManagerId(e.target.value)}
                    className="w-full h-10 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 bg-white font-medium text-slate-900 focus:border-[#174EA6] outline-none cursor-pointer"
                  >
                    <option value="">Employee Direct Supervisor / PCCM HR</option>
                    {employees
                      .filter((emp) => String(emp.id) !== String(resignationEmpId))
                      .map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.fullName} ({emp.jobTitle || emp.departmentName})
                        </option>
                      ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1.5">Stated Reason for Resignation *</label>
                <textarea
                  rows={3}
                  required
                  value={resignationReason}
                  onChange={(e) => setResignationReason(e.target.value)}
                  placeholder="Outline reasons for leaving and handover commitments..."
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 focus:border-[#174EA6] outline-none"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setIsSubmitModalOpen(false)}
                  className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Submitting...' : 'Submit & Route to Manager'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: MANAGER REVIEW & FORWARD TO HR */}
      {selectedExitForReview && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Line Manager Endorsement</h3>
                <p className="text-xs text-slate-500 mt-0.5">{selectedExitForReview.employeeName}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedExitForReview(null)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {actionError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">
                  {actionError}
                </div>
              )}

              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                <span className="text-[11px] font-medium text-slate-500 block">Resignation Notice</span>
                <p className="text-slate-800 font-medium">{selectedExitForReview.reason}</p>
                <span className="text-[11px] text-[#174EA6] font-semibold block pt-1">
                  Proposed Last Day: {selectedExitForReview.proposedLastDay}
                </span>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1.5">
                  Manager Handover Remarks &amp; Recommendations *
                </label>
                <textarea
                  rows={3}
                  value={managerRemarks}
                  onChange={(e) => setManagerRemarks(e.target.value)}
                  placeholder="Note status of ongoing tasks, handover colleague, and team coverage plan..."
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 focus:border-[#174EA6] outline-none"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setSelectedExitForReview(null)}
                  className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleManagerEndorse(selectedExitForReview)}
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Forwarding...' : 'Forward Resignation to HR'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: SCHEDULE EXIT INTERVIEW (HR) */}
      {selectedExitForInterview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Schedule Exit Interview"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setSelectedExitForInterview(null);
          }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in"
        >
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Schedule Exit Interview</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedExitForInterview.employeeName} ({selectedExitForInterview.staffId})
                </p>
              </div>
              <button
                type="button"
                aria-label="Close interview modal"
                onClick={() => setSelectedExitForInterview(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleScheduleInterview} className="p-5 space-y-4 text-xs">
              {actionError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">
                  {actionError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Interview Date *</label>
                  <input
                    type="date"
                    required
                    value={interviewDate}
                    onChange={(e) => setInterviewDate(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Interview Time *</label>
                  <input
                    type="text"
                    required
                    value={interviewTime}
                    onChange={(e) => setInterviewTime(e.target.value)}
                    placeholder="e.g. 11:00 AM"
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Interview Mode</label>
                  <div className="relative">
                    <select
                      value={interviewMode}
                      onChange={(e) => setInterviewMode(e.target.value as 'In-Person' | 'MS Teams')}
                      className="w-full h-10 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 bg-white font-medium cursor-pointer"
                    >
                      <option value="In-Person">In-Person (Citadel Campus)</option>
                      <option value="MS Teams">MS Teams (Video)</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Interviewer (PCCM / HR)</label>
                  <input
                    type="text"
                    required
                    value={interviewerName}
                    onChange={(e) => setInterviewerName(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-medium"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1.5">Interview Agenda / Notes</label>
                <textarea
                  rows={2}
                  value={interviewFeedbackNotes}
                  onChange={(e) => setInterviewFeedbackNotes(e.target.value)}
                  placeholder="Key areas for feedback: team culture, leadership, systems, growth..."
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 focus:border-[#174EA6] outline-none"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setSelectedExitForInterview(null)}
                  className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? 'Scheduling...' : 'Confirm & Schedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: DEPARTMENT CLEARANCE SIGN-OFF */}
      {selectedExitForClearance && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Department Clearance Sign-Off</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedExitForClearance.employeeName} ({selectedExitForClearance.staffId})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedExitForClearance(null)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {(() => {
                const stageReady = Boolean(
                  selectedExitForClearance.managerEndorsed &&
                    selectedExitForClearance.hrVerified &&
                    selectedExitForClearance.exitInterview &&
                    selectedExitForClearance.status !== 'OFFBOARDED'
                );
                const isOwnExit = String(currentUser.id) === String(selectedExitForClearance.employeeId);
                const canSignItOrFac =
                  stageReady &&
                  !isOwnExit &&
                  (isHrOrAdmin ||
                    currentRole === 'DEPARTMENT_HEAD' ||
                    currentRole === 'BUSINESS_HEAD' ||
                    currentRole === 'MANAGER');
                const canSignFinOrHr = stageReady && !isOwnExit && isHrOrAdmin;

                const rows = [
                  {
                    key: 'it' as const,
                    icon: Laptop,
                    title: 'IT Systems & Hardware',
                    subtitle: 'Laptop, accessories, Microsoft 365 deactivation',
                    canSign: canSignItOrFac,
                  },
                  {
                    key: 'facilities' as const,
                    icon: Key,
                    title: 'Facilities & Security',
                    subtitle: 'ID badge surrender, campus keys, parking tag',
                    canSign: canSignItOrFac,
                  },
                  {
                    key: 'finance' as const,
                    icon: CreditCard,
                    title: 'Finance & Accounts',
                    subtitle: 'Staff loan reconciliation, final payroll proration',
                    canSign: canSignFinOrHr,
                  },
                  {
                    key: 'hr' as const,
                    icon: FileCheck2,
                    title: 'People, Culture & Change',
                    subtitle: 'Exit interview complete, Certificate of Service',
                    canSign: canSignFinOrHr,
                  },
                ];

                return (
                  <div className="space-y-2.5">
                    {!stageReady && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                        {selectedExitForClearance.status === 'OFFBOARDED'
                          ? 'This offboarding record is finalized and read-only.'
                          : 'Complete Stages 1–4 (Resignation, Manager Endorsement, HR Notice Verification, Exit Interview) before recording departmental clearances.'}
                      </div>
                    )}
                    {rows.map((row) => {
                      const Icon = row.icon;
                      const cleared = Boolean(selectedExitForClearance.clearances[row.key]);
                      return (
                        <div
                          key={row.key}
                          className="p-3.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <Icon className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <span className="font-semibold text-slate-900 block">{row.title}</span>
                              <span className="text-[11px] text-slate-500 block">{row.subtitle}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!row.canSign}
                            onClick={() => void handleToggleClearance(selectedExitForClearance.id, row.key)}
                            className={`h-8 px-3 rounded-lg text-xs font-semibold border transition-colors shrink-0 ${
                              row.canSign ? 'cursor-pointer' : 'opacity-55 cursor-not-allowed'
                            } ${
                              cleared
                                ? 'bg-[#EFF6FF] text-[#174EA6] border-[#174EA6]/30'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {cleared ? 'Cleared' : 'Sign Off'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              <div className="pt-3 flex items-center justify-end border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setSelectedExitForClearance(null)}
                  className="h-9 px-5 bg-slate-900 text-white font-semibold rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OffboardingView;
