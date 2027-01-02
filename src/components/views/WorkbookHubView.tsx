import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  GitBranch,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { employeeRepository, governanceRepository, leaveRepository } from '../../services';
import { isLaravelApiConfigured } from '../../services/laravelClient';
import { ChevronStepper } from '../common/ChevronStepper';
import type { Employee, LeaveRequest } from '../../types';
import {
  WORKBOOK_PROJECT_SCOPE,
  WORKBOOK_ENTITIES,
  WORKBOOK_DEPARTMENTS,
  WORKBOOK_ROLE_SPECS,
  WORKBOOK_AMBIGUITIES_REGISTER,
  WORKBOOK_SECURITY_CONTROLS,
  WORKBOOK_V1_PRIORITIES,
  WORKBOOK_FUTURE_ROADMAP,
  WORKBOOK_LEGACY_DATA_SOURCES,
  WORKBOOK_DOCUMENT_POLICIES,
  WORKBOOK_RECRUITMENT_STAGES,
  WORKBOOK_NOTIFICATION_RULES,
  WORKBOOK_M365_SERVICES,
  WORKBOOK_AI_GOVERNANCE_RULES,
  WORKBOOK_REPORT_SPECS,
  EMPLOYEE_MASTER_FIELDS,
  DEFAULT_PRE_ONBOARDING_STEPS,
  mapAppRoleToWorkbookRole,
  getReportingChainForDepartment,
  evaluateWorkbookPermission,
  createProfileChangeRequest,
  reviewProfileChangeRequest,
  applyApprovedChangeRequest,
  createLifecycleEvent,
  applyApprovedLifecycleEvent,
  evaluateEmployeeCompleteness,
  evaluateDocumentExpiry,
  validateBioDataMigrationCsv,
  generateSampleBioDataMigrationCsv,
  canAdvanceRecruitmentStage,
  advanceRecruitmentStage,
  calculateAssessmentWeightedScore,
  recordHrAssessmentDecision,
  evaluateTwoStageInterview,
  canActivateEmployeeFromPreOnboarding,
  generateWorkbookReport,
  exportReportToCsv,
  type ProfileChangeRequest,
  type LifecycleEventRecord,
  type LifecycleEventType,
  type RecruitmentWorkflowCase,
  type ApplicantAssessmentRecord,
  type PreOnboardingStepRecord,
  type WorkbookReportId,
  type GovernanceAction,
  type WorkbookRole,
} from '../../domain/workbook';

type HubTab = 'approvals' | 'org' | 'recruitment' | 'migration' | 'readiness';

const LIFECYCLE_LABELS: Record<LifecycleEventType, string> = {
  CONFIRMATION: 'Confirmation',
  PROMOTION: 'Promotion',
  TRANSFER: 'Transfer',
  SUSPENSION: 'Suspension',
  CONTRACT_CHANGE: 'Contract Change',
  EXIT: 'Exit / Offboarding',
};

const formatChangeStatus = (status: string): { label: string; badgeClass: string; dotClass: string } => {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'Approved',
        badgeClass: 'bg-[#EFF6FF] text-[#174EA6] border-blue-200',
        dotClass: 'bg-[#174EA6]',
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
        dotClass: 'bg-rose-500',
      };
    default:
      return {
        label: 'Pending HR Approval',
        badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
        dotClass: 'bg-amber-500',
      };
  }
};

