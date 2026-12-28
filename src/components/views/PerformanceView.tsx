import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Award,
  Target,
  CheckCircle2,
  Star,
  Plus,
  Edit2,
  Trash2,
  X,
  Sliders,
  AlertCircle,
  RefreshCw,
  GraduationCap,
  ChevronDown,
  Scale,
  Briefcase,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { isHrOrAdminUser, filterEmployeesForUser } from '../../utils/rbac';
import {
  performanceRepository,
  employeeRepository,
  classificationRepository,
  trainingRepository,
} from '../../services';
import {
  PerformanceReview,
  Kpi,
  Employee,
  ReviewRating,
  JobTitle,
  TrainingCourse,
  TrainingSession,
} from '../../types';

interface ScoringItemState {
  kpiId?: number;
  score: number;
  comment: string;
  weight: number;
  title: string;
  minRating: number;
  maxRating: number;
}

function addDaysIso(baseIso: string, days: number): string {
  const d = new Date(`${baseIso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return baseIso;
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

function reviewStatusMeta(status: string): { label: string; dot: string; text: string; bg: string } {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'Approved',
        dot: 'bg-emerald-500',
        text: 'text-emerald-700',
        bg: 'bg-emerald-50 border-emerald-200/80',
      };
    case 'EVALUATED':
      return {
        label: 'Evaluated',
        dot: 'bg-[#174EA6]',
        text: 'text-[#174EA6]',
        bg: 'bg-[#EFF6FF] border-[#174EA6]/20',
      };
    case 'SUBMITTED':
      return {
        label: 'Submitted',
        dot: 'bg-[#174EA6]',
        text: 'text-[#174EA6]',
        bg: 'bg-[#EFF6FF] border-[#174EA6]/20',
      };
    default:
      return {
        label: 'In Progress',
        dot: 'bg-amber-500',
        text: 'text-amber-700',
        bg: 'bg-amber-50 border-amber-200/80',
      };
  }
}

const WEIGHT_SEGMENT_SHADES = [
  'bg-[#0B1F3A]',
  'bg-[#174EA6]',
  'bg-[#3B82F6]',
  'bg-slate-400',
  'bg-slate-300',
];

const APPRAISAL_PILLARS = [
  {
    code: 'Section A',
    weight: 20,
    tag: 'Foundational',
    title: 'Core Values & Ministry Alignment',
    description:
      'Evaluates spiritual devotion, personal integrity, respect for ministry governance, and Christ-like leadership in service delivery.',
    bullets: [
      'Faith, prayer & spiritual alignment',
      'Integrity, honesty & ethical stewardship',
      'Excellence in ministry operations',
    ],
  },
  {
    code: 'Section B',
    weight: 40,
    tag: 'Core Weight',
    title: 'Functional Deliverables & Job Description KPIs',
    description:
      'Role-specific deliverables extracted directly from the staff member’s official Job Description and agreed cycle KPIs.',
    bullets: [
      'Quality and timeliness of deliverables',
      'Adherence to departmental SOPs & SLAs',
      'Operational problem-solving & proactive execution',
    ],
  },
  {
    code: 'Section C',
    weight: 20,
    tag: 'Behavioral',
    title: 'Leadership, Collaboration & Diligence',
    description:
      'Cross-departmental synergy (CSOG, Holdings, Shared Services), attendance discipline, and responsiveness to leadership directives.',
    bullets: [
      'Biometric punctuality & operating-hour adherence',
      'Interpersonal communication & team morale',
      'Adaptability to organizational change',
    ],
  },
  {
    code: 'Section D',
    weight: 20,
    tag: 'Growth',
    title: 'Personal Growth & Development Plan',
    description:
      'Training needs, professional certifications (CIPM, ICAN, IT credentials), and agreed milestones for the next cycle.',
    bullets: [
      'Agreed skills development goals with manager',
      'Participation in Citadel leadership seminars',
      'Long-term career progression across entities',
    ],
  },
];

export const PerformanceView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();
  const [activeTab, setActiveTab] = useState<'reviews' | 'kpis' | 'training' | 'framework' | 'okrs'>('reviews');
  const [checkinFeedback, setCheckinFeedback] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const todayIso = useMemo(() => new Date().toISOString().split('T')[0], []);
  const currentYear = useMemo(() => new Date().getFullYear(), []);

  // Data state
  const [reviews, setReviews] = useState<PerformanceReview[]>([]);
  const [kpis, setKpis] = useState<Kpi[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [jobTitles, setJobTitles] = useState<JobTitle[]>([]);
  const [trainingCourses, setTrainingCourses] = useState<TrainingCourse[]>([]);
  const [trainingSessions, setTrainingSessions] = useState<TrainingSession[]>([]);
  const [editingCourseId, setEditingCourseId] = useState<number | null>(null);
  const [courseTitle, setCourseTitle] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [courseProvider, setCourseProvider] = useState('');
  const [courseDuration, setCourseDuration] = useState(8);
  const [sessionCourseId, setSessionCourseId] = useState('');
  const [sessionName, setSessionName] = useState('');
  const [sessionStartDate, setSessionStartDate] = useState(todayIso);
  const [sessionEndDate, setSessionEndDate] = useState(todayIso);
  const [sessionDelivery, setSessionDelivery] = useState<'In-Person' | 'Online' | 'Hybrid'>('In-Person');
  const [sessionCapacity, setSessionCapacity] = useState(25);
  const [enrollEmployeeBySession, setEnrollEmployeeBySession] = useState<Record<number, string>>({});
  const [trainingSaving, setTrainingSaving] = useState(false);
  const [kpiRoleFilter, setKpiRoleFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);

  // Modals state
  const [isKpiModalOpen, setIsKpiModalOpen] = useState(false);
  const [isInitiateReviewModalOpen, setIsInitiateReviewModalOpen] = useState(false);
  const [selectedReviewForScoring, setSelectedReviewForScoring] = useState<PerformanceReview | null>(null);

  // KPI Form state
  const [editingKpiId, setEditingKpiId] = useState<number | null>(null);
  const [editingKpiVersion, setEditingKpiVersion] = useState<number | undefined>(undefined);
  const [kpiIndicator, setKpiIndicator] = useState('');
  const [kpiJobTitleId, setKpiJobTitleId] = useState<string>('');
  const [kpiJobRole, setKpiJobRole] = useState('All Roles / General');
  const [kpiMinRating, setKpiMinRating] = useState(1);
  const [kpiMaxRating, setKpiMaxRating] = useState(5);
  const [kpiWeight, setKpiWeight] = useState(25);
  const [confirmDeactivateKpiId, setConfirmDeactivateKpiId] = useState<number | null>(null);

  // Initiate Review Form state
  const [targetEmployeeId, setTargetEmployeeId] = useState('');
  const [targetReviewerId, setTargetReviewerId] = useState('');
  const [reviewPeriodStart, setReviewPeriodStart] = useState(`${currentYear}-01-01`);
  const [reviewPeriodEnd, setReviewPeriodEnd] = useState(`${currentYear}-12-31`);
  const [reviewDueDate, setReviewDueDate] = useState(() => addDaysIso(todayIso, 14));
  const [assignedKpiIds, setAssignedKpiIds] = useState<number[]>([]);
  const [assignedWeights, setAssignedWeights] = useState<Record<number, number>>({});
  const [customGoalTitle, setCustomGoalTitle] = useState('');
  const [customGoalWeight, setCustomGoalWeight] = useState(20);
  const [isApplyingPreset, setIsApplyingPreset] = useState(false);
  const [directoryEmployees, setDirectoryEmployees] = useState<Employee[]>([]);
  const [calibratingReviewId, setCalibratingReviewId] = useState<number | null>(null);
  const [calibrationReason, setCalibrationReason] = useState('');

  // Scoring Form state
  const [scoringRatings, setScoringRatings] = useState<Record<number, ScoringItemState>>({});
  const [scoringReviewerComments, setScoringReviewerComments] = useState('');
  const [isSubmittingScore, setIsSubmittingScore] = useState(false);

  const isHrOrAdmin = isHrOrAdminUser(currentUser);
  const canInitiateAppraisal =
    isHrOrAdmin ||
    currentRole === 'MANAGER' ||
    currentRole === 'DEPARTMENT_HEAD' ||
    currentRole === 'BUSINESS_HEAD';

  const subtreeEmployeeIds = useMemo(() => {
    const allowed = new Set<string>();
    const rootId = currentUser.employeeId ? String(currentUser.employeeId) : '';
    if (!rootId) return allowed;
    const queue = [rootId];
    const visited = new Set<string>([rootId]);
    while (queue.length > 0) {
      const parentId = queue.shift()!;
      for (const emp of employees) {
        const empId = String(emp.id);
        if (emp.managerId && String(emp.managerId) === parentId && !visited.has(empId)) {
          visited.add(empId);
          allowed.add(empId);
          queue.push(empId);
        }
      }
    }
    return allowed;
  }, [employees, currentUser.employeeId]);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [revList, kpiList, empList, dirList, titleList, courseList, sessionList] = await Promise.all([
        performanceRepository.getReviews(),
        performanceRepository.getKpis(),
        employeeRepository.getAll(),
        employeeRepository.getDirectory
          ? employeeRepository.getDirectory().catch(() => [] as Employee[])
          : Promise.resolve([] as Employee[]),
        classificationRepository.getJobTitles().catch(() => [] as JobTitle[]),
        trainingRepository.getCourses().catch(() => [] as TrainingCourse[]),
        trainingRepository.getSessions().catch(() => [] as TrainingSession[]),
      ]);
      const scopedEmps = isHrOrAdmin ? empList : filterEmployeesForUser(currentUser, empList);
      setDirectoryEmployees(dirList.length > 0 ? dirList : empList);
      const scopedEmpIds = new Set(scopedEmps.map((e) => String(e.id)));
      const scopedReviews = isHrOrAdmin
        ? revList
        : revList.filter(
            (r) =>
              scopedEmpIds.has(String(r.employeeId)) ||
              (currentUser.employeeId && String(r.reviewerId) === String(currentUser.employeeId)) ||
              (currentUser.staffId && r.employeeStaffId === currentUser.staffId)
          );

      setReviews(scopedReviews);
      setKpis(kpiList);
      setEmployees(scopedEmps);
      setJobTitles(titleList);
      setTrainingCourses(courseList);
      setTrainingSessions(sessionList);
      if (courseList.length > 0 && !sessionCourseId) {
        setSessionCourseId(String(courseList[0].id));
      }
      if (scopedEmps.length > 0 && !targetEmployeeId) {
        const firstNonSelf =
          scopedEmps.find((e) => String(e.id) !== String(currentUser.employeeId)) || scopedEmps[0];
        setTargetEmployeeId(String(firstNonSelf.id));
        const defaultMgr =
          firstNonSelf.managerId ||
          currentUser.employeeId ||
          String(scopedEmps.find((e) => e.id !== firstNonSelf.id)?.id || scopedEmps[0].id);
        setTargetReviewerId(String(defaultMgr));
      }
      if (kpiList.length > 0 && assignedKpiIds.length === 0) {
        const activeList = kpiList.filter((k) => k.isActive !== false);
        const activeSum = activeList.reduce((acc, k) => acc + Number(k.weight ?? 0), 0);
        const initialSelection =
          Math.abs(activeSum - 100) < 0.01 ? activeList : activeList.slice(0, 4);
        setAssignedKpiIds(initialSelection.map((k) => k.id));
        const nextWeights: Record<number, number> = {};
        initialSelection.forEach((k) => {
          nextWeights[k.id] = Number(k.weight ?? 25);
        });
        setAssignedWeights((prev) => (Object.keys(prev).length > 0 ? prev : nextWeights));
      }
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to load performance & appraisal records.');
    } finally {
      setLoading(false);
    }
  }, [
    assignedKpiIds.length,
    currentUser,
    isHrOrAdmin,
    sessionCourseId,
    targetEmployeeId,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeTable('kpis', () => {
    void loadData();
  });

  useRealtimeTable('performance_reviews', () => {
    void loadData();
  });

  const showSuccess = (msg: string) => {
    setErrorBanner(null);
    setCheckinFeedback(msg);
    setTimeout(() => setCheckinFeedback(null), 5000);
  };

  const showError = (msg: string) => {
    setCheckinFeedback(null);
    setErrorBanner(msg);
  };

  const resolveErrorMessage = (err: any, fallback: string): string => {
    const raw = err?.message || fallback;
    if (
      err?.status === 409 ||
      String(raw).toLowerCase().includes('modified by another user') ||
      String(raw).toLowerCase().includes('conflict')
    ) {
      return `${raw} Click Refresh Data to pull the latest record before retrying.`;
    }
    return raw;
  };

  const handleSelectTargetEmployee = (empId: string) => {
    setTargetEmployeeId(empId);
    const selectedEmp = employees.find((e) => String(e.id) === String(empId));
    const fallbackMgr =
      selectedEmp?.managerId ||
      currentUser.employeeId ||
      employees.find((e) => String(e.id) !== String(empId))?.id ||
      '';
    setTargetReviewerId(String(fallbackMgr));
  };

  const handleOpenCreateKpi = () => {
    setModalError(null);
    setEditingKpiId(null);
    setEditingKpiVersion(undefined);
    setKpiIndicator('');
    setKpiJobTitleId('');
    setKpiJobRole('All Roles / General');
    setKpiMinRating(1);
    setKpiMaxRating(5);
    setKpiWeight(25);
    setIsKpiModalOpen(true);
  };

  const handleEditKpi = (kpi: Kpi) => {
    setModalError(null);
    setEditingKpiId(kpi.id);
    setEditingKpiVersion(kpi.version);
    setKpiIndicator(kpi.indicator);
    setKpiJobTitleId(kpi.jobTitleId ? String(kpi.jobTitleId) : '');
    setKpiJobRole(kpi.jobTitle?.name || kpi.jobTitleName || 'All Roles / General');
    setKpiMinRating(kpi.minRating ?? 1);
    setKpiMaxRating(kpi.maxRating ?? 5);
    setKpiWeight(Number(kpi.weight ?? 25));
    setIsKpiModalOpen(true);
  };

  const handleSaveKpi = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    if (!kpiIndicator.trim()) return;
    if (kpiMaxRating <= kpiMinRating) {
      setModalError('Max Rating must be greater than Min Rating.');
      return;
    }

    const matchedTitle = jobTitles.find((jt) => String(jt.id) === String(kpiJobTitleId));
    const parsedJobTitleId =
      kpiJobTitleId && Number.isFinite(Number(kpiJobTitleId)) ? Number(kpiJobTitleId) : undefined;
    const resolvedJobTitleName = matchedTitle?.title || kpiJobRole.trim() || 'All Roles / General';

    try {
      if (editingKpiId) {
        await performanceRepository.updateKpi(editingKpiId, {
          indicator: kpiIndicator.trim(),
          jobTitleId: parsedJobTitleId,
          jobTitleName: resolvedJobTitleName,
          minRating: kpiMinRating,
          maxRating: kpiMaxRating,
          weight: kpiWeight,
          version: editingKpiVersion,
        });
        showSuccess(`KPI "${kpiIndicator.trim()}" updated successfully.`);
      } else {
        await performanceRepository.createKpi({
          indicator: kpiIndicator.trim(),
          jobTitleId: parsedJobTitleId,
          jobTitleName: resolvedJobTitleName,
          minRating: kpiMinRating,
          maxRating: kpiMaxRating,
          weight: kpiWeight,
          isActive: true,
        });
        showSuccess(`KPI "${kpiIndicator.trim()}" created and saved to library.`);
      }
      setIsKpiModalOpen(false);
      await loadData();
    } catch (err: any) {
      const msg = resolveErrorMessage(err, 'Failed to save KPI.');
      setModalError(msg);
      showError(msg);
    }
  };

  const handleDeleteKpi = async (id: number) => {
    try {
      await performanceRepository.deleteKpi(id);
      setConfirmDeactivateKpiId(null);
      showSuccess('KPI deactivated from library.');
      await loadData();
    } catch (err: any) {
      showError(resolveErrorMessage(err, 'Unable to deactivate KPI.'));
    }
  };

  const totalAssignedWeight = useMemo(
    () =>
      assignedKpiIds.reduce((sum, id) => {
        const kpi = kpis.find((item) => item.id === id);
        return sum + Number(assignedWeights[id] ?? kpi?.weight ?? 0);
      }, 0),
    [assignedKpiIds, assignedWeights, kpis]
  );

  const handleAutoBalanceWeights = () => {
    if (assignedKpiIds.length === 0) return;
    const count = assignedKpiIds.length;
    const base = Math.floor(100 / count);
    const remainder = 100 - base * count;
    const next: Record<number, number> = { ...assignedWeights };
    assignedKpiIds.forEach((id, idx) => {
      next[id] = base + (idx === 0 ? remainder : 0);
    });
    setAssignedWeights(next);
  };

  /**
   * Load the official CGCC 4-Section Appraisal Form (Section A 20%, Section B 40%,
   * Section C 20%, Section D 20%) directly into the appraisal cycle.
   */
  const handleLoadCgccAppraisalPreset = async () => {
    setModalError(null);
    setIsApplyingPreset(true);
    try {
      const latestKpis = [...kpis];
      const presetIds: number[] = [];
      const presetWeights: Record<number, number> = {};

      for (const pillar of APPRAISAL_PILLARS) {
        const indicatorTitle = `${pillar.code}: ${pillar.title}`;
        let existing = latestKpis.find(
          (k) =>
            k.isActive !== false &&
            (k.indicator.toLowerCase().includes(pillar.code.toLowerCase()) ||
              k.indicator.toLowerCase().includes(pillar.title.toLowerCase()))
        );
        if (!existing) {
          existing = await performanceRepository.createKpi({
            indicator: indicatorTitle,
            jobTitleName: 'All Roles / General',
            minRating: 1,
            maxRating: 5,
            weight: pillar.weight,
            isActive: true,
          });
          latestKpis.push(existing);
        }
        presetIds.push(existing.id);
        presetWeights[existing.id] = pillar.weight;
      }

      setKpis(latestKpis);
      setAssignedKpiIds(presetIds);
      setAssignedWeights(presetWeights);
    } catch (err: any) {
      setModalError(resolveErrorMessage(err, 'Unable to load CGCC 4-Section appraisal preset.'));
    } finally {
      setIsApplyingPreset(false);
    }
  };

  /**
   * Allow managers and HR to define a custom employee goal inline while initiating an appraisal.
   */
  const handleAddInlineEmployeeGoal = async () => {
    const title = customGoalTitle.trim();
    if (!title) return;
    setModalError(null);
    const targetEmp = employees.find((e) => String(e.id) === String(targetEmployeeId));
    const matchedTitle = jobTitles.find(
      (jt) => targetEmp?.jobTitle && jt.title.toLowerCase() === targetEmp.jobTitle.toLowerCase()
    );
    try {
      const created = await performanceRepository.createKpi({
        indicator: title,
        jobTitleId: matchedTitle?.id,
        jobTitleName: targetEmp?.jobTitle || 'Role-Specific Goal',
        minRating: 1,
        maxRating: 5,
        weight: Math.max(1, Math.min(100, Number(customGoalWeight) || 20)),
        isActive: true,
      });
      setKpis((prev) => [...prev, created]);
      setAssignedKpiIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      setAssignedWeights((prev) => ({
        ...prev,
        [created.id]: Math.max(1, Math.min(100, Number(customGoalWeight) || 20)),
      }));
      setCustomGoalTitle('');
    } catch (err: any) {
      setModalError(resolveErrorMessage(err, 'Unable to save custom employee goal.'));
    }
  };

  const handleMatchEmployeeJdKpis = () => {
    const targetEmp = employees.find((e) => String(e.id) === String(targetEmployeeId));
    if (!targetEmp?.jobTitle) return;
    const roleLower = targetEmp.jobTitle.toLowerCase();
    const matched = kpis.filter(
      (k) =>
        k.isActive !== false &&
        ((k.jobTitle?.name || k.jobTitleName || '').toLowerCase().includes(roleLower) ||
          roleLower.includes((k.jobTitle?.name || k.jobTitleName || '').toLowerCase()))
    );
    if (matched.length === 0) {
      setModalError(`No specific KPIs tagged to "${targetEmp.jobTitle}" yet. Use "Load CGCC 4-Section Form" or add a custom goal below.`);
      return;
    }
    const base = Math.floor(100 / matched.length);
    const rem = 100 - base * matched.length;
    const weights: Record<number, number> = {};
    matched.forEach((k, idx) => {
      weights[k.id] = base + (idx === 0 ? rem : 0);
    });
    setAssignedKpiIds(matched.map((k) => k.id));
    setAssignedWeights(weights);
    setModalError(null);
  };

  const totalActiveLibraryWeight = useMemo(
    () =>
      kpis
        .filter((k) => k.isActive !== false)
        .reduce((sum, k) => sum + Number(k.weight ?? 0), 0),
    [kpis]
  );

  const handleInitiateReview = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const emp = employees.find((item) => String(item.id) === String(targetEmployeeId));
    if (!emp) {
      setModalError('Please select a valid employee.');
      return;
    }

    const selectedKpis = kpis.filter((k) => assignedKpiIds.includes(k.id));
    if (selectedKpis.length === 0) {
      setModalError('Assign at least one KPI deliverable whose weight sums to 100%.');
      return;
    }
    if (Math.abs(totalAssignedWeight - 100) > 0.01) {
      setModalError(
        `Assigned KPI weights must sum to exactly 100% (currently ${totalAssignedWeight.toFixed(1)}%). Click "Auto-Balance to 100%" to normalize.`
      );
      return;
    }

    const rawReviewerId = targetReviewerId || emp.managerId || currentUser.employeeId || currentUser.id;
    if (!rawReviewerId) {
      setModalError('Select a valid evaluating manager / supervisor employee.');
      return;
    }

    const reviewerEmp = employees.find((item) => String(item.id) === String(rawReviewerId));
    const employeeIdPayload = Number.isFinite(Number(emp.id)) ? Number(emp.id) : (emp.id as any);
    const reviewerIdPayload = Number.isFinite(Number(rawReviewerId))
      ? Number(rawReviewerId)
      : (rawReviewerId as any);

    try {
      await performanceRepository.createReview({
        employeeId: employeeIdPayload,
        employeeName: emp.fullName,
        employeeStaffId: emp.staffId,
        reviewerId: reviewerIdPayload,
        reviewerName: reviewerEmp?.fullName || currentUser.name,
        reviewPeriodStart,
        reviewPeriodEnd,
        dueDate: reviewDueDate,
        kpis: selectedKpis.map((k) => ({
          kpiId: Number(k.id),
          title: k.indicator,
          weight: Number(assignedWeights[k.id] ?? k.weight ?? 0),
        })),
      });

      showSuccess(`Performance review initiated for ${emp.fullName} (Total KPI Weight: 100%).`);
      setIsInitiateReviewModalOpen(false);
      await loadData();
    } catch (err: any) {
      const msg = resolveErrorMessage(err, 'Unable to initiate appraisal.');
      setModalError(msg);
      showError(msg);
    }
  };

  const handleOpenScoringModal = (rev: PerformanceReview) => {
    setModalError(null);
    setSelectedReviewForScoring(rev);
    const initialScores: Record<number, ScoringItemState> = {};

    if (rev.ratings && rev.ratings.length > 0) {
      rev.ratings.forEach((r, idx) => {
        const linked = r.kpiId ? kpis.find((k) => k.id === r.kpiId) : undefined;
        const minR = Number(r.minRating ?? linked?.minRating ?? 1);
        const maxR = Number(r.maxRating ?? linked?.maxRating ?? 5);
        const rawWeight =
          r.weight !== undefined && r.weight !== null ? Number(r.weight) : Number(linked?.weight ?? 0);
        const defaultScore =
          r.rating && Number(r.rating) > 0 ? Number(r.rating) : Math.min(maxR, Math.max(minR, 4));
        initialScores[idx] = {
          kpiId: r.kpiId ?? undefined,
          score: defaultScore,
          comment: r.comment || '',
          weight: rawWeight > 0 ? rawWeight : Math.round((100 / rev.ratings!.length) * 100) / 100,
          title: r.kpiTitle || linked?.indicator || `Deliverable #${idx + 1}`,
          minRating: minR,
          maxRating: maxR,
        };
      });
    } else {
      const activeKpis = kpis.filter((k) => k.isActive !== false);
      const activeSum = activeKpis.reduce((acc, k) => acc + Number(k.weight ?? 0), 0);
      if (activeKpis.length > 0 && Math.abs(activeSum - 100) < 0.01) {
        activeKpis.forEach((k, idx) => {
          const minR = Number(k.minRating ?? 1);
          const maxR = Number(k.maxRating ?? 5);
          initialScores[idx] = {
            kpiId: k.id,
            score: Math.min(maxR, Math.max(minR, 4)),
            comment: 'Consistent execution and reliable support.',
            weight: Number(k.weight),
            title: k.indicator,
            minRating: minR,
            maxRating: maxR,
          };
        });
      } else {
        const defaultDeliverables = [
          { title: 'Core Functionality Delivery & SOP Compliance', weight: 40 },
          { title: 'Citadel Core Values & Integrity in Ministry', weight: 20 },
          { title: 'Punctuality, Attendance & Responsiveness', weight: 20 },
          { title: 'Leadership & Team Collaboration', weight: 20 },
        ];
        defaultDeliverables.forEach((d, idx) => {
          initialScores[idx] = {
            score: 4,
            comment: 'Consistent execution and reliable support.',
            weight: d.weight,
            title: d.title,
            minRating: 1,
            maxRating: 5,
          };
        });
      }
    }

    setScoringRatings(initialScores);
    setScoringReviewerComments(
      rev.reviewerComments ||
        'Demonstrates strong dedication to ministry excellence and thorough execution of functional responsibilities.'
    );
  };

  const liveTotalScoringWeight = useMemo(
    () => Object.values(scoringRatings).reduce((sum, item) => sum + Number(item.weight || 0), 0),
    [scoringRatings]
  );

  // PERF-02: Normalize heterogeneous KPI scales (up to 100) using the exact same formula as PerformanceController::evaluateReview()
  const normalizeRatingToCanonicalFive = (rating: number, minRating: number, maxRating: number): number => {
    const span = maxRating - minRating;
    if (span <= 0) return rating;
    return minRating <= 0
      ? (rating / maxRating) * 5.0
      : 1.0 + ((rating - minRating) / span) * 4.0;
  };

  const liveWeightedScore = useMemo(() => {
    const items = Object.values(scoringRatings);
    if (items.length === 0) return '0.00';
    const totalWeighted = items.reduce((sum, item) => {
      const normalized = normalizeRatingToCanonicalFive(
        Number(item.score),
        Number(item.minRating ?? 1),
        Number(item.maxRating ?? 5)
      );
      return sum + normalized * Number(item.weight);
    }, 0);
    const totalWeight = items.reduce((sum, item) => sum + Number(item.weight), 0);
    return totalWeight > 0 ? (totalWeighted / totalWeight).toFixed(2) : '0.00';
  }, [scoringRatings]);

  const handleSubmitScore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedReviewForScoring) return;
    setModalError(null);

    const items = Object.values(scoringRatings);
    if (Math.abs(liveTotalScoringWeight - 100) > 0.01) {
      setModalError(
        `Evaluation KPI weights must total 100% (currently ${liveTotalScoringWeight.toFixed(1)}%).`
      );
      return;
    }

    for (const item of items) {
      if (item.score < item.minRating || item.score > item.maxRating) {
        setModalError(
          `Score for "${item.title}" must be between ${item.minRating} and ${item.maxRating}.`
        );
        return;
      }
    }

    setIsSubmittingScore(true);
    try {
      const ratingsPayload: ReviewRating[] = items.map((item) => ({
        ...(item.kpiId ? { kpiId: item.kpiId } : {}),
        kpiTitle: item.title,
        rating: item.score,
        weight: item.weight,
        comment: item.comment,
      }));

      const savedReview = await performanceRepository.evaluateReview(selectedReviewForScoring.id, {
        ratings: ratingsPayload,
        reviewerComments: scoringReviewerComments,
        version: selectedReviewForScoring.version,
      });

      const authoritativeScore =
        savedReview && savedReview.finalRating !== null && savedReview.finalRating !== undefined
          ? Number(savedReview.finalRating).toFixed(2)
          : liveWeightedScore;
      showSuccess(`Appraisal scored successfully. Final weighted score: ${authoritativeScore} / 5.0`);
      setSelectedReviewForScoring(null);
      await loadData();
    } catch (err: any) {
      const msg = resolveErrorMessage(err, 'Failed to submit appraisal evaluation.');
      setModalError(msg);
      showError(msg);
    } finally {
      setIsSubmittingScore(false);
    }
  };

  const handleApproveReview = async (rev: PerformanceReview) => {
    try {
      await performanceRepository.approveReview(rev.id, rev.version);
      showSuccess('Appraisal formally approved and archived into employee profile record.');
      await loadData();
    } catch (err: any) {
      showError(resolveErrorMessage(err, 'Unable to finalize appraisal approval.'));
    }
  };

  const handleReturnForCalibration = async (rev: PerformanceReview) => {
    const reason = calibrationReason.trim();
    if (!reason) {
      showError('Please provide a calibration note before returning this appraisal to the manager.');
      return;
    }
    if (
      !('returnForCalibration' in performanceRepository) ||
      typeof performanceRepository.returnForCalibration !== 'function'
    ) {
      showError('Calibration return is only available with the live Laravel backend.');
      return;
    }
    try {
      await performanceRepository.returnForCalibration(rev.id, {
        reason,
        version: rev.version,
      });
      setCalibratingReviewId(null);
      setCalibrationReason('');
      showSuccess(`Appraisal REV-${currentYear}-${rev.id} returned to manager for calibration.`);
      await loadData();
    } catch (err: any) {
      showError(resolveErrorMessage(err, 'Unable to return appraisal for calibration.'));
    }
  };

  // Summary Metrics
  const perfStats = useMemo(() => {
    const scored = reviews.filter((r) => r.finalRating !== null && r.finalRating !== undefined);
    const avg =
      scored.length > 0
        ? scored.reduce((s, r) => s + Number(r.finalRating || 0), 0) / scored.length
        : null;
    const approved = reviews.filter((r) => r.status === 'APPROVED').length;
    return {
      totalReviews: reviews.length,
      approved,
      avgScore: avg !== null ? avg.toFixed(2) : '—',
      activeKpis: kpis.filter((k) => k.isActive !== false).length,
      sessions: trainingSessions.length,
    };
  }, [reviews, kpis, trainingSessions.length]);

  return (
    <div className="space-y-6 text-slate-900">
      {/* Header Bar — single locked accent, no duplicate New Employee Review button */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Performance &amp; Appraisal Management
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            Key performance indicators, weighted manager scoring, learning cohorts, and bi-annual appraisal governance.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          {isHrOrAdmin && activeTab === 'kpis' && (
            <button
              type="button"
              onClick={handleOpenCreateKpi}
              data-testid="create-kpi-btn"
              className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Create KPI</span>
            </button>
          )}
          {canInitiateAppraisal && activeTab !== 'kpis' && (
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setIsInitiateReviewModalOpen(true);
              }}
              className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Initiate Appraisal</span>
            </button>
          )}
        </div>
      </div>

      {checkinFeedback && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{checkinFeedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setCheckinFeedback(null)}
            aria-label="Dismiss notification"
            className="text-emerald-600 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadData()}
              className="h-7 px-2.5 rounded-lg bg-white border border-rose-200 text-rose-800 hover:bg-rose-100 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label="Dismiss error"
              className="text-rose-500 hover:text-rose-800 p-0.5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Unified Performance Telemetry Bar */}
      <section
        aria-label="Performance overview"
        className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-200/80">
          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Appraisals in Cycle</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
              {perfStats.totalReviews}
            </div>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {perfStats.approved} finalized &amp; approved
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Average Weighted Score</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
              {perfStats.avgScore}{' '}
              {perfStats.avgScore !== '—' && (
                <span className="text-sm font-normal text-slate-400">/ 5.0</span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">Weighted across KPIs</p>
          </div>

          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Active KPI Library</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
              {perfStats.activeKpis}{' '}
              <span className="text-xs font-medium text-slate-500">
                ({totalActiveLibraryWeight.toFixed(0)}% sum)
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {Math.abs(totalActiveLibraryWeight - 100) < 0.01
                ? 'Balanced at 100%'
                : 'Calibrate to 100% per review'}
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <span className="text-[11px] font-medium text-slate-500 block">Learning Cohorts</span>
            <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
              {perfStats.sessions}
            </div>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {trainingCourses.length} courses in catalog
            </p>
          </div>
        </div>
      </section>

      {/* Architectural Underline Navigation */}
      <div className="border-b border-slate-200 overflow-x-auto no-scrollbar -mx-1 px-1">
        <nav className="flex items-center gap-1" role="tablist" aria-label="Performance sections">
          {[
            { id: 'reviews' as const, label: 'Appraisals & Reviews', count: reviews.length },
            { id: 'kpis' as const, label: 'KPI Library', count: kpis.length },
            {
              id: 'training' as const,
              label: 'Training & Learning',
              count: trainingSessions.length,
              testId: 'performance-training-tab',
            },
            { id: 'framework' as const, label: 'Appraisal Framework' },
            { id: 'okrs' as const, label: 'Strategic OKRs' },
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={tab.testId}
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

      {/* TAB 1: APPRAISALS & REVIEWS */}
      {activeTab === 'reviews' && (
        <div className="space-y-4">
          {loading && reviews.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
              <div className="h-6 w-52 bg-slate-100 rounded animate-pulse" />
              <div className="h-28 bg-slate-100 rounded-lg animate-pulse" />
            </div>
          ) : reviews.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 px-6 py-12 text-center max-w-md mx-auto">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                <Award className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">No active appraisal reviews</h3>
              <p className="text-xs text-slate-500 mt-1">
                Initiate an employee review and assign 100%-weighted KPI deliverables to begin the evaluation cycle.
              </p>
              {canInitiateAppraisal && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setIsInitiateReviewModalOpen(true);
                  }}
                  className="mt-4 h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-[#174EA6]" />
                  <span>Initiate Appraisal</span>
                </button>
              )}
            </div>
          ) : (
            reviews.map((rev) => {
              const isSelfReview =
                (Boolean(currentUser.employeeId) && String(rev.employeeId) === String(currentUser.employeeId)) ||
                (Boolean(currentUser.staffId) &&
                  Boolean(rev.employeeStaffId) &&
                  rev.employeeStaffId === currentUser.staffId);
              const isAssignedReviewer =
                Boolean(currentUser.employeeId) && String(rev.reviewerId) === String(currentUser.employeeId);
              const canScore =
                !isSelfReview &&
                (rev.status === 'IN_PROGRESS' || rev.status === 'SUBMITTED') &&
                (isHrOrAdmin || isAssignedReviewer || subtreeEmployeeIds.has(String(rev.employeeId)));
              const reviewMaxScale =
                rev.ratings && rev.ratings.length > 0
                  ? Math.max(
                      ...rev.ratings.map((r) => {
                        const linked = r.kpiId ? kpis.find((k) => k.id === r.kpiId) : undefined;
                        return Number(r.maxRating ?? linked?.maxRating ?? 5);
                      })
                    )
                  : 5;
              const canApprove =
                !isSelfReview &&
                (rev.status === 'EVALUATED' || rev.status === 'SUBMITTED') &&
                isHrOrAdmin;
              const statusInfo = reviewStatusMeta(rev.status);
              const isOverdue =
                rev.status !== 'APPROVED' && Boolean(rev.dueDate) && rev.dueDate < todayIso;

              return (
                <article
                  key={rev.id}
                  className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
                >
                  {/* Header */}
                  <div className="px-4 py-4 sm:px-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <h3 className="text-[15px] font-semibold text-slate-900">
                          {rev.employeeName || `Employee #${rev.employeeId}`}
                        </h3>
                        <span className="font-mono text-[11px] text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md tabular-nums">
                          {rev.reviewPeriodStart} – {rev.reviewPeriodEnd}
                        </span>
                        <span
                          className={`text-[11px] font-medium tabular-nums ${
                            isOverdue ? 'text-rose-700 font-semibold' : 'text-slate-500'
                          }`}
                        >
                          Due {rev.dueDate}
                          {isOverdue ? ' · Overdue' : ''}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        Evaluating Manager:{' '}
                        <strong className="font-medium text-slate-800">
                          {rev.reviewerName || 'Supervisor / Dept Head'}
                        </strong>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap self-start shrink-0">
                      {rev.finalRating !== null && rev.finalRating !== undefined && (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#EFF6FF] border border-[#174EA6]/25 text-[#174EA6] text-xs font-semibold tabular-nums">
                          <Star className="w-3.5 h-3.5 fill-[#174EA6] text-[#174EA6]" />
                          <span>
                            {Number(rev.finalRating).toFixed(2)} / {reviewMaxScale.toFixed(1)}
                          </span>
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${statusInfo.bg} ${statusInfo.text}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dot}`} />
                        <span>{statusInfo.label}</span>
                      </span>
                    </div>
                  </div>

                  {/* Weighted KPI Distribution Bar + Individual Deliverables */}
                  <div className="p-4 sm:px-6 space-y-4">
                    {rev.ratings && rev.ratings.length > 0 && (
                      <>
                        {/* Proportional Weight Composition Track */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span>Weighted KPI Allocation ({rev.ratings.length} deliverables)</span>
                            <span className="font-mono tabular-nums text-slate-600">
                              {rev.ratings.reduce((sum, r) => sum + Number(r.weight ?? 0), 0).toFixed(0)}% total
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-slate-100 overflow-hidden flex gap-0.5">
                            {rev.ratings.map((r, idx) => (
                              <div
                                key={idx}
                                style={{ width: `${Math.max(4, Number(r.weight ?? 25))}%` }}
                                title={`${r.kpiTitle}: ${Number(r.weight ?? 0)}%`}
                                className={`h-full ${
                                  WEIGHT_SEGMENT_SHADES[idx % WEIGHT_SEGMENT_SHADES.length]
                                }`}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                          {rev.ratings.map((r, idx) => {
                            const hasScore =
                              Number(r.rating) > 0 || (r.minRating === 0 && rev.status !== 'IN_PROGRESS');
                            return (
                              <div
                                key={idx}
                                className="p-3 rounded-lg bg-slate-50/70 border border-slate-200/70 flex items-start justify-between gap-3"
                              >
                                <div className="min-w-0 flex items-start gap-2">
                                  <span
                                    className={`w-2 h-2 rounded-full shrink-0 mt-1.5 ${
                                      WEIGHT_SEGMENT_SHADES[idx % WEIGHT_SEGMENT_SHADES.length]
                                    }`}
                                  />
                                  <div className="min-w-0">
                                    <span className="font-medium text-slate-900 block leading-snug">
                                      {r.kpiTitle}
                                    </span>
                                    <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                                      Weight {Number(r.weight ?? 0)}%
                                    </span>
                                    {r.comment && (
                                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                                        “{r.comment}”
                                      </p>
                                    )}
                                  </div>
                                </div>
                                <span
                                  className={`font-mono text-xs px-2 py-0.5 rounded-md border shrink-0 tabular-nums ${
                                    hasScore
                                      ? 'bg-white border-slate-200 font-semibold text-slate-900'
                                      : 'bg-white border-slate-200/80 text-slate-400'
                                  }`}
                                >
                                  {hasScore ? `${r.rating} / ${r.maxRating ?? 5}` : 'Pending'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}

                    {rev.reviewerComments && (
                      <div className="p-3.5 rounded-lg bg-slate-50/80 border border-slate-200/70 text-xs">
                        <span className="text-[11px] font-medium text-slate-500 block">
                          Manager Feedback &amp; Justification
                        </span>
                        <p className="text-slate-700 mt-1 leading-relaxed">“{rev.reviewerComments}”</p>
                      </div>
                    )}
                  </div>

                  {/* Footer */}
                  <div className="px-4 py-3 sm:px-6 bg-slate-50/70 border-t border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                    <span className="text-[11px] text-slate-500 font-mono">
                      REV-{currentYear}-{rev.id} {rev.version ? `· v${rev.version}` : ''}
                    </span>
                    <div className="flex items-center gap-2 flex-wrap">
                      {canScore && (
                        <button
                          type="button"
                          onClick={() => handleOpenScoringModal(rev)}
                          className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Sliders className="w-3.5 h-3.5" />
                          <span>Score KPIs &amp; Add Justification</span>
                        </button>
                      )}
                      {canApprove && (
                        <>
                          {'returnForCalibration' in performanceRepository &&
                            typeof performanceRepository.returnForCalibration === 'function' && (
                            <button
                              type="button"
                              onClick={() => {
                                setCalibratingReviewId(calibratingReviewId === rev.id ? null : rev.id);
                                setCalibrationReason('');
                              }}
                              className="h-8 px-3 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <Scale className="w-3.5 h-3.5" />
                              <span>Return for Calibration</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleApproveReview(rev)}
                            className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>HR Final Sign-Off</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {calibratingReviewId === rev.id && (
                    <div className="px-4 py-3 sm:px-6 bg-amber-50/70 border-t border-amber-200 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 text-xs">
                      <input
                        type="text"
                        value={calibrationReason}
                        onChange={(e) => setCalibrationReason(e.target.value)}
                        placeholder="Enter PCCM calibration guidance for the evaluating manager..."
                        className="flex-1 h-8 px-3 rounded-lg border border-amber-300 bg-white text-slate-900 focus:border-[#174EA6] outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleReturnForCalibration(rev)}
                        className="h-8 px-3 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold cursor-pointer shrink-0"
                      >
                        Confirm Return
                      </button>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: KPI LIBRARY */}
      {activeTab === 'kpis' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200/90 px-4 py-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-slate-900">Organizational KPI Library</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Standardized indicators aligned with job descriptions and percentage weights. Active library total:{' '}
                <strong className="font-mono text-slate-800">{totalActiveLibraryWeight.toFixed(0)}%</strong>.
              </p>
            </div>
            <div className="relative w-full sm:w-56 shrink-0">
              <select
                value={kpiRoleFilter}
                onChange={(e) => setKpiRoleFilter(e.target.value)}
                data-testid="kpi-role-filter"
                aria-label="Filter KPIs by job role"
                className="w-full h-9 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:border-[#174EA6] outline-none cursor-pointer"
              >
                <option value="ALL">All Job Descriptions / Roles</option>
                {jobTitles.map((jt) => (
                  <option key={jt.id} value={String(jt.id)}>
                    {jt.title}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {kpis
              .filter((k) =>
                kpiRoleFilter === 'ALL'
                  ? true
                  : !k.jobTitleId || String(k.jobTitleId) === String(kpiRoleFilter)
              )
              .map((kpi) => (
                <div
                  key={kpi.id}
                  className="bg-white rounded-xl border border-slate-200/90 p-5 flex flex-col justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-[#174EA6] bg-[#EFF6FF] border border-[#174EA6]/20 px-2 py-0.5 rounded-md tabular-nums">
                        {kpi.weight ?? 25}% weight
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            kpi.isActive !== false ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                        {kpi.isActive !== false ? 'Active' : 'Inactive'}
                      </span>
                    </div>

                    <h3 className="text-sm font-semibold text-slate-900 mt-3 leading-snug">
                      {kpi.indicator}
                    </h3>

                    <div className="mt-2.5 space-y-1 text-xs text-slate-500">
                      <p>
                        Scale:{' '}
                        <span className="font-mono font-medium text-slate-800">
                          {kpi.minRating ?? 1}.0 – {kpi.maxRating ?? 5}.0
                        </span>
                      </p>
                      <p>
                        Role:{' '}
                        <span className="font-medium text-slate-700">
                          {kpi.jobTitle?.name || kpi.jobTitleName || 'All Functional Roles'}
                        </span>
                      </p>
                    </div>
                  </div>

                  {isHrOrAdmin && (
                    <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                      {confirmDeactivateKpiId === kpi.id ? (
                        <>
                          <span className="text-xs font-medium text-rose-700 mr-auto">Deactivate KPI?</span>
                          <button
                            type="button"
                            onClick={() => setConfirmDeactivateKpiId(null)}
                            className="h-7 px-2.5 rounded-md border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteKpi(kpi.id)}
                            className="h-7 px-2.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                          >
                            Confirm
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleEditKpi(kpi)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-[#174EA6] hover:bg-slate-100 transition-colors cursor-pointer"
                            title="Edit KPI"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeactivateKpiId(kpi.id)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="Deactivate KPI"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              ))}
          </div>
        </div>
      )}

      {/* TAB 3: CORPORATE TRAINING & LEARNING */}
      {activeTab === 'training' && (
        <div className="space-y-5" data-testid="training-learning-panel">
          {isHrOrAdmin && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Create / Edit Course Form */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!courseTitle.trim() || !courseCode.trim()) return;
                  setTrainingSaving(true);
                  try {
                    if (editingCourseId !== null && trainingRepository.updateCourse) {
                      await trainingRepository.updateCourse(editingCourseId, {
                        title: courseTitle.trim(),
                        code: courseCode.trim().toUpperCase(),
                        trainerProvider: courseProvider.trim() || undefined,
                        durationHours: Number(courseDuration) || 4,
                      });
                      showSuccess('Training course updated.');
                    } else {
                      await trainingRepository.createCourse({
                        title: courseTitle.trim(),
                        code: courseCode.trim().toUpperCase(),
                        trainerProvider: courseProvider.trim() || undefined,
                        durationHours: Number(courseDuration) || 4,
                        isActive: true,
                      });
                      showSuccess('Training course added to catalog.');
                    }
                    setEditingCourseId(null);
                    setCourseTitle('');
                    setCourseCode('');
                    setCourseProvider('');
                    setCourseDuration(8);
                    await loadData();
                  } catch (err: any) {
                    showError(err?.message || 'Unable to save training course.');
                  } finally {
                    setTrainingSaving(false);
                  }
                }}
                className="bg-white rounded-xl border border-slate-200/90 p-5 space-y-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {editingCourseId !== null ? 'Edit Training Course' : 'Create Training Course'}
                  </h3>
                  {editingCourseId !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCourseId(null);
                        setCourseTitle('');
                        setCourseCode('');
                        setCourseProvider('');
                        setCourseDuration(8);
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      Cancel Edit
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <input
                    type="text"
                    required
                    placeholder="Course Title (e.g. Leadership Ethics)"
                    value={courseTitle}
                    onChange={(e) => setCourseTitle(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-slate-200 focus:border-[#174EA6] outline-none"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Code (e.g. LETH-101)"
                    value={courseCode}
                    onChange={(e) => setCourseCode(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-slate-200 font-mono uppercase focus:border-[#174EA6] outline-none"
                  />
                  <input
                    type="text"
                    placeholder="Trainer / Provider"
                    value={courseProvider}
                    onChange={(e) => setCourseProvider(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-slate-200 focus:border-[#174EA6] outline-none"
                  />
                  <input
                    type="number"
                    min={0.5}
                    max={500}
                    step={0.5}
                    value={courseDuration}
                    onChange={(e) => setCourseDuration(Number(e.target.value))}
                    className="h-9 px-3 rounded-lg border border-slate-200 font-mono focus:border-[#174EA6] outline-none"
                    placeholder="Duration (hours)"
                  />
                </div>
                <button
                  type="submit"
                  disabled={trainingSaving}
                  className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {editingCourseId !== null ? 'Save Course Changes' : 'Add Course'}
                </button>
              </form>

              {/* Schedule Session Form */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!sessionCourseId || !sessionName.trim()) return;
                  setTrainingSaving(true);
                  try {
                    await trainingRepository.createSession({
                      courseId: Number(sessionCourseId),
                      sessionName: sessionName.trim(),
                      startDate: sessionStartDate,
                      endDate: sessionEndDate,
                      deliveryMethod: sessionDelivery,
                      maxCapacity: Number(sessionCapacity) || 25,
                      status: 'Scheduled',
                    });
                    setSessionName('');
                    showSuccess('Training session scheduled.');
                    await loadData();
                  } catch (err: any) {
                    showError(err?.message || 'Unable to schedule training session.');
                  } finally {
                    setTrainingSaving(false);
                  }
                }}
                className="bg-white rounded-xl border border-slate-200/90 p-5 space-y-3.5"
              >
                <h3 className="text-sm font-semibold text-slate-900">Schedule Training Session</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div className="relative">
                    <select
                      value={sessionCourseId}
                      onChange={(e) => setSessionCourseId(e.target.value)}
                      required
                      className="w-full h-9 pl-3 pr-8 appearance-none rounded-lg border border-slate-200 bg-white focus:border-[#174EA6] outline-none"
                    >
                      <option value="">Select Course...</option>
                      {trainingCourses.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.code} — {c.title}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Session / Cohort Name"
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-slate-200 focus:border-[#174EA6] outline-none"
                  />
                  <input
                    type="date"
                    required
                    value={sessionStartDate}
                    onChange={(e) => setSessionStartDate(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                  <input
                    type="date"
                    required
                    value={sessionEndDate}
                    onChange={(e) => setSessionEndDate(e.target.value)}
                    className="h-9 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                  <div className="relative">
                    <select
                      value={sessionDelivery}
                      onChange={(e) =>
                        setSessionDelivery(e.target.value as 'In-Person' | 'Online' | 'Hybrid')
                      }
                      className="w-full h-9 pl-3 pr-8 appearance-none rounded-lg border border-slate-200 bg-white"
                    >
                      <option value="In-Person">In-Person</option>
                      <option value="Online">Online</option>
                      <option value="Hybrid">Hybrid</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={sessionCapacity}
                    onChange={(e) => setSessionCapacity(Number(e.target.value))}
                    className="h-9 px-3 rounded-lg border border-slate-200 font-mono"
                    placeholder="Max Capacity"
                  />
                </div>
                <button
                  type="submit"
                  disabled={trainingSaving || trainingCourses.length === 0}
                  className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Schedule Session
                </button>
              </form>
            </div>
          )}

          {trainingCourses.length > 0 && (
            <section className="bg-white rounded-xl border border-slate-200/90 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Course Catalog ({trainingCourses.length})
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                {trainingCourses.map((course) => (
                  <div
                    key={course.id}
                    className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-[11px] font-semibold text-[#174EA6] block">
                        {course.code}
                      </span>
                      <p className="font-semibold text-slate-900 truncate mt-0.5">{course.title}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {course.durationHours}h · {course.trainerProvider || 'Internal'} ·{' '}
                        {course.isActive ? 'Active' : 'Inactive'}
                      </p>
                    </div>
                    {isHrOrAdmin && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCourseId(course.id);
                            setCourseTitle(course.title);
                            setCourseCode(course.code);
                            setCourseProvider(course.trainerProvider || '');
                            setCourseDuration(course.durationHours || 4);
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-[#174EA6] hover:bg-white cursor-pointer"
                          title="Edit Course"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await trainingRepository.updateCourse?.(course.id, {
                                isActive: !course.isActive,
                              });
                              showSuccess(
                                course.isActive
                                  ? `Deactivated "${course.title}".`
                                  : `Activated "${course.title}".`
                              );
                              await loadData();
                            } catch (err: any) {
                              showError(err?.message || 'Unable to update course status.');
                            }
                          }}
                          className="h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          {course.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {trainingSessions.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200/90 px-6 py-12 text-center max-w-md mx-auto">
              <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                <GraduationCap className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">No training sessions scheduled</h3>
              <p className="text-xs text-slate-500 mt-1">
                Create a course above and schedule a cohort to enroll employees and track completions.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {trainingSessions.map((session) => {
                const isOpen = session.status !== 'Completed' && session.status !== 'Cancelled';
                const selectedEmpId = enrollEmployeeBySession[session.id] || '';
                return (
                  <div
                    key={session.id}
                    className="bg-white rounded-xl border border-slate-200/90 p-5 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-900 text-sm">
                            {session.sessionName}
                          </span>
                          {session.courseTitle && (
                            <span className="px-2 py-0.5 rounded-md bg-[#EFF6FF] text-[#174EA6] text-[11px] font-medium">
                              {session.courseTitle}
                            </span>
                          )}
                          <span className="text-xs text-slate-500">· {session.status}</span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                          {session.startDate} to {session.endDate} · {session.deliveryMethod} · Capacity{' '}
                          {session.enrolledCount ?? session.enrollments?.length ?? 0}/{session.maxCapacity}
                        </p>
                      </div>

                      {isHrOrAdmin && isOpen && (
                        <div className="flex items-center gap-2 flex-wrap">
                          <select
                            value={selectedEmpId}
                            onChange={(e) =>
                              setEnrollEmployeeBySession((prev) => ({
                                ...prev,
                                [session.id]: e.target.value,
                              }))
                            }
                            className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs bg-white"
                          >
                            <option value="">Enroll staff...</option>
                            {employees
                              .filter(
                                (emp) =>
                                  ![
                                    'Inactive',
                                    'Resigned',
                                    'Terminated',
                                    'Offboarded',
                                    'Suspended',
                                    'Retired',
                                  ].includes(emp.status || '')
                              )
                              .map((emp) => (
                                <option key={emp.id} value={String(emp.id)}>
                                  {emp.fullName} ({emp.staffId})
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            disabled={!selectedEmpId || trainingSaving}
                            onClick={async () => {
                              if (!selectedEmpId) return;
                              setTrainingSaving(true);
                              try {
                                await trainingRepository.enrollEmployee(session.id, Number(selectedEmpId));
                                setEnrollEmployeeBySession((prev) => ({ ...prev, [session.id]: '' }));
                                showSuccess('Staff member enrolled in training session.');
                                await loadData();
                              } catch (err: any) {
                                showError(err?.message || 'Unable to enroll employee.');
                              } finally {
                                setTrainingSaving(false);
                              }
                            }}
                            className="h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Enroll
                          </button>
                          {trainingRepository.updateSession && (
                            <button
                              type="button"
                              disabled={trainingSaving}
                              onClick={async () => {
                                setTrainingSaving(true);
                                try {
                                  await trainingRepository.updateSession?.(session.id, {
                                    status: 'Completed',
                                  });
                                  showSuccess(`Marked session "${session.sessionName}" Completed.`);
                                  await loadData();
                                } catch (err: any) {
                                  showError(err?.message || 'Unable to complete session.');
                                } finally {
                                  setTrainingSaving(false);
                                }
                              }}
                              className="h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                            >
                              Complete
                            </button>
                          )}
                          {trainingRepository.deleteSession && (
                            <button
                              type="button"
                              disabled={trainingSaving}
                              onClick={async () => {
                                setTrainingSaving(true);
                                try {
                                  await trainingRepository.deleteSession?.(session.id);
                                  showSuccess(`Cancelled session "${session.sessionName}".`);
                                  await loadData();
                                } catch (err: any) {
                                  showError(err?.message || 'Unable to cancel session.');
                                } finally {
                                  setTrainingSaving(false);
                                }
                              }}
                              className="h-8 px-2.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-medium cursor-pointer disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {session.enrollments && session.enrollments.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-100">
                        {session.enrollments.map((enr) => (
                          <div
                            key={enr.id}
                            className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70 flex items-center justify-between gap-2 text-xs"
                          >
                            <div>
                              <p className="font-medium text-slate-900">
                                {enr.employeeName || `Employee #${enr.employeeId}`}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                Status: <strong>{enr.status}</strong>
                                {enr.completionDate ? ` · Completed ${enr.completionDate}` : ''}
                              </p>
                            </div>
                            {isHrOrAdmin && enr.status !== 'Completed' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await trainingRepository.updateEmployeeTraining(enr.id, {
                                      status: 'Completed',
                                    });
                                    showSuccess(`Marked ${enr.employeeName || 'employee'} as Completed.`);
                                    await loadData();
                                  } catch (err: any) {
                                    showError(err?.message || 'Unable to update training status.');
                                  }
                                }}
                                className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Mark Completed
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: APPRAISAL FRAMEWORK */}
      {activeTab === 'framework' && (
        <div className="space-y-5">
          <section className="bg-white rounded-xl border border-slate-200/90 p-5 sm:p-6 space-y-4">
            <div>
              <h2 className="text-[15px] font-semibold text-slate-900">
                Bi-Annual Appraisal Weighting Model (100%)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 max-w-3xl">
                Every employee appraisal is calibrated across four weighted pillars defined by People, Culture &amp; Change.
              </p>
            </div>
            <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden flex gap-0.5">
              {APPRAISAL_PILLARS.map((p, idx) => (
                <div
                  key={p.code}
                  style={{ width: `${p.weight}%` }}
                  className={`h-full ${WEIGHT_SEGMENT_SHADES[idx]}`}
                  title={`${p.title} (${p.weight}%)`}
                />
              ))}
            </div>
          </section>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {APPRAISAL_PILLARS.map((pillar, idx) => (
              <div
                key={pillar.code}
                className="bg-white rounded-xl border border-slate-200/90 p-5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <span className={`w-2 h-2 rounded-full ${WEIGHT_SEGMENT_SHADES[idx]}`} />
                    <span>
                      {pillar.code} · {pillar.weight}%
                    </span>
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">
                    {pillar.tag}
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-slate-900">{pillar.title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed">{pillar.description}</p>
                <ul className="text-xs text-slate-600 space-y-1.5 pt-1 border-t border-slate-100">
                  {pillar.bullets.map((b) => (
                    <li key={b} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#174EA6] shrink-0 mt-0.5" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: STRATEGIC OKRs */}
      {activeTab === 'okrs' && (
        <div className="space-y-4">
          {(() => {
            const approvedCount = reviews.filter((r) => r.status === 'APPROVED').length;
            const totalReviews = reviews.length;
            const approvalPct = totalReviews > 0 ? Math.round((approvedCount / totalReviews) * 100) : 0;
            const scoredReviews = reviews.filter(
              (r) => r.finalRating !== null && r.finalRating !== undefined
            );
            const avgRating =
              scoredReviews.length > 0
                ? scoredReviews.reduce((s, r) => s + Number(r.finalRating || 0), 0) / scoredReviews.length
                : 0;
            const totalSessions = trainingSessions.length;
            const completedSessions = trainingSessions.filter((s) => s.status === 'Completed').length;
            const activeKpis = kpis.filter((k) => k.isActive !== false);

            const liveObjectives = [
              {
                title: 'Cycle Appraisal Completion & Sign-Off',
                category: 'Performance Governance',
                progress: approvalPct,
                dueDate: `${approvedCount} / ${totalReviews} Approved`,
                keyResults: [
                  `${reviews.filter((r) => r.status === 'EVALUATED').length} reviews evaluated awaiting HR final sign-off`,
                  `${reviews.filter((r) => r.status === 'IN_PROGRESS' || r.status === 'SUBMITTED').length} reviews open for supervisor scoring`,
                ],
              },
              {
                title: 'Weighted KPI Benchmark Attainment',
                category: 'Active KPI Framework',
                progress: Math.min(100, Math.round((avgRating / 5) * 100)),
                dueDate: scoredReviews.length > 0 ? `${avgRating.toFixed(2)} Avg Score` : 'No scores yet',
                keyResults:
                  activeKpis.length > 0
                    ? activeKpis
                        .slice(0, 3)
                        .map(
                          (k) =>
                            `${k.indicator} (${Number(k.weight)}% weight · scale ${k.minRating}–${k.maxRating})`
                        )
                    : ['Configure active KPIs in the KPI Library tab to track weighted deliverables.'],
              },
              {
                title: 'Workforce Learning & Capability Growth',
                category: 'Training & Development',
                progress: totalSessions > 0 ? Math.round((completedSessions / totalSessions) * 100) : 0,
                dueDate: `${completedSessions} / ${totalSessions} Sessions Done`,
                keyResults: [
                  `${trainingCourses.filter((c) => c.isActive !== false).length} active training courses published in catalog`,
                  `${trainingSessions.reduce((sum, s) => sum + Number(s.enrolledCount ?? s.enrollments?.length ?? 0), 0)} total staff enrollments across sessions`,
                ],
              },
            ];

            return liveObjectives.map((obj) => (
              <div
                key={obj.title}
                className="bg-white rounded-xl border border-slate-200/90 p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-[11px] font-medium text-[#174EA6] block">{obj.category}</span>
                    <h3 className="text-sm font-semibold text-slate-900 mt-0.5">{obj.title}</h3>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-base font-bold text-slate-900 tabular-nums">
                      {obj.progress}%
                    </span>
                    <span className="text-[11px] text-slate-500 block font-mono">{obj.dueDate}</span>
                  </div>
                </div>

                <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-[#174EA6] h-2 rounded-full transition-all"
                    style={{ width: `${obj.progress}%` }}
                  />
                </div>

                <div className="space-y-1.5 pt-1">
                  {obj.keyResults.map((kr) => (
                    <div key={kr} className="flex items-center gap-2 text-xs text-slate-600">
                      <Target className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>{kr}</span>
                    </div>
                  ))}
                </div>
              </div>
            ));
          })()}
        </div>
      )}

      {/* MODAL 1: CREATE / EDIT KPI */}
      {isKpiModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editingKpiId ? 'Edit KPI Indicator' : 'Create New KPI'}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsKpiModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in"
        >
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {editingKpiId ? 'Edit KPI Indicator' : 'Create New KPI'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Define measurable indicators linked to role job descriptions.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close KPI modal"
                onClick={() => setIsKpiModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveKpi} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}
              <div>
                <label className="block text-slate-700 font-medium mb-1.5">
                  Performance Indicator / Goal *
                </label>
                <textarea
                  rows={2}
                  required
                  value={kpiIndicator}
                  onChange={(e) => setKpiIndicator(e.target.value)}
                  placeholder="e.g. Ensure 99.5% biometric attendance synchronisation across all devices"
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 focus:border-[#174EA6] outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1.5">
                  Linked Job Description / Role
                </label>
                <div className="relative">
                  <select
                    value={kpiJobTitleId}
                    onChange={(e) => {
                      setKpiJobTitleId(e.target.value);
                      const found = jobTitles.find((jt) => String(jt.id) === e.target.value);
                      setKpiJobRole(found ? found.title : 'All Roles / General');
                    }}
                    data-testid="kpi-job-title-select"
                    className="w-full h-10 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 bg-white text-slate-900 font-medium focus:border-[#174EA6] outline-none cursor-pointer"
                  >
                    <option value="">All Roles / General Organizational KPI</option>
                    {jobTitles.map((jt) => (
                      <option key={jt.id} value={String(jt.id)}>
                        {jt.title}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Min Scale</label>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={kpiMinRating}
                    onChange={(e) => setKpiMinRating(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Max Scale</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={kpiMaxRating}
                    onChange={(e) => setKpiMaxRating(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Weight (%)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={kpiWeight}
                    onChange={(e) => setKpiWeight(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono font-semibold text-[#174EA6]"
                  />
                </div>
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setIsKpiModalOpen(false)}
                  className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  {editingKpiId ? 'Save Changes' : 'Create KPI'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: INITIATE APPRAISAL REVIEW */}
      {isInitiateReviewModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Initiate Employee Appraisal"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsInitiateReviewModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in"
        >
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between shrink-0">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Initiate Employee Appraisal</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Assign review cycle dates and 100%-weighted KPI deliverables.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close appraisal modal"
                onClick={() => setIsInitiateReviewModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleInitiateReview} className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
              {modalError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Employee *</label>
                  <div className="relative">
                    <select
                      value={targetEmployeeId}
                      onChange={(e) => handleSelectTargetEmployee(e.target.value)}
                      className="w-full h-10 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 text-slate-900 font-medium bg-white focus:border-[#174EA6] outline-none cursor-pointer"
                    >
                      {employees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.fullName} ({emp.staffId})
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Evaluating Supervisor *</label>
                  <div className="relative">
                    <select
                      value={targetReviewerId}
                      onChange={(e) => setTargetReviewerId(e.target.value)}
                      className="w-full h-10 pl-3 pr-9 appearance-none rounded-lg border border-slate-200 text-slate-900 font-medium bg-white focus:border-[#174EA6] outline-none cursor-pointer"
                    >
                      {(directoryEmployees.length > 0 ? directoryEmployees : employees).map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.fullName} ({emp.staffId})
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Period Start</label>
                  <input
                    type="date"
                    required
                    value={reviewPeriodStart}
                    onChange={(e) => setReviewPeriodStart(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Period End</label>
                  <input
                    type="date"
                    required
                    value={reviewPeriodEnd}
                    onChange={(e) => setReviewPeriodEnd(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1.5">Due Date</label>
                  <input
                    type="date"
                    required
                    value={reviewDueDate}
                    onChange={(e) => setReviewDueDate(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 font-mono"
                  />
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="font-medium text-slate-700">Assigned KPIs &amp; CGCC Appraisal Sections (Must Total 100%)</label>
                  <div className="flex items-center gap-2">
                    {Math.abs(totalAssignedWeight - 100) > 0.01 && assignedKpiIds.length > 0 && (
                      <button
                        type="button"
                        onClick={handleAutoBalanceWeights}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#174EA6] hover:underline cursor-pointer"
                      >
                        <Scale className="w-3 h-3" />
                        <span>Auto-Balance to 100%</span>
                      </button>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold border tabular-nums ${
                        Math.abs(totalAssignedWeight - 100) < 0.01
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {totalAssignedWeight.toFixed(0)}% / 100%
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <button
                    type="button"
                    disabled={isApplyingPreset}
                    onClick={() => void handleLoadCgccAppraisalPreset()}
                    data-testid="load-cgcc-appraisal-preset-btn"
                    className="h-7 px-2.5 rounded-md bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#174EA6] border border-[#BFDBFE] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50"
                  >
                    <Award className="w-3 h-3" />
                    <span>{isApplyingPreset ? 'Loading Form...' : 'Load CGCC 4-Section Form (20/40/20/20)'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleMatchEmployeeJdKpis}
                    className="h-7 px-2.5 rounded-md bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <Briefcase className="w-3 h-3 text-slate-500" />
                    <span>Match Job Description KPIs</span>
                  </button>
                </div>
                <div className="flex items-center gap-2 mb-2">
                  <input
                    type="text"
                    value={customGoalTitle}
                    onChange={(e) => setCustomGoalTitle(e.target.value)}
                    placeholder="Add bespoke employee goal for this cycle..."
                    className="flex-1 h-8 px-2.5 rounded-md border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-[#174EA6] outline-none"
                  />
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={customGoalWeight}
                    onChange={(e) => setCustomGoalWeight(Number(e.target.value))}
                    aria-label="Custom goal weight percentage"
                    className="w-16 h-8 px-2 rounded-md border border-slate-200 text-right font-mono font-semibold bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddInlineEmployeeGoal()}
                    disabled={!customGoalTitle.trim()}
                    className="h-8 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 shrink-0"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Goal</span>
                  </button>
                </div>
                <div className="space-y-1.5 max-h-48 overflow-y-auto p-2.5 border border-slate-200 rounded-lg bg-slate-50">
                  {kpis
                    .filter((k) => k.isActive !== false)
                    .map((k) => {
                      const checked = assignedKpiIds.includes(k.id);
                      const weightVal = assignedWeights[k.id] ?? Number(k.weight ?? 25);
                      return (
                        <div
                          key={k.id}
                          className="flex items-center justify-between gap-2 p-2 rounded-md bg-white border border-slate-200/70"
                        >
                          <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setAssignedKpiIds([...assignedKpiIds, k.id]);
                                  setAssignedWeights((prev) => ({
                                    ...prev,
                                    [k.id]: prev[k.id] ?? Number(k.weight ?? 25),
                                  }));
                                } else {
                                  setAssignedKpiIds(assignedKpiIds.filter((id) => id !== k.id));
                                }
                              }}
                              className="rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                            />
                            <span className="text-slate-800 font-medium truncate">{k.indicator}</span>
                          </label>
                          {checked && (
                            <div className="flex items-center gap-1 shrink-0">
                              <input
                                type="number"
                                min={1}
                                max={100}
                                step="0.5"
                                value={weightVal}
                                onChange={(e) =>
                                  setAssignedWeights((prev) => ({
                                    ...prev,
                                    [k.id]: Number(e.target.value),
                                  }))
                                }
                                aria-label={`Weight for ${k.indicator}`}
                                className="w-16 h-7 px-2 rounded border border-slate-200 text-right font-mono font-semibold bg-white"
                              />
                              <span className="text-slate-500 font-medium">%</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setIsInitiateReviewModalOpen(false)}
                  className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  Initiate Review
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: SCORE KPIs & ADD JUSTIFICATION */}
      {selectedReviewForScoring && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-2xl max-w-2xl w-full overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between shrink-0">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Appraisal Evaluation &amp; Weighted Scoring
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedReviewForScoring.employeeName || `Employee #${selectedReviewForScoring.employeeId}`} · Evaluator: {currentUser.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReviewForScoring(null)}
                aria-label="Close scoring modal"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitScore} className="p-5 sm:p-6 overflow-y-auto flex-1 space-y-5 text-xs">
              {modalError && (
                <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              {/* Live Weighted Score Gauge */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-medium text-slate-500 block">
                    Calculated Overall Weighted Score
                  </span>
                  <div className="flex items-baseline gap-2 mt-1">
                    <span className="text-2xl font-bold text-[#174EA6] tabular-nums">
                      {liveWeightedScore}
                    </span>
                    <span className="text-xs text-slate-500 font-mono">
                      / {Math.max(5, ...Object.values(scoringRatings).map((s) => Number(s.maxRating || 5))).toFixed(1)}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 ml-1">
                      · {liveTotalScoringWeight.toFixed(0)}% weight sum
                    </span>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#174EA6]/20 font-semibold text-xs self-start sm:self-auto">
                  {Number(liveWeightedScore) >= 4.5
                    ? 'Exceptional Exceeds'
                    : Number(liveWeightedScore) >= 3.8
                      ? 'Strong Performance'
                      : 'Meets Expectations'}
                </span>
              </div>

              {/* Deliverable Rating Cards */}
              <div className="space-y-3">
                {Object.entries(scoringRatings).map(([key, item]) => {
                  const idx = Number(key);
                  const scaleRange = Array.from(
                    { length: Math.max(1, item.maxRating - item.minRating + 1) },
                    (_, i) => item.minRating + i
                  );
                  return (
                    <div
                      key={idx}
                      className="p-4 rounded-xl border border-slate-200/90 bg-white space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-slate-900 text-xs leading-snug">
                          {item.title}
                        </span>
                        <span className="text-[11px] font-mono font-semibold text-[#174EA6] bg-[#EFF6FF] px-2 py-0.5 rounded-md shrink-0 tabular-nums">
                          {item.weight}%
                        </span>
                      </div>

                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-1">
                          {scaleRange.map((val) => {
                            const selected = item.score === val;
                            return (
                              <button
                                key={val}
                                type="button"
                                onClick={() =>
                                  setScoringRatings({
                                    ...scoringRatings,
                                    [idx]: { ...item, score: val },
                                  })
                                }
                                className={`w-8 h-8 rounded-lg font-mono text-xs font-semibold border transition-colors cursor-pointer ${
                                  selected
                                    ? 'bg-[#174EA6] text-white border-[#174EA6]'
                                    : item.score > val
                                      ? 'bg-[#EFF6FF] text-[#174EA6] border-[#174EA6]/25'
                                      : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                                }`}
                              >
                                {val}
                              </button>
                            );
                          })}
                        </div>
                        <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                          {item.score}.0 / {item.maxRating}.0
                        </span>
                      </div>

                      <div>
                        <label className="block text-slate-600 font-medium mb-1 text-[11px]">
                          Score Justification / Deliverable Evidence *
                        </label>
                        <input
                          type="text"
                          required
                          value={item.comment}
                          onChange={(e) =>
                            setScoringRatings({
                              ...scoringRatings,
                              [idx]: { ...item, comment: e.target.value },
                            })
                          }
                          placeholder="Provide specific deliverable evidence or justification..."
                          className="w-full h-9 px-3 border border-slate-200 rounded-lg text-slate-900 text-xs focus:border-[#174EA6] outline-none"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1.5">
                  Overall Appraisal Feedback &amp; Development Recommendations *
                </label>
                <textarea
                  rows={3}
                  required
                  value={scoringReviewerComments}
                  onChange={(e) => setScoringReviewerComments(e.target.value)}
                  placeholder="Summarize the employee's performance deliverables and areas for development..."
                  className="w-full p-2.5 rounded-lg border border-slate-200 text-slate-900 text-xs focus:border-[#174EA6] outline-none"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setSelectedReviewForScoring(null)}
                  className="h-9 px-4 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingScore}
                  className="h-9 px-5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg transition-colors disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isSubmittingScore ? 'Saving Evaluation...' : 'Save & Submit Appraisal Score'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default PerformanceView;