export const WorkbookHubView: React.FC = () => {
  const { currentUser } = useAuth();
  const actorWorkbookRole = mapAppRoleToWorkbookRole(currentUser.role);
  const isHrAdmin = actorWorkbookRole === 'SUPER_ADMIN_HR';
  const canInitiateLifecycle =
    isHrAdmin ||
    actorWorkbookRole === 'BUSINESS_HEAD' ||
    actorWorkbookRole === 'DEPARTMENT_HEAD' ||
    Boolean(currentUser.isSupervisor);
  const isRegularEmployee = !canInitiateLifecycle;

  const [activeTab, setActiveTab] = useState<HubTab>('approvals');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Tab 1: Profile Change Requests & Lifecycle Events
  const [changeRequests, setChangeRequests] = useState<ProfileChangeRequest[]>([]);
  const [lifecycleEvents, setLifecycleEvents] = useState<LifecycleEventRecord[]>([]);
  const [selectedFieldKey, setSelectedFieldKey] = useState<string>('phone');
  const [proposedValue, setProposedValue] = useState<string>('');
  const [changeReason, setChangeReason] = useState<string>('');
  const [rejectComments, setRejectComments] = useState<Record<string, string>>({});
  const [submittingChange, setSubmittingChange] = useState(false);

  // Lifecycle form state
  const [lifecycleEmpId, setLifecycleEmpId] = useState<string>('');
  const [lifecycleType, setLifecycleType] = useState<LifecycleEventType>('CONFIRMATION');
  const [lifecycleTrigger, setLifecycleTrigger] = useState<string>('Completed 6-month probation assessment');
  const [lifecycleDetail, setLifecycleDetail] = useState<string>('');
  const [submittingLifecycle, setSubmittingLifecycle] = useState(false);

  // Tab 2: Org & Role Simulator
  const [selectedEntityFilter, setSelectedEntityFilter] = useState<string>('ALL');
  const [deptSearch, setDeptSearch] = useState<string>('');
  const [simRole, setSimRole] = useState<WorkbookRole>('BUSINESS_HEAD');
  const [simAction, setSimAction] = useState<GovernanceAction>('EDIT_ENTITY_UNIT');
  const [simSameScope, setSimSameScope] = useState<boolean>(true);

  // Tab 3: Recruitment 10-Stage + Assessments + Two-Stage Interviews + Pre-Onboarding
  const [recCase, setRecCase] = useState<RecruitmentWorkflowCase>({
    id: 'REC-2026-01',
    jobTitle: 'Network & Systems Administrator',
    department: 'ICT',
    entity: 'CGCC',
    currentStage: 'VACANCY_IDENTIFIED',
    stageData: {
      reasonForVacancy: 'Campus broadcast & network expansion',
      position: 'Network & Systems Administrator',
      department: 'ICT',
      jobTitle: 'Network & Systems Administrator',
      justification: 'Support growing Sunday & CSOG broadcast load',
      proposedSalaryBand: 'L3 (NGN 450k - 600k)',
      reportingLine: 'ICT Manager -> Pastor Segun Bakare',
      jobDescription: 'Manage campus LAN, Wi-Fi, biometric terminals & M365',
      qualifications: 'B.Sc Computer Science / Engineering',
      competencies: 'Cisco/MikroTik, M365 Admin, Helpdesk SLA',
      kpis: '99.9% network uptime, <2h ticket resolution',
      approvedJd: 'JD-ICT-2026-v1',
      advertCopy: 'Now hiring Network & Systems Administrator at CGCC Oregun',
      applicationDeadline: '2026-12-20',
      candidateCv: 'Chinedu_Okafor_CV.pdf',
      applicationForm: 'MS-Form-Submission-104',
      candidateDetails: 'Chinedu Okafor (c.okafor@example.com)',
      screeningCriteria: 'Min 3 yrs networking + M365 experience',
      interviewQuestions: 'Technical Lab + Citadel Culture Competency Pack',
      scorecard: 'Weighted 2-Stage Rubric',
      candidateProfile: 'Shortlisted #1 Candidate',
      interviewScores: 'Stage 1: 4.4 / 5.0 | Stage 2: 4.2 / 5.0',
      assessmentResults: '86% (HR Passed)',
      recommendation: 'Recommended for formal offer',
      referenceCheckResults: '2 verified employer references cleared',
    },
    approvalsGranted: {},
    notificationsSent: [],
    interviewStage1Passed: true,
    interviewStage2Passed: true,
  });
  const [techScore, setTechScore] = useState<number>(4.4);
  const [compScore, setCompScore] = useState<number>(4.2);
  const [assessment, setAssessment] = useState<ApplicantAssessmentRecord>({
    id: 'ASMT-101',
    candidateName: 'Chinedu Okafor',
    jobRole: 'Network & Systems Administrator',
    assessmentType: 'Technical',
    scoringMethod: 'Weighted Rubric (0-100)',
    aiAssistanceUsed: true,
    aiDraftSummary: 'AI draft notes strong networking and lab troubleshooting depth; awaiting final HR verification.',
    scores: [
      { criterionId: 'c1', score: 44, maxScore: 50, weightPercent: 60 },
      { criterionId: 'c2', score: 33, maxScore: 40, weightPercent: 40 },
    ],
    weightedScorePercent: calculateAssessmentWeightedScore([
      { score: 44, maxScore: 50, weightPercent: 60 },
      { score: 33, maxScore: 40, weightPercent: 40 },
    ]),
    hrFinalDecision: 'PENDING',
  });
  const [preSteps, setPreSteps] = useState<PreOnboardingStepRecord[]>(DEFAULT_PRE_ONBOARDING_STEPS);

  // Tab 4: Migration & Reports
  const [migrationCsv, setMigrationCsv] = useState<string>(() => generateSampleBioDataMigrationCsv());
  const [selectedReportId, setSelectedReportId] = useState<WorkbookReportId>('PROFILE_COMPLETENESS');
  const [reportEntityFilter, setReportEntityFilter] = useState<string>('all');

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [empData, leaveData, govChanges, govLifecycle] = await Promise.all([
          employeeRepository.getAll(),
          leaveRepository.getAll().catch(() => [] as LeaveRequest[]),
          governanceRepository.listProfileChangeRequests().catch(() => [] as ProfileChangeRequest[]),
          governanceRepository.listLifecycleEvents().catch(() => [] as LifecycleEventRecord[]),
        ]);
        if (!active) return;
        setEmployees(empData);
        setLeaves(leaveData);
        setChangeRequests(govChanges);
        setLifecycleEvents(govLifecycle);
        if (empData.length > 0 && !lifecycleEmpId) {
          setLifecycleEmpId(empData[0].id);
        }
      } catch {
        // ignore transient errors; individual views keep defaults
      }
    };
    void load();
    const onAuthChanged = () => void load();
    window.addEventListener('citadel:auth-changed', onAuthChanged);
    return () => {
      active = false;
      window.removeEventListener('citadel:auth-changed', onAuthChanged);
    };
  }, [currentUser.id, currentUser.role]);

  const selfEmployee = useMemo(
    () =>
      employees.find(
        (e) =>
          String(e.id) === String(currentUser.employeeId || currentUser.id) ||
          (currentUser.staffId && e.staffId === currentUser.staffId)
      ) || employees[0],
    [employees, currentUser]
  );

  const employeeEditableFields = useMemo(
    () => EMPLOYEE_MASTER_FIELDS.filter((f) => f.editPolicy === 'EMPLOYEE_WITH_HR_APPROVAL'),
    []
  );
  const hrOnlyFields = useMemo(
    () => EMPLOYEE_MASTER_FIELDS.filter((f) => f.editPolicy === 'HR_SUPER_ADMIN_ONLY'),
    []
  );

  const selectedFieldMeta = useMemo(
    () => EMPLOYEE_MASTER_FIELDS.find((f) => f.key === selectedFieldKey),
    [selectedFieldKey]
  );

  const currentFieldValue = useMemo(() => {
    if (!selfEmployee) return '';
    const raw = (selfEmployee as unknown as Record<string, unknown>)[selectedFieldKey];
    return raw !== undefined && raw !== null && String(raw).trim() !== '' ? String(raw) : '';
  }, [selfEmployee, selectedFieldKey]);

  const migrationReport = useMemo(() => validateBioDataMigrationCsv(migrationCsv), [migrationCsv]);

  const generatedReport = useMemo(
    () =>
      generateWorkbookReport({
        reportId: selectedReportId,
        employees,
        leaves,
        entityFilter: reportEntityFilter,
      }),
    [selectedReportId, employees, leaves, reportEntityFilter]
  );

  const interviewEval = useMemo(
    () =>
      evaluateTwoStageInterview({
        stage1Interviewers: ['ICT Manager', 'Senior Systems Engineer'],
        stage1Criteria: [{ criterion: 'Physical Technical Lab & Architecture', weightPercent: 100, score: techScore }],
        stage2Interviewers: ['People, Culture & Change Manager', 'Business Head'],
        stage2Criteria: [{ criterion: 'Virtual Competency & Citadel Culture Alignment', weightPercent: 100, score: compScore }],
      }),
    [techScore, compScore]
  );

  const preOnboardingGate = useMemo(() => canActivateEmployeeFromPreOnboarding(preSteps), [preSteps]);

  const roleSimResult = useMemo(
    () =>
      evaluateWorkbookPermission({
        actorRole: simRole,
        action: simAction,
        actorEntityId: 'entity-csog',
        targetEntityId: simSameScope ? 'entity-csog' : 'entity-holdings',
        actorDepartmentId: 'dept-cgcc-ict',
        targetDepartmentId: simSameScope ? 'dept-cgcc-ict' : 'dept-cgcc-fin',
        actorEmployeeId: 'emp-4',
        targetEmployeeId: simSameScope ? 'emp-4' : 'emp-1',
      }),
    [simRole, simAction, simSameScope]
  );

  const filteredDepartments = useMemo(() => {
    const q = deptSearch.trim().toLowerCase();
    return WORKBOOK_DEPARTMENTS.filter((d) => {
      if (selectedEntityFilter !== 'ALL' && d.entityShortCode !== selectedEntityFilter) return false;
      if (!q) return true;
      return (
        d.departmentName.toLowerCase().includes(q) ||
        d.departmentHeadTitle.toLowerCase().includes(q) ||
        (d.headEmail || '').toLowerCase().includes(q) ||
        d.entityShortCode.toLowerCase().includes(q)
      );
    });
  }, [selectedEntityFilter, deptSearch]);

  const handleSubmitProfileChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    if (!selfEmployee) {
      setBanner({ type: 'error', text: 'No employee profile loaded.' });
      return;
    }
    setSubmittingChange(true);
    try {
      const created = createProfileChangeRequest({
        employee: selfEmployee,
        actorRole: actorWorkbookRole,
        actorName: currentUser.name,
        proposedChanges: { [selectedFieldKey]: proposedValue.trim() },
        reason: changeReason,
      });
      const persisted = await governanceRepository.createProfileChangeRequest(created);
      setChangeRequests((prev) => [persisted, ...prev]);

      if (persisted.status === 'APPROVED') {
        const patched = applyApprovedChangeRequest(selfEmployee, persisted);
        const saved = await employeeRepository.update(selfEmployee.id, patched);
        setEmployees((prev) => prev.map((emp) => (emp.id === saved.id ? saved : emp)));
      }

      setProposedValue('');
      setChangeReason('');
      setBanner({
        type: 'success',
        text:
          persisted.status === 'PENDING_HR_APPROVAL'
            ? 'Profile change request submitted and queued for mandatory HR approval.'
            : 'HR update applied directly to the employee master record.',
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to submit change request.' });
    } finally {
      setSubmittingChange(false);
    }
  };

  const handleReviewChange = async (req: ProfileChangeRequest, decision: 'APPROVED' | 'REJECTED') => {
    setBanner(null);
    try {
      const reviewed = reviewProfileChangeRequest({
        request: req,
        reviewerRole: actorWorkbookRole,
        reviewerName: currentUser.name,
        decision,
        comments: rejectComments[req.id],
      });
      const persisted = await governanceRepository.reviewProfileChangeRequest(
        req.id,
        decision,
        rejectComments[req.id],
        reviewed
      );
      setChangeRequests((prev) => prev.map((item) => (item.id === req.id ? persisted : item)));

      if (decision === 'APPROVED') {
        const targetEmp = employees.find((e) => String(e.id) === String(req.employeeId));
        if (targetEmp) {
          if (isLaravelApiConfigured()) {
            const refreshed = await employeeRepository.getById(targetEmp.id).catch(() => null);
            if (refreshed) {
              setEmployees((prev) => prev.map((emp) => (String(emp.id) === String(refreshed.id) ? refreshed : emp)));
            }
          } else {
            const patched = applyApprovedChangeRequest(targetEmp, persisted);
            const saved = await employeeRepository.update(targetEmp.id, patched);
            setEmployees((prev) => prev.map((emp) => (String(emp.id) === String(saved.id) ? saved : emp)));
          }
        }
      }
      setBanner({
        type: 'success',
        text:
          decision === 'APPROVED'
            ? `Approved and committed bio-data change for ${req.employeeName}.`
            : `Rejected profile change request for ${req.employeeName}.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to process review decision.' });
    }
  };

  const handleExecuteLifecycle = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const target = employees.find((emp) => emp.id === lifecycleEmpId);
    if (!target) return;

    setSubmittingLifecycle(true);
    try {
      const changes: Record<string, string> = {};
      if (lifecycleType === 'PROMOTION' && lifecycleDetail.trim()) {
        const promotedRole = lifecycleDetail.trim();
        changes.newRole = promotedRole;
        changes.jobTitle = promotedRole;
      } else if (lifecycleType === 'TRANSFER' && lifecycleDetail.includes('|')) {
        const [ent, dept] = lifecycleDetail.split('|').map((s) => s.trim());
        changes.newEntity = ent;
        changes.entityName = ent;
        changes.newDepartment = dept;
        changes.departmentName = dept;
      }

      const draft = createLifecycleEvent({
        eventType: lifecycleType,
        employee: target,
        trigger: lifecycleTrigger,
        effectiveDate: new Date().toISOString().split('T')[0],
        changes,
      });

      if (isHrAdmin) {
        const applied = applyApprovedLifecycleEvent(target, draft, actorWorkbookRole, currentUser.name);
        const createdEvt = await governanceRepository.createLifecycleEvent(applied.event);
        const approvedEvt =
          createdEvt.status === 'APPLIED' || createdEvt.status === 'APPROVED'
            ? createdEvt
            : await governanceRepository.approveLifecycleEvent(createdEvt.id, applied.event);
        if (isLaravelApiConfigured()) {
          const refreshed = await employeeRepository.getById(target.id).catch(() => null);
          if (refreshed) {
            setEmployees((prev) => prev.map((emp) => (String(emp.id) === String(refreshed.id) ? refreshed : emp)));
          }
        } else {
          const saved = await employeeRepository.update(target.id, applied.employee);
          setEmployees((prev) => prev.map((emp) => (String(emp.id) === String(saved.id) ? saved : emp)));
        }
        setLifecycleEvents((prev) => [approvedEvt, ...prev]);
        setBanner({
          type: 'success',
          text: `${LIFECYCLE_LABELS[lifecycleType]} approved and applied to ${target.fullName}.`,
        });
      } else {
        const createdEvt = await governanceRepository.createLifecycleEvent(draft);
        setLifecycleEvents((prev) => [createdEvt, ...prev]);
        setBanner({
          type: 'success',
          text: `${LIFECYCLE_LABELS[lifecycleType]} request submitted for HR approval.`,
        });
      }
      setLifecycleDetail('');
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to execute lifecycle event.' });
    } finally {
      setSubmittingLifecycle(false);
    }
  };

  const handleDownloadCsvReport = () => {
    const csv = exportReportToCsv(generatedReport);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${generatedReport.reportId.toLowerCase()}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const pendingApprovalsCount = changeRequests.filter((r) => r.status === 'PENDING_HR_APPROVAL').length;
  const selfCompleteness = selfEmployee ? evaluateEmployeeCompleteness(selfEmployee) : null;
  const currentStageSpec =
    WORKBOOK_RECRUITMENT_STAGES.find((s) => s.code === recCase.currentStage) || WORKBOOK_RECRUITMENT_STAGES[0];
  const stageAdvanceCheck = canAdvanceRecruitmentStage(
    {
      ...recCase,
      interviewStage1Passed: interviewEval.stage1TechnicalPhysical.passed,
      interviewStage2Passed: interviewEval.stage2CompetencyVirtual.passed,
    },
    actorWorkbookRole
  );
  const preCompletedCount = preSteps.filter(
    (s) => s.candidateActionCompleted && s.hrActionCompleted && s.documentSigned && s.hrApproved
  ).length;
  const openDecisionsCount = WORKBOOK_AMBIGUITIES_REGISTER.filter((f) => f.needsUserDecision).length;

  // Radial completeness ring math
  const scorePct = selfCompleteness?.percentComplete ?? 0;
  const ringR = 20;
  const ringC = 2 * Math.PI * ringR;
  const ringOffset = ringC - (scorePct / 100) * ringC;

  return (
    <div className="space-y-6 text-slate-900" data-testid="workbook-hub-view">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#174EA6] mb-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Governance &amp; Master Data Control</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            HR Governance &amp; Master Data Approvals
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            Manage employee bio-data approval gates, lifecycle status transitions, entity reporting chains, and pre-launch compliance audits.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs self-start sm:self-auto shrink-0">
          <span className="w-2 h-2 rounded-full bg-[#174EA6]" />
          <span className="font-semibold text-slate-900">{WORKBOOK_ROLE_SPECS[actorWorkbookRole].label}</span>
          <span className="text-slate-300">·</span>
          <span className="text-slate-500">
            {WORKBOOK_ROLE_SPECS[actorWorkbookRole].scope.replace(/_/g, ' ')}
          </span>
        </div>
      </div>

      {/* Unified Governance Telemetry Strip */}
      <div className="bg-white rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 overflow-hidden">
        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Pending HR Approvals
            </span>
            <ClipboardCheck
              className={`w-4 h-4 shrink-0 ${pendingApprovalsCount > 0 ? 'text-amber-600' : 'text-slate-400'}`}
            />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums mt-1.5" data-testid="pending-change-count">
            {pendingApprovalsCount} Request{pendingApprovalsCount === 1 ? '' : 's'}
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {pendingApprovalsCount > 0 ? 'Awaiting HR sign-off' : 'Approval queue clear'}
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Org Structure
            </span>
            <Building2 className="w-4 h-4 text-[#174EA6] shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {WORKBOOK_ENTITIES.length} Entities · {WORKBOOK_DEPARTMENTS.length} Depts
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">CGCC, CSOG &amp; Citadel Holdings</p>
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Master Data Guard
            </span>
            <Lock className="w-4 h-4 text-[#174EA6] shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {EMPLOYEE_MASTER_FIELDS.length} Fields
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {employeeEditableFields.length} self-service · {hrOnlyFields.length} HR locked
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Target V1 Launch
            </span>
            <ShieldAlert className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {WORKBOOK_PROJECT_SCOPE.targetLaunchDate}
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {openDecisionsCount} open HR policy decision{openDecisionsCount === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          role={banner.type === 'error' ? 'alert' : 'status'}
          data-testid="workbook-hub-banner"
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-[#EFF6FF] border-blue-200 text-[#0B1F3A]'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#174EA6]" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0 text-rose-600" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-current opacity-70 hover:opacity-100 text-[11px] font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Reusable Chevron Stepper Navigation Tabs */}
      {(() => {
        const governanceTabs: Array<{ id: HubTab; title: string; badge?: number; testId: string }> = isRegularEmployee
          ? [
              { id: 'approvals', title: 'My Bio-Data & Lifecycle', badge: pendingApprovalsCount, testId: 'gov-tab-approvals' },
              { id: 'org', title: 'Org & Reporting Structure', badge: WORKBOOK_DEPARTMENTS.length, testId: 'gov-tab-org' },
            ]
          : [
              { id: 'approvals', title: 'Master Data & Lifecycle', badge: pendingApprovalsCount, testId: 'gov-tab-approvals' },
              { id: 'org', title: 'Org & Role Governance', badge: WORKBOOK_DEPARTMENTS.length, testId: 'gov-tab-org' },
              { id: 'recruitment', title: '10-Stage Hiring Gate', testId: 'gov-tab-recruitment' },
              { id: 'migration', title: 'Migration & Reports', testId: 'gov-tab-migration' },
              { id: 'readiness', title: 'V1 Readiness & Audit', badge: openDecisionsCount, testId: 'gov-tab-readiness' },
            ];
        const activeIndex = Math.max(
          1,
          governanceTabs.findIndex((t) => t.id === activeTab) + 1
        );
        return (
          <ChevronStepper
            variant="tabs"
            asTabList
            ariaLabel="Governance Hub Sections"
            steps={governanceTabs}
            currentStep={activeIndex}
            onStepClick={(stepNumber) => {
              const target = governanceTabs[stepNumber - 1];
              if (target) setActiveTab(target.id);
            }}
          />
        );
      })()}

      {/* =========================================================================
          TAB 1: MASTER DATA APPROVALS & LIFECYCLE
         ========================================================================= */}
      {activeTab === 'approvals' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left 7 Cols: Employee Bio-Data Change Request & Approval Queue */}
          <section className="xl:col-span-7 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900">
                  Employee Bio-Data Update Gate
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  Staff can propose edits to the {employeeEditableFields.length} approved self-service fields; HR approval is required before live records commit.
                </p>
              </div>
              {selfCompleteness && (
                <div className="flex items-center gap-2.5 shrink-0 pl-2">
                  <div className="relative w-12 h-12 flex items-center justify-center">
                    <svg className="w-12 h-12 -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
                      <circle cx="24" cy="24" r={ringR} fill="none" stroke="#E2E8F0" strokeWidth="4" />
                      <circle
                        cx="24"
                        cy="24"
                        r={ringR}
                        fill="none"
                        stroke="#174EA6"
                        strokeWidth="4"
                        strokeLinecap="round"
                        strokeDasharray={ringC}
                        strokeDashoffset={ringOffset}
                      />
                    </svg>
                    <span className="absolute text-[10px] font-bold text-slate-900 tabular-nums">
                      {selfCompleteness.percentComplete}%
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                      Profile Score
                    </span>
                    <span className="text-xs font-bold text-[#174EA6] tabular-nums">
                      {selfCompleteness.completedCount}/{selfCompleteness.totalFields} fields
                    </span>
                  </div>
                </div>
              )}
            </div>

            <form onSubmit={handleSubmitProfileChange} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="gov-field-select" className="block font-semibold text-slate-700 mb-1.5">
                    Field to Update
                  </label>
                  <select
                    id="gov-field-select"
                    value={selectedFieldKey}
                    onChange={(e) => setSelectedFieldKey(e.target.value)}
                    data-testid="profile-change-field-select"
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  >
                    <optgroup label="Employee-Editable (Requires HR Approval — 11 Fields)">
                      {employeeEditableFields.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label} ({f.priority})
                        </option>
                      ))}
                    </optgroup>
                    {!isRegularEmployee && (
                      <optgroup label="HR / Super Admin Only (Locked for Staff — 13 Fields)">
                        {hrOnlyFields.map((f) => (
                          <option key={f.key} value={f.key}>
                            {f.label} [HR Only]
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor="gov-new-value" className="block font-semibold text-slate-700 mb-1.5">
                    Proposed New Value <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="gov-new-value"
                    type="text"
                    required
                    value={proposedValue}
                    onChange={(e) => setProposedValue(e.target.value)}
                    data-testid="profile-change-value-input"
                    placeholder="Enter updated value (no PINs or passwords)"
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>
              </div>

              {/* Live Before -> After Diff Preview */}
              {(proposedValue.trim() || currentFieldValue) && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-slate-500">{selectedFieldMeta?.label || selectedFieldKey}:</span>
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-500 line-through">
                      {currentFieldValue || 'Not recorded'}
                    </span>
                    <ArrowRight className="w-3 h-3 text-slate-400" />
                    <span className="px-2 py-0.5 rounded bg-[#EFF6FF] border border-[#BFDBFE] text-[#174EA6] font-semibold">
                      {proposedValue.trim() || 'Awaiting value'}
                    </span>
                  </div>
                  <span className="text-[10px] font-semibold text-slate-500">
                    {selectedFieldMeta?.editPolicy === 'HR_SUPER_ADMIN_ONLY' ? 'HR Admin Only' : 'HR Approval Gate'}
                  </span>
                </div>
              )}

              <div>
                <label htmlFor="gov-change-reason" className="block font-semibold text-slate-700 mb-1.5">
                  Reason / Supporting Note <span className="text-rose-500">*</span>
                </label>
                <input
                  id="gov-change-reason"
                  type="text"
                  required
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  data-testid="profile-change-reason-input"
                  placeholder="e.g. Updated personal mobile number or residential address"
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                  <span>Protected by credential-leak scanning across all 24 sensitive fields.</span>
                </span>
                <button
                  type="submit"
                  disabled={submittingChange}
                  data-testid="profile-change-submit-btn"
                  className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-50 text-white font-semibold cursor-pointer transition-colors shrink-0 whitespace-nowrap"
                >
                  {submittingChange
                    ? 'Saving…'
                    : isHrAdmin
                      ? 'Apply HR Update'
                      : 'Submit for HR Approval'}
                </button>
              </div>
            </form>

            {/* Approval Queue */}
            <div className="px-5 py-4 border-t border-slate-200 bg-slate-50/40 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Profile Change Approval Queue ({changeRequests.length})
                </h3>
                {pendingApprovalsCount > 0 && (
                  <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                    {pendingApprovalsCount} pending review
                  </span>
                )}
              </div>

              {changeRequests.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 bg-white p-5 text-center">
                  <p className="text-xs font-medium text-slate-700">No profile change requests in queue</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Submitted employee edits appear here for side-by-side diff review and HR sign-off.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                  {changeRequests.map((req) => {
                    const statusBadge = formatChangeStatus(req.status);
                    return (
                      <div
                        key={req.id}
                        data-testid={`change-request-${req.id}`}
                        className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{req.employeeName}</span>
                            <span className="font-mono text-[11px] text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                              {req.employeeStaffId}
                            </span>
                          </div>
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${statusBadge.badgeClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                            {statusBadge.label}
                          </span>
                        </div>

                        <div className="space-y-1.5 rounded-lg bg-slate-50 p-2.5 border border-slate-100 text-[11px]">
                          {Object.entries(req.proposedChanges).map(([k, v]) => (
                            <div key={k} className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-slate-700 capitalize">{k}:</span>
                              <span className="line-through text-slate-400">{req.previousValues[k] || '(empty)'}</span>
                              <ArrowRight className="w-3 h-3 text-slate-400" />
                              <span className="font-semibold text-[#174EA6]">{v}</span>
                            </div>
                          ))}
                          <p className="text-slate-500 pt-0.5">Reason: {req.reason}</p>
                        </div>

                        {isHrAdmin &&
                          req.status === 'PENDING_HR_APPROVAL' &&
                          (!selfEmployee || String(req.employeeId) !== String(selfEmployee.id)) && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <input
                                type="text"
                                value={rejectComments[req.id] || ''}
                                onChange={(e) =>
                                  setRejectComments((prev) => ({ ...prev, [req.id]: e.target.value }))
                                }
                                placeholder="Reviewer note (required if rejecting)"
                                className="flex-1 min-w-[160px] h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-[11px] focus:outline-none focus:border-[#174EA6]"
                              />
                              <button
                                type="button"
                                data-testid="approve-change-btn"
                                onClick={() => void handleReviewChange(req, 'APPROVED')}
                                className="h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-[11px] cursor-pointer transition-colors"
                              >
                                Approve &amp; Commit
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReviewChange(req, 'REJECTED')}
                                className="h-8 px-3 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-semibold text-[11px] cursor-pointer transition-colors"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Right 5 Cols: Employee Lifecycle Engine (HR/Supervisors) or Personal Employment Status (Employees) */}
          <section className="xl:col-span-5 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-100">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-[#174EA6]" />
                <span>{canInitiateLifecycle ? 'Employee Lifecycle Transitions' : 'My Employment & Lifecycle Status'}</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                {canInitiateLifecycle
                  ? 'Process confirmations (unlocks full leave eligibility), promotions, entity/department transfers, and suspensions.'
                  : 'Your current employment placement, confirmation status, and HR-recorded lifecycle milestones.'}
              </p>
            </div>

            {canInitiateLifecycle ? (
            <form onSubmit={handleExecuteLifecycle} className="p-5 space-y-4 text-xs">
              <div>
                <label htmlFor="lc-emp" className="block font-semibold text-slate-700 mb-1.5">
                  Staff Member
                </label>
                <select
                  id="lc-emp"
                  value={lifecycleEmpId}
                  onChange={(e) => setLifecycleEmpId(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                >
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.fullName} ({emp.staffId}) — {emp.status}
                    </option>
                  ))}
                </select>
              </div>

              {/* Visual Event Type Selector */}
              <div>
                <label htmlFor="lc-type" className="block font-semibold text-slate-700 mb-1.5">
                  Lifecycle Event
                </label>
                <select
                  id="lc-type"
                  value={lifecycleType}
                  onChange={(e) => setLifecycleType(e.target.value as LifecycleEventType)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                >
                  <option value="CONFIRMATION">Confirmation (Permanent Status)</option>
                  <option value="PROMOTION">Promotion / New Title</option>
                  <option value="TRANSFER">Entity / Department Transfer</option>
                  <option value="SUSPENSION">Disciplinary Suspension</option>
                </select>
              </div>

              {(lifecycleType === 'PROMOTION' || lifecycleType === 'TRANSFER') && (
                <div>
                  <label htmlFor="lc-detail" className="block font-semibold text-slate-700 mb-1.5">
                    {lifecycleType === 'PROMOTION'
                      ? 'New Job Title'
                      : 'Target Entity | Department (e.g. CSOG | Admin & Operations)'}
                  </label>
                  <input
                    id="lc-detail"
                    type="text"
                    value={lifecycleDetail}
                    onChange={(e) => setLifecycleDetail(e.target.value)}
                    placeholder={
                      lifecycleType === 'PROMOTION' ? 'Senior Operations Lead' : 'CSOG | Admin & Operations'
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>
              )}

              <div>
                <label htmlFor="lc-trigger" className="block font-semibold text-slate-700 mb-1.5">
                  Trigger / Justification
                </label>
                <input
                  id="lc-trigger"
                  type="text"
                  value={lifecycleTrigger}
                  onChange={(e) => setLifecycleTrigger(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                />
              </div>

              <button
                type="submit"
                disabled={submittingLifecycle || employees.length === 0}
                className="w-full h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-50 text-white font-semibold cursor-pointer transition-colors"
              >
                {submittingLifecycle
                  ? 'Processing…'
                  : isHrAdmin
                    ? 'Approve & Apply Lifecycle Event'
                    : 'Submit Lifecycle Request'}
              </button>
            </form>
            ) : (
              <div className="p-5 space-y-3 text-xs">
                <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Staff ID</dt>
                    <dd className="font-mono font-semibold text-slate-900 mt-0.5">{selfEmployee?.staffId || currentUser.staffId || 'Assigned'}</dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Employment Status</dt>
                    <dd className="font-semibold text-[#174EA6] mt-0.5">{selfEmployee?.status || 'Active'}</dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Entity</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">{selfEmployee?.entityName || currentUser.entityName || 'Citadel'}</dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Department</dt>
                    <dd className="font-medium text-slate-900 mt-0.5">{selfEmployee?.departmentName || currentUser.departmentName || 'General'}</dd>
                  </div>
                </dl>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Confirmations, promotions, and entity transfers are initiated by your Line Manager or PCCM (HR) and appear below once recorded.
                </p>
              </div>
            )}

            <div className="px-5 py-4 border-t border-slate-200 bg-slate-50/40 space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Recent Lifecycle Log ({lifecycleEvents.length})
              </h3>
              {lifecycleEvents.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 bg-white p-4 text-center text-xs text-slate-500">
                  No lifecycle transactions recorded yet.
                </div>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {lifecycleEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-xl bg-white border border-slate-200 text-xs flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          {LIFECYCLE_LABELS[ev.eventType] || ev.eventType} · {ev.employeeName}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {ev.trigger} · Effective {ev.effectiveDate}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] font-semibold text-[10px] shrink-0">
                        {ev.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* =========================================================================
          TAB 2: ORG STRUCTURE & ROLE GOVERNANCE
         ========================================================================= */}
      {activeTab === 'org' && (
        <div className="space-y-5">
          {/* 3 Entities & Business Heads */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {WORKBOOK_ENTITIES.map((ent) => {
              const deptCount = WORKBOOK_DEPARTMENTS.filter((d) => d.entityShortCode === ent.shortCode).length;
              const isSelected = selectedEntityFilter === ent.shortCode;
              return (
                <button
                  key={ent.id}
                  type="button"
                  onClick={() => setSelectedEntityFilter(isSelected ? 'ALL' : ent.shortCode)}
                  className={`text-left bg-white rounded-xl border p-5 transition-colors cursor-pointer space-y-3 ${
                    isSelected
                      ? 'border-[#174EA6] ring-1 ring-[#174EA6]/20'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-bold text-[#174EA6] bg-[#EFF6FF] border border-[#BFDBFE] px-2 py-0.5 rounded">
                      {ent.shortCode}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                      {deptCount} department{deptCount === 1 ? '' : 's'}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">{ent.name}</h3>
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                      GEC Business Heads
                    </span>
                    <ul className="text-xs text-slate-700 space-y-1">
                      {ent.businessHeads.map((bh) => (
                        <li key={bh} className="flex items-center gap-2">
                          <Building2 className="w-3.5 h-3.5 text-[#174EA6] shrink-0" />
                          <span>{bh}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Single-DOM Responsive 15 Departments & Reporting Chain Directory */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Department &amp; GEC Shared Services Directory
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Showing {filteredDepartments.length} of {WORKBOOK_DEPARTMENTS.length} departments with verified reporting chains.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={deptSearch}
                    onChange={(e) => setDeptSearch(e.target.value)}
                    placeholder="Filter department or lead…"
                    className="h-8 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-800 bg-white focus:outline-none focus:border-[#174EA6] w-48"
                  />
                </div>
                <select
                  aria-label="Filter departments by entity"
                  value={selectedEntityFilter}
                  onChange={(e) => setSelectedEntityFilter(e.target.value)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 bg-white focus:outline-none focus:border-[#174EA6]"
                >
                  <option value="ALL">All 3 Entities (15)</option>
                  <option value="CGCC">CGCC (8)</option>
                  <option value="CSOG">Citadel School of Government (2)</option>
                  <option value="HOLDINGS">Citadel Holdings (5)</option>
                </select>
              </div>
            </div>

            <div className="hidden md:grid md:grid-cols-12 gap-3 px-5 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="md:col-span-1">Entity</div>
              <div className="md:col-span-3">Department</div>
              <div className="md:col-span-2">Lead Title</div>
              <div className="md:col-span-2">Contact Email</div>
              <div className="md:col-span-3">Reporting Chain</div>
              <div className="md:col-span-1 text-right">Type</div>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredDepartments.map((dept) => (
                <div
                  key={dept.id}
                  className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 px-5 py-3 items-center hover:bg-slate-50/70 transition-colors text-xs"
                >
                  <div className="md:col-span-1 font-mono font-semibold text-slate-600">
                    {dept.entityShortCode}
                  </div>
                  <div className="md:col-span-3 font-semibold text-slate-900">
                    {dept.departmentName}
                  </div>
                  <div className="md:col-span-2 text-slate-600">{dept.departmentHeadTitle}</div>
                  <div className="md:col-span-2 font-mono text-[11px] break-all">
                    {dept.headEmail ? (
                      <span className="text-slate-700">{dept.headEmail}</span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-sans font-semibold text-[10px]">
                        TBD
                      </span>
                    )}
                  </div>
                  <div className="md:col-span-3 text-[11px] text-slate-500">
                    {getReportingChainForDepartment(dept.id).join(' → ')}
                  </div>
                  <div className="md:col-span-1 md:text-right">
                    {dept.isGecSharedService ? (
                      <span className="inline-flex px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] font-semibold text-[10px]">
                        GEC Shared
                      </span>
                    ) : (
                      <span className="text-slate-400 text-[11px]">Unit</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Interactive Role & Approval-Gate Simulator */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-[#174EA6]" />
                  <span>Interactive Role &amp; Approval-Gate Evaluator</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Test how Citadel&apos;s 5 governance roles behave inside or outside their assigned entity and department scope.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1.5">Actor Role</label>
                <select
                  value={simRole}
                  onChange={(e) => setSimRole(e.target.value as WorkbookRole)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-medium text-slate-900 focus:outline-none focus:border-[#174EA6]"
                >
                  {Object.values(WORKBOOK_ROLE_SPECS).map((spec) => (
                    <option key={spec.role} value={spec.role}>
                      {spec.label} ({spec.scope.replace(/_/g, ' ')})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1.5">Requested Action</label>
                <select
                  value={simAction}
                  onChange={(e) => setSimAction(e.target.value as GovernanceAction)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-medium text-slate-900 focus:outline-none focus:border-[#174EA6]"
                >
                  <option value="EDIT_ANY_MODULE">Edit Any Platform Module</option>
                  <option value="EDIT_ENTITY_UNIT">Create / Edit Own Business Unit</option>
                  <option value="EDIT_TEAM_PERFORMANCE">Create / Edit Team Performance</option>
                  <option value="UPLOAD_OWN_PROFILE_OR_DOCS">Upload Own Bio-Data / CV / Certs</option>
                  <option value="EDIT_TECHNICAL_BACKEND">Edit Technical / Backend Config</option>
                </select>
              </div>
              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 h-9 px-3 rounded-lg bg-slate-50 border border-slate-200 w-full cursor-pointer font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={simSameScope}
                    onChange={(e) => setSimSameScope(e.target.checked)}
                    className="rounded border-slate-300 text-[#174EA6]"
                  />
                  <span>Target within actor&apos;s own scope</span>
                </label>
              </div>
            </div>

            <div
              className={`p-4 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-3 ${
                roleSimResult.allowed
                  ? roleSimResult.requiresApproval
                    ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                    : 'bg-blue-50/70 border-blue-200 text-[#0B1F3A]'
                  : 'bg-rose-50/70 border-rose-200 text-rose-900'
              }`}
            >
              <div>
                <div className="font-bold tracking-wide uppercase text-[11px]">
                  {roleSimResult.allowed
                    ? roleSimResult.requiresApproval
                      ? 'Allowed With Mandatory Approval'
                      : 'Allowed Directly'
                    : 'Denied (HTTP 403)'}
                </div>
                <p className="mt-1 opacity-90">{roleSimResult.reason}</p>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-white/80 border border-current/20 font-semibold text-[11px]">
                {simSameScope ? 'In-Scope' : 'Cross-Scope'}
              </span>
            </div>
          </section>
        </div>
      )}

      {/* =========================================================================
          TAB 3: 10-STAGE RECRUITMENT, ASSESSMENTS, INTERVIEWS & PRE-ONBOARDING
         ========================================================================= */}
      {activeTab === 'recruitment' && (
        <div className="space-y-5">
          {/* 10-Stage Recruitment State Machine */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-[#174EA6]" />
                  <span>10-Stage Recruitment State Machine · {recCase.jobTitle}</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Active Gate: <strong className="text-slate-900">Step {currentStageSpec.step} — {currentStageSpec.name}</strong> · Performer: {currentStageSpec.performer} · Approval: {currentStageSpec.approvalNeeded}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {currentStageSpec.approvalNeeded !== 'No' && !recCase.approvalsGranted[currentStageSpec.code] && (
                  <button
                    type="button"
                    data-testid="rec-grant-approval-btn"
                    onClick={() =>
                      setRecCase((prev) => ({
                        ...prev,
                        approvalsGranted: {
                          ...prev.approvalsGranted,
                          [currentStageSpec.code]: {
                            approver: currentUser.name,
                            approvedAt: new Date().toISOString(),
                          },
                        },
                      }))
                    }
                    className="h-8 px-3 rounded-lg bg-white hover:bg-slate-50 text-[#174EA6] border border-[#BFDBFE] font-semibold cursor-pointer transition-colors"
                  >
                    Grant Stage Approval
                  </button>
                )}
                <button
                  type="button"
                  data-testid="rec-advance-stage-btn"
                  disabled={!stageAdvanceCheck.allowed}
                  onClick={() => {
                    try {
                      const next = advanceRecruitmentStage(
                        {
                          ...recCase,
                          interviewStage1Passed: interviewEval.stage1TechnicalPhysical.passed,
                          interviewStage2Passed: interviewEval.stage2CompetencyVirtual.passed,
                        },
                        actorWorkbookRole
                      );
                      setRecCase(next);
                      setBanner({
                        type: 'success',
                        text: `Advanced recruitment case to ${next.currentStage.replace(/_/g, ' ')}.`,
                      });
                    } catch (err: any) {
                      setBanner({ type: 'error', text: err?.message });
                    }
                  }}
                  className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold cursor-pointer disabled:opacity-40 transition-colors"
                >
                  Advance to Next Stage
                </button>
              </div>
            </div>

            {!stageAdvanceCheck.allowed && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                {stageAdvanceCheck.errors.join(' ')}
              </div>
            )}

            {/* 10-Stage Visual Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-[11px]">
              {WORKBOOK_RECRUITMENT_STAGES.map((st) => {
                const isActive = st.code === recCase.currentStage;
                const isDone = st.step < currentStageSpec.step;
                return (
                  <div
                    key={st.code}
                    className={`p-3 rounded-xl border transition-colors ${
                      isActive
                        ? 'bg-[#174EA6] text-white border-[#174EA6]'
                        : isDone
                          ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                          : 'bg-slate-50/70 text-slate-600 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[10px] opacity-80">
                      <span>STEP {st.step}</span>
                      {isDone && <Check className="w-3 h-3 stroke-[2.5]" />}
                    </div>
                    <div className="font-semibold mt-1 leading-snug">{st.name}</div>
                    <div className="text-[10px] mt-1.5 opacity-80">Approval: {st.approvalNeeded}</div>
                  </div>
                );
              })}
            </div>

            {recCase.notificationsSent.length > 0 && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-semibold text-slate-900">Automated Candidate Notifications Triggered</div>
                {recCase.notificationsSent.map((n, i) => (
                  <div key={i} className="text-slate-600">
                    • <strong className="text-slate-800">{n.stage.replace(/_/g, ' ')}</strong>: {n.message}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Assessment, Two-Stage Interview & Pre-Onboarding Gate */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Assessment */}
            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3.5 text-xs flex flex-col justify-between">
              <div className="space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Applicant Assessment</h3>
                  <p className="text-slate-500 mt-0.5">{assessment.candidateName} · {assessment.jobRole}</p>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 font-medium">Weighted Score</span>
                    <span className="font-mono text-base font-bold text-[#174EA6] tabular-nums">
                      {assessment.weightedScorePercent}%
                    </span>
                  </div>
                  <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#174EA6] rounded-full"
                      style={{ width: `${Math.min(100, assessment.weightedScorePercent)}%` }}
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">{assessment.aiDraftSummary}</p>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                <span className="font-semibold text-slate-800">
                  HR Decision: <span className="text-[#174EA6]">{assessment.hrFinalDecision}</span>
                </span>
                {isHrAdmin && (
                  <button
                    type="button"
                    onClick={() =>
                      setAssessment((prev) =>
                        recordHrAssessmentDecision(prev, actorWorkbookRole, currentUser.name, 'PASSED')
                      )
                    }
                    className="h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold cursor-pointer transition-colors"
                  >
                    HR Pass
                  </button>
                )}
              </div>
            </section>

            {/* Two-Stage Interview Scorecard */}
            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3.5 text-xs flex flex-col justify-between">
              <div className="space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Two-Stage Interview Scorecard</h3>
                  <p className="text-slate-500 mt-0.5">Physical technical panel + virtual competency board.</p>
                </div>
                <div className="space-y-3">
                  <label className="block">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-slate-700">Stage 1: Technical (Physical)</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">{techScore.toFixed(1)} / 5.0</span>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      step={0.1}
                      value={techScore}
                      onChange={(e) => setTechScore(Number(e.target.value))}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 font-mono focus:outline-none focus:border-[#174EA6]"
                    />
                  </label>
                  <label className="block">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-slate-700">Stage 2: Competency (Virtual)</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">{compScore.toFixed(1)} / 5.0</span>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      step={0.1}
                      value={compScore}
                      onChange={(e) => setCompScore(Number(e.target.value))}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 font-mono focus:outline-none focus:border-[#174EA6]"
                    />
                  </label>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                <span className="text-slate-600">
                  Combined: <strong className="font-mono text-slate-900">{interviewEval.overallScore.toFixed(2)} / 5.0</strong>
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                    interviewEval.readyForFinalSelection
                      ? 'bg-[#EFF6FF] text-[#174EA6] border-blue-200'
                      : 'bg-rose-50 text-rose-700 border-rose-200'
                  }`}
                >
                  {interviewEval.readyForFinalSelection ? 'Ready for Offer' : 'Blocked'}
                </span>
              </div>
            </section>

            {/* Pre-Onboarding Activation Gate */}
            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3.5 text-xs flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Pre-Onboarding Gate</h3>
                    <p className="text-slate-500 mt-0.5">All clearances required before activation.</p>
                  </div>
                  <span className="text-[11px] font-semibold tabular-nums text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full">
                    {preCompletedCount}/{preSteps.length}
                  </span>
                </div>
                <div className="space-y-2">
                  {preSteps.map((step) => {
                    const done =
                      step.candidateActionCompleted &&
                      step.hrActionCompleted &&
                      step.documentSigned &&
                      step.hrApproved;
                    return (
                      <label
                        key={step.id}
                        className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                          done
                            ? 'bg-blue-50/50 border-blue-200'
                            : 'bg-slate-50/60 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={done}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPreSteps((prev) =>
                              prev.map((s) =>
                                s.id === step.id
                                  ? {
                                      ...s,
                                      candidateActionCompleted: checked,
                                      hrActionCompleted: checked,
                                      documentSigned: checked,
                                      hrApproved: checked,
                                    }
                                  : s
                              )
                            );
                          }}
                          className="mt-0.5 rounded border-slate-300 text-[#174EA6]"
                        />
                        <span className="font-medium text-slate-800">{step.step}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <div
                className={`p-3 rounded-lg font-semibold border ${
                  preOnboardingGate.ready
                    ? 'bg-[#EFF6FF] text-[#174EA6] border-blue-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {preOnboardingGate.ready
                  ? 'All steps signed & approved — ready to activate as Active Employee.'
                  : `${preOnboardingGate.incompleteSteps.length} step(s) pending before activation.`}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB 4: DATA MIGRATION, DOCUMENTS & FILTERABLE REPORTS
         ========================================================================= */}
      {activeTab === 'migration' && (
        <div className="space-y-5">
          {/* Bio-Data CSV Migration Validator */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#174EA6]" />
                  <span>Legacy Bio-Data CSV Migration Validator</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Validates legacy Excel bio-data exports against all 24 mandatory fields, entity-department pairs, duplicates, and credential-leak rules.
                </p>
              </div>
              <label className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer inline-flex items-center gap-1.5 self-start sm:self-auto shrink-0">
                <Upload className="w-3.5 h-3.5 text-[#174EA6]" />
                <span>Upload CSV</span>
                <input
                  type="file"
                  accept=".csv,.txt"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => setMigrationCsv(String(reader.result || ''));
                    reader.readAsText(file);
                  }}
                />
              </label>
            </div>

            <textarea
              rows={4}
              value={migrationCsv}
              onChange={(e) => setMigrationCsv(e.target.value)}
              data-testid="migration-csv-input"
              aria-label="Employee Bio-Data CSV content"
              className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50/50 font-mono text-[11px] text-slate-800 focus:outline-none focus:bg-white focus:border-[#174EA6]"
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs" data-testid="migration-summary">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 block">
                  Total Rows
                </span>
                <span className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5 block">
                  {migrationReport.totalRows}
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#174EA6] block">
                  Valid Rows
                </span>
                <span className="font-mono text-lg font-bold text-[#174EA6] tabular-nums mt-0.5 block">
                  {migrationReport.validRows}
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-rose-50/70 border border-rose-200">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-rose-700 block">
                  Rows Needing Cleaning
                </span>
                <span className="font-mono text-lg font-bold text-rose-700 tabular-nums mt-0.5 block">
                  {migrationReport.invalidRows}
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-800 block">
                  Credential Leaks Blocked
                </span>
                <span className="font-mono text-lg font-bold text-amber-800 tabular-nums mt-0.5 block">
                  {migrationReport.credentialLeakRows.length}
                </span>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              {migrationReport.rows.map((r) => (
                <div
                  key={r.rowNumber}
                  className={`p-3 rounded-xl border ${
                    r.valid ? 'bg-blue-50/40 border-blue-200' : 'bg-rose-50/40 border-rose-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span className="text-slate-900">
                      Row {r.rowNumber}: {r.staffId} — {r.fullName}
                    </span>
                    <span className={r.valid ? 'text-[#174EA6]' : 'text-rose-700'}>
                      {r.valid ? 'Ready to Import' : `${r.errors.length} Error(s)`}
                    </span>
                  </div>
                  {r.errors.length > 0 && (
                    <ul className="mt-1.5 text-[11px] text-rose-800 list-disc pl-4 space-y-0.5">
                      {r.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Filterable Compliance Reports & CSV Export */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Filterable Compliance Reports &amp; CSV Export</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Generate live completeness, headcount, leave, attendance, and hiring exports.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="Select HR report"
                  value={selectedReportId}
                  onChange={(e) => setSelectedReportId(e.target.value as WorkbookReportId)}
                  data-testid="workbook-report-select"
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white font-medium text-slate-800 focus:outline-none focus:border-[#174EA6]"
                >
                  {WORKBOOK_REPORT_SPECS.map((spec) => (
                    <option key={spec.id} value={spec.id}>
                      {spec.title}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter report by entity"
                  value={reportEntityFilter}
                  onChange={(e) => setReportEntityFilter(e.target.value)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white font-medium text-slate-800 focus:outline-none focus:border-[#174EA6]"
                >
                  <option value="all">All Entities</option>
                  <option value="church">CGCC</option>
                  <option value="government">CSOG</option>
                  <option value="holdings">Citadel Holdings</option>
                </select>
                <button
                  type="button"
                  onClick={handleDownloadCsvReport}
                  data-testid="workbook-export-csv-btn"
                  className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[11px] font-semibold uppercase tracking-wider">
                    {generatedReport.columns.map((col) => (
                      <th key={col} className="py-2.5 px-4 whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {generatedReport.rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/70">
                      {generatedReport.columns.map((col) => (
                        <td key={col} className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                          {String(row[col] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Legacy Sources & Platform Safeguards Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">Legacy Data Sources &amp; Document Expiry</h3>
              <div className="divide-y divide-slate-100">
                {WORKBOOK_LEGACY_DATA_SOURCES.map((src) => (
                  <div key={src.id} className="flex items-center justify-between py-2 gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900">{src.sourceName}</span>
                      <span className="ml-2 text-slate-500">
                        ({src.format}
                        {src.approxRecords ? ` · ~${src.approxRecords} records` : ''})
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 font-semibold text-slate-700 text-[10px] shrink-0">
                      Migrate: {src.migrationNeeded}
                    </span>
                  </div>
                ))}
              </div>
              <div className="pt-2 text-[11px] text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-200">
                Sample Expiry Check: Passport expiring in 14 days →{' '}
                <strong className="text-amber-700">
                  {evaluateDocumentExpiry('Passport', '2026-12-10', 30, '2026-11-26').state}
                </strong>{' '}
                ({WORKBOOK_DOCUMENT_POLICIES.length} document policies active).
              </div>
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">Notifications, Microsoft 365 &amp; Security Controls</h3>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Notifications</div>
                  <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
                    {WORKBOOK_NOTIFICATION_RULES.length} Triggers
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">Leave, bio-data, hiring &amp; exit</p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Microsoft 365</div>
                  <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
                    {WORKBOOK_M365_SERVICES.length} Services
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">Entra ID, Exchange, Teams, SharePoint</p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">AI Governance</div>
                  <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
                    {WORKBOOK_AI_GOVERNANCE_RULES.length} Policies
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">Human-in-the-loop required</p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Security Controls</div>
                  <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
                    {WORKBOOK_SECURITY_CONTROLS.length} Active
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">RBAC, masking &amp; audit trail</p>
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB 5: V1 LAUNCH READINESS & AMBIGUITIES REGISTER
         ========================================================================= */}
      {activeTab === 'readiness' && (
        <div className="space-y-5">
          {/* Ambiguities & Contradictions Register */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Workbook Ambiguities, Contradictions &amp; Blank-Sheet Decisions ({WORKBOOK_AMBIGUITIES_REGISTER.length})
                </h3>
              </div>
              <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
                {openDecisionsCount} Open Decisions
              </span>
            </div>

            <div className="space-y-3 text-xs">
              {WORKBOOK_AMBIGUITIES_REGISTER.map((flag) => (
                <div
                  key={flag.id}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      Sheet {flag.sheetNumber} ({flag.sheetName}) · {flag.severity}
                    </span>
                    {flag.needsUserDecision && (
                      <span className="px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-semibold text-[10px]">
                        Needs HR Decision
                      </span>
                    )}
                  </div>
                  <p className="text-slate-600 leading-relaxed">{flag.summary}</p>
                  <p className="text-[#174EA6] font-medium pt-0.5">
                    <strong className="text-slate-900">Implemented Interpretation:</strong>{' '}
                    {flag.chosenInterpretation}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* V1 Priorities & Future Roadmap */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-[#174EA6]" />
                <span>V1 Launch Priorities ({WORKBOOK_PROJECT_SCOPE.targetLaunchDate})</span>
              </h3>
              <div className="space-y-2.5">
                {WORKBOOK_V1_PRIORITIES.map((item) => (
                  <div key={item.id} className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-200 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{item.feature}</span>
                      <span className="px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] font-semibold text-[10px] shrink-0">
                        {item.implementationStatus}
                      </span>
                    </div>
                    <p className="text-slate-600 leading-relaxed">{item.acceptanceCriteria}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[#174EA6]" />
                <span>Future Roadmap (Phase 2 &amp; Beyond)</span>
              </h3>
              <div className="space-y-2.5">
                {WORKBOOK_FUTURE_ROADMAP.map((item) => (
                  <div key={item.id} className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-200 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{item.feature}</span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 font-semibold text-[10px] shrink-0">
                        {item.suggestedPhase}
                      </span>
                    </div>
                    <p className="text-slate-600 leading-relaxed">{item.whyItMatters}</p>
                    <p className="text-[11px] text-slate-500">Dependency: {item.dependency}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
};

export default WorkbookHubView;
