import React, { useState, useEffect, useCallback } from 'react';
import {
  UserPlus,
  CheckCircle2,
  Circle,
  Clock,
  Laptop,
  Building2,
  Calendar,
  FileText,
  ShieldCheck,
  Users,
  Briefcase,
  ChevronRight,
  Eye,
  X,
  Filter,
  Search,
  Check,
  AlertCircle,
  Gift,
  CreditCard,
  HeartHandshake,
  FileCheck2,
  Send,
  Plus,
  Bell,
  Table as TableIcon,
  LayoutGrid,
  AlertTriangle,
  Printer,
  Sparkles,
  Info,
  MoreHorizontal,
  RotateCw,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  ExternalLink,
  Layers,
  ListChecks,
  Trash2,
  Edit2,
  Lock,
  RefreshCw,
  Upload,
  Download,
} from 'lucide-react';
import {
  OnboardingJourney,
  OnboardingDepartment,
  OnboardingTimeline,
  OnboardingTask,
  OnboardingChecklistTemplate,
  Employee,
} from '../../types';
import { talentRepository, employeeRepository, auditRepository } from '../../services';
import { useAuth } from '../../context/AuthContext';
import { isHrOrAdminUser } from '../../utils/rbac';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { ChevronStepper } from '../common/ChevronStepper';
import {
  parseOnboardingChecklistFile,
  parseOnboardingChecklistWorkbook,
  generateSampleOnboardingCsv,
  generateSampleOnboardingXlsx,
} from '../../utils/checklistParser';

interface TemplateDraftTask {
  id: string;
  title: string;
  department: OnboardingDepartment;
  timeline: OnboardingTimeline;
  assignedRole?: string;
  dueDate?: string;
  dependsOnTaskIds?: string[];
  requiredDocument?: string;
}

const DEFAULT_ROLE_FOR_DEPT: Record<string, string> = {
  Manager: 'Line Manager',
  PCCM: 'PCCM / HR Coordinator',
  'Human Resources': 'PCCM / HR Coordinator',
  IT: 'IT Systems Lead',
  Finance: 'Finance & Payroll Officer',
  Mentor: 'Onboarding Buddy / Mentor',
  Operations: 'Operations Coordinator',
};

function formatCompletedAt(raw?: string | null): string {
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw.slice(0, 10);
  }
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const OnboardingView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();
  const [journeys, setJourneys] = useState<OnboardingJourney[]>([]);
  const [selectedJourneyId, setSelectedJourneyId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<
    'schedule' | 'milestones' | 'documents' | 'orientation' | 'accountability' | 'welcome-email'
  >('schedule');
  const [mainTab, setMainTab] = useState<'employee_onboardings' | 'onboarding_checklists'>('employee_onboardings');
  const [onboardingViewMode, setOnboardingViewMode] = useState<'roster' | 'detail'>('roster');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('table');
  const [checklistFilter, setChecklistFilter] = useState<string>('All');
  const [checklistTemplates, setChecklistTemplates] = useState<OnboardingChecklistTemplate[]>([]);
  const [employeesList, setEmployeesList] = useState<Employee[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isStartOnboardingModalOpen, setIsStartOnboardingModalOpen] = useState(false);
  const [isAddChecklistModalOpen, setIsAddChecklistModalOpen] = useState(false);
  const [actionMenuOpenId, setActionMenuOpenId] = useState<string | null>(null);

  // Start Onboarding Form state
  const [startEmployeeId, setStartEmployeeId] = useState('');
  const [startChecklistId, setStartChecklistId] = useState('');
  const [startDateInput, setStartDateInput] = useState(() => new Date().toISOString().slice(0, 10));
  const [startOnboardingStep, setStartOnboardingStep] = useState<number>(1);
  const [selectedMilestonePhase, setSelectedMilestonePhase] = useState<number | null>(null);

  // Add/Edit Checklist Template Form state
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingTemplateVersion, setEditingTemplateVersion] = useState<number | undefined>(undefined);
  const [newChecklistTitle, setNewChecklistTitle] = useState('');
  const [newChecklistCategory, setNewChecklistCategory] = useState<OnboardingChecklistTemplate['category']>('General');
  const [newChecklistTarget, setNewChecklistTarget] = useState('');
  const [newChecklistDuration, setNewChecklistDuration] = useState('1 Month');
  const [newChecklistDesc, setNewChecklistDesc] = useState('');
  const [templateCustomTasks, setTemplateCustomTasks] = useState<TemplateDraftTask[]>([]);
  const [newTaskInputTitle, setNewTaskInputTitle] = useState('');
  const [newTaskInputDept, setNewTaskInputDept] = useState<OnboardingDepartment>('PCCM');
  const [newTaskInputTimeline, setNewTaskInputTimeline] = useState<OnboardingTimeline>('Day 1');
  const [checklistUploadError, setChecklistUploadError] = useState<string | null>(null);
  const [checklistUploadWarnings, setChecklistUploadWarnings] = useState<string[]>([]);
  const [uploadedChecklistFileName, setUploadedChecklistFileName] = useState<string | null>(null);
  const [newTaskInputDepId, setNewTaskInputDepId] = useState<string>('');

  const [departmentFilter, setDepartmentFilter] = useState<'All' | OnboardingDepartment>('All');
  const [timelineFilter, setTimelineFilter] = useState<'All' | string>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Pending' | 'Completed' | 'Flagged'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isSopModalOpen, setIsSopModalOpen] = useState(false);
  const [isNewTaskModalOpen, setIsNewTaskModalOpen] = useState(false);
  const [isProbationModalOpen, setIsProbationModalOpen] = useState(false);
  const [probationDecision, setProbationDecision] = useState<'CONFIRM' | 'EXTEND' | 'REJECT'>('CONFIRM');
  const [probationNotes, setProbationNotes] = useState('');
  const [probationExtensionMonths, setProbationExtensionMonths] = useState<number>(3);
  const [probationConfirmationDate, setProbationConfirmationDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [isSubmittingProbation, setIsSubmittingProbation] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastIsError, setToastIsError] = useState(false);

  // New task form state
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskDept, setNewTaskDept] = useState<OnboardingDepartment>('PCCM');
  const [newTaskTimeline, setNewTaskTimeline] = useState<OnboardingTimeline>('Week 1');
  const [newTaskRole, setNewTaskRole] = useState<'PCCM' | 'Department Head' | 'Employee' | 'ICT' | 'Finance' | 'Mentor'>('PCCM');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');
  const [newTaskDueDate, setNewTaskDueDate] = useState('');
  const [newTaskIsConditional, setNewTaskIsConditional] = useState(false);
  const [newTaskConditionNote, setNewTaskConditionNote] = useState('');
  const [newTaskRequiresHr, setNewTaskRequiresHr] = useState(false);
  const [newTaskDependsOnIds, setNewTaskDependsOnIds] = useState<string[]>([]);

  const showToast = (msg: string, isError = false) => {
    setToastIsError(isError);
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 5000);
  };

  const errorMessage = (error: unknown): string => {
    const raw = error instanceof Error ? error.message : 'The request failed.';
    if (raw.toLowerCase().includes('conflict') || raw.toLowerCase().includes('modified by another user')) {
      return `${raw} Reloading latest onboarding state...`;
    }
    return raw;
  };

  const formatDateDisplay = (dateStr?: string) => {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return dateStr;
  };

  const loadData = useCallback(async () => {
    setIsLoading(true);
    const results = await Promise.allSettled([
      talentRepository.getOnboardingJourneys(),
      employeeRepository.getAll(),
      talentRepository.getChecklistTemplates
        ? talentRepository.getChecklistTemplates()
        : Promise.reject(new Error('Checklist template persistence is unavailable.')),
    ]);
    const failures: string[] = [];
    const [journeyResult, employeeResult, templateResult] = results;
    if (journeyResult.status === 'fulfilled') {
      setJourneys(journeyResult.value);
      setSelectedJourneyId((prev) => {
        if (journeyResult.value.length === 0) return '';
        if (prev && journeyResult.value.some((journey) => journey.id === prev)) return prev;
        return journeyResult.value[0].id;
      });
    } else failures.push(`Onboarding journeys: ${errorMessage(journeyResult.reason)}`);
    if (employeeResult.status === 'fulfilled') setEmployeesList(employeeResult.value);
    else failures.push(`Employees: ${errorMessage(employeeResult.reason)}`);
    if (templateResult.status === 'fulfilled') setChecklistTemplates(templateResult.value);
    else failures.push(`Checklist templates: ${errorMessage(templateResult.reason)}`);
    setLoadError(failures.length ? failures.join(' ') : null);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeTable('onboarding_journeys', () => {
    void loadData();
  });

  useRealtimeTable('onboarding_checklist_templates', () => {
    void loadData();
  });

  const currentJourney = journeys.find((j) => j.id === selectedJourneyId) || journeys[0];

  const handleToggleTask = async (journeyId: string, taskId: string, currentVal: boolean) => {
    const journeyObj = journeys.find((j) => j.id === journeyId);
    try {
      const updated = await talentRepository.toggleTaskCompletion(
        journeyId,
        taskId,
        !currentVal,
        journeyObj?.version
      );
      setJourneys((previous) => previous.map((journey) => (journey.id === journeyId ? updated : journey)));
      await auditRepository.logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Talent & Onboarding',
        action: !currentVal ? 'Completed Onboarding Task' : 'Unchecked Onboarding Task',
        recordAffectedId: journeyId,
        recordAffectedTitle: `Journey for ${updated.employeeName}`,
        previousValue: currentVal ? 'Done' : 'Pending',
        newValue: !currentVal ? 'Done' : 'Pending',
        severity: 'Info',
      });
      showToast(!currentVal ? 'Task confirmed as completed.' : 'Task reverted to pending.');
    } catch (error) {
      const msg = errorMessage(error);
      showToast(`Task update failed: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  const handleToggleDocument = async (docId: string, currentVal: boolean) => {
    if (!currentJourney) return;
    try {
      if (!talentRepository.toggleDocumentSubmission) throw new Error('Document status persistence is unavailable.');
      const updated = await talentRepository.toggleDocumentSubmission(
        currentJourney.id,
        docId,
        !currentVal,
        currentJourney.version
      );
      setJourneys((previous) => previous.map((journey) => (journey.id === currentJourney.id ? updated : journey)));
      showToast(!currentVal ? 'Document marked as received.' : 'Document marked as pending.');
    } catch (error) {
      const msg = errorMessage(error);
      showToast(`Document update failed: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  const handleToggleOrientation = async (itemId: string, currentVal: boolean) => {
    if (!currentJourney) return;
    try {
      if (!talentRepository.toggleOrientationItem) throw new Error('Orientation status persistence is unavailable.');
      const updated = await talentRepository.toggleOrientationItem(
        currentJourney.id,
        itemId,
        !currentVal,
        currentJourney.version
      );
      setJourneys((previous) => previous.map((journey) => (journey.id === currentJourney.id ? updated : journey)));
      showToast(!currentVal ? 'Orientation step verified.' : 'Orientation step reverted.');
    } catch (error) {
      const msg = errorMessage(error);
      showToast(`Orientation update failed: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  const handleSubmitProbationDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentJourney || isSubmittingProbation) return;
    if (!probationNotes.trim() || probationNotes.trim().length < 3) {
      showToast('Please enter justification notes (at least 3 characters) for the probation decision.', true);
      return;
    }
    if (!talentRepository.decideProbation) {
      showToast('Probation decision service is unavailable.', true);
      return;
    }

    setIsSubmittingProbation(true);
    try {
      const updated = await talentRepository.decideProbation(currentJourney.id, {
        decision: probationDecision,
        notes: probationNotes.trim(),
        ...(probationDecision === 'CONFIRM' ? { confirmationDate: probationConfirmationDate } : {}),
        ...(probationDecision === 'EXTEND' ? { extensionMonths: probationExtensionMonths } : {}),
        version: currentJourney.version,
      });
      setJourneys((previous) =>
        previous.map((journey) => (journey.id === currentJourney.id ? updated : journey))
      );
      await auditRepository
        .logAction({
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentRole,
          module: 'Talent & Onboarding',
          action: `Probation Decision: ${probationDecision}`,
          recordAffectedId: currentJourney.id,
          recordAffectedTitle: `${currentJourney.employeeName} (${currentJourney.staffId})`,
          previousValue: currentJourney.probationStatus || 'in_progress',
          newValue: updated.probationStatus || probationDecision.toLowerCase(),
          severity: probationDecision === 'REJECT' ? 'Warning' : 'Info',
        })
        .catch(() => {});
      setIsProbationModalOpen(false);
      setProbationNotes('');
      showToast(
        probationDecision === 'CONFIRM'
          ? `${currentJourney.employeeName} confirmed to permanent employment.`
          : probationDecision === 'EXTEND'
            ? `Probation extended by ${probationExtensionMonths} month(s) for ${currentJourney.employeeName}.`
            : `Probation ended for ${currentJourney.employeeName}.`
      );
    } catch (error) {
      const msg = errorMessage(error);
      showToast(`Probation decision failed: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    } finally {
      setIsSubmittingProbation(false);
    }
  };

  const handleSendReminder = async (task: OnboardingTask) => {
    if (!currentJourney) return;
    try {
      if (!talentRepository.sendTaskReminder) throw new Error('Reminder delivery is not configured. No reminder was sent.');
      const sent = await talentRepository.sendTaskReminder(currentJourney.id, task.id);
      if (!sent) throw new Error('The reminder service did not confirm delivery.');
      if (typeof sent === 'object' && sent !== null && 'id' in sent) {
        setJourneys((previous) =>
          previous.map((journey) => (journey.id === currentJourney.id ? sent : journey))
        );
      } else {
        const updatedTasks = currentJourney.tasks.map((item) =>
          item.id === task.id ? { ...item, reminderSentAt: new Date().toISOString() } : item
        );
        setJourneys((previous) =>
          previous.map((journey) => (journey.id === currentJourney.id ? { ...journey, tasks: updatedTasks } : journey))
        );
      }
      showToast(`Reminder sent to ${task.assignedToName || task.assignedRole} for "${task.title}".`);
    } catch (error) {
      showToast(`Reminder failed: ${errorMessage(error)}`, true);
    }
  };

  const handleSendBulkReminders = async (targetJourneyId?: string) => {
    const journey = targetJourneyId ? journeys.find((j) => j.id === targetJourneyId) : currentJourney;
    if (!journey) return;
    try {
      if (!talentRepository.sendBulkTaskReminders) {
        throw new Error('Bulk reminder delivery is unavailable.');
      }
      const res = await talentRepository.sendBulkTaskReminders(journey.id);
      setJourneys((previous) => previous.map((j) => (j.id === journey.id ? res.journey : j)));
      if (res.remindedCount === 0) {
        showToast(`All onboarding tasks for ${journey.employeeName} are already completed.`);
      } else {
        showToast(`Sent ${res.remindedCount} stakeholder reminders for ${journey.employeeName}'s pending tasks.`);
      }
    } catch (error) {
      showToast(`Bulk reminder failed: ${errorMessage(error)}`, true);
    }
  };

  const handleReorderJourneyTask = async (taskId: string, direction: 'up' | 'down') => {
    if (!currentJourney || !talentRepository.reorderOnboardingTasks) return;
    const tasks = [...currentJourney.tasks];
    const index = tasks.findIndex((t) => t.id === taskId);
    if (index < 0) return;
    const targetIdx = direction === 'up' ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= tasks.length) return;
    const [moved] = tasks.splice(index, 1);
    tasks.splice(targetIdx, 0, moved);
    const taskIds = tasks.map((t) => t.id);

    try {
      const updated = await talentRepository.reorderOnboardingTasks(
        currentJourney.id,
        taskIds,
        currentJourney.version
      );
      setJourneys((previous) => previous.map((j) => (j.id === currentJourney.id ? updated : j)));
      showToast(`Moved "${moved.title}" ${direction}.`);
    } catch (error) {
      const msg = errorMessage(error);
      showToast(`Reorder failed: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim() || !currentJourney) {
      showToast('Enter a task title before saving.', true);
      return;
    }

    const taskPayload: Omit<OnboardingTask, 'id' | 'isCompleted'> = {
      title: newTaskTitle.trim(),
      description: newTaskDesc.trim() || newTaskTitle.trim(),
      department: newTaskDept,
      timeline: newTaskTimeline,
      assignedRole: newTaskRole,
      assignedToName: newTaskAssignee.trim() || undefined,
      dueDate: newTaskDueDate.trim() || newTaskTimeline,
      isConditional: newTaskIsConditional,
      conditionNote: newTaskConditionNote.trim() || undefined,
      requiresHrConfirmation: newTaskRequiresHr,
      dependsOnTaskIds: newTaskDependsOnIds,
    };

    try {
      if (!talentRepository.createOnboardingTask) throw new Error('Onboarding task persistence is unavailable.');
      const updated = await talentRepository.createOnboardingTask(
        currentJourney.id,
        taskPayload,
        currentJourney.version
      );
      setJourneys((previous) => previous.map((journey) => (journey.id === currentJourney.id ? updated : journey)));
      setNewTaskTitle('');
      setNewTaskDesc('');
      setNewTaskAssignee('');
      setNewTaskDueDate('');
      setNewTaskIsConditional(false);
      setNewTaskConditionNote('');
      setNewTaskRequiresHr(false);
      setNewTaskDependsOnIds([]);
      setIsNewTaskModalOpen(false);
      showToast('New onboarding task saved.');
    } catch (error) {
      const msg = errorMessage(error);
      showToast(`Onboarding task could not be saved: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  const handleSaveNewOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startEmployeeId) {
      showToast('Please select an employee to onboard.');
      return;
    }
    if (!startChecklistId) {
      showToast('Please select an onboarding checklist template.');
      return;
    }

    if (!startDateInput) {
      showToast('Select an onboarding start date.', true);
      return;
    }
    const employee = employeesList.find((item) => String(item.id) === String(startEmployeeId));
    const template = checklistTemplates.find((item) => String(item.id) === String(startChecklistId));
    if (!employee || !template) {
      showToast('Please select both a valid employee and checklist template.');
      return;
    }

    const journeyRequest: OnboardingJourney = {
      id: '',
      employeeId: employee.id,
      employeeName: employee.fullName,
      staffId: employee.staffId,
      jobTitle: employee.jobTitle,
      entityName: employee.entityName,
      departmentName: employee.departmentName,
      startDate: startDateInput,
      checklistId: template.id,
      checklistTitle: template.title,
      overallProgressPercent: 0,
      status: 'In Progress',
      avatarUrl: employee.profilePhoto,
      mentorName: employee.managerName || '',
      mentorBuddyName: '',
      teamRoster: {
        managerName: employee.managerName || '',
        pccmOfficerName: '',
        itLeadName: '',
        financeLeadName: '',
        mentorBuddyName: '',
      },
      requiredDocuments: [],
      orientationItems: [],
      tasks: template.tasks || [],
    };

    try {
      if (!talentRepository.createOnboardingJourney) throw new Error('Onboarding journey persistence is unavailable.');
      const newJourney = await talentRepository.createOnboardingJourney(journeyRequest);
      setJourneys((previous) => [newJourney, ...previous]);
      setSelectedJourneyId(newJourney.id);
      setIsStartOnboardingModalOpen(false);
      setStartEmployeeId('');
      setStartChecklistId('');
      setStartDateInput(new Date().toISOString().slice(0, 10));
      setMainTab('employee_onboardings');
      setOnboardingViewMode('detail');
      await auditRepository.logAction({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentRole,
        module: 'Talent & Onboarding',
        action: 'Initiated Onboarding Journey',
        recordAffectedId: newJourney.id,
        recordAffectedTitle: `Onboarding for ${newJourney.employeeName} (${newJourney.checklistTitle})`,
        newValue: 'In Progress',
        severity: 'Info',
      });
      showToast(`Onboarding journey saved for ${newJourney.employeeName}.`);
    } catch (error) {
      showToast(`Onboarding journey could not be saved: ${errorMessage(error)}`, true);
    }
  };

  const handleLoadCgccStandardTasks = () => {
    setNewChecklistTitle('The Citadel Global Community Church — Standard Onboarding Checklist');
    setNewChecklistCategory('General');
    setNewChecklistTarget('All Citadel Employees & Ministers');
    setNewChecklistDuration('3 Months');
    setNewChecklistDesc(
      'Official induction schedule and task allocation breakdown coordinated by the Onboarding Team (PCCM, Line Manager, IT, Finance, Mentor). Approved 30 March 2024.'
    );

    setTemplateCustomTasks([
      // Manager Tasks (6)
      { id: 'tpl-sop-01', title: 'Send welcome email introducing new hire', department: 'Manager', timeline: 'Day 1', assignedRole: 'Line Manager', dueDate: 'Day 1', dependsOnTaskIds: ['tpl-sop-16'] },
      { id: 'tpl-sop-02', title: 'Coordinate welcome meeting to kick off first day and introduce team', department: 'Manager', timeline: 'Day 1', assignedRole: 'Line Manager', dueDate: 'Day 1', dependsOnTaskIds: [] },
      { id: 'tpl-sop-03', title: 'Assign new hire a mentor and/or onboarding buddy', department: 'Manager', timeline: 'Day 1', assignedRole: 'Line Manager', dueDate: 'Day 1', dependsOnTaskIds: [] },
      { id: 'tpl-sop-04', title: 'Schedule first day meetings and introduction calls', department: 'Manager', timeline: 'Day 1', assignedRole: 'Line Manager', dueDate: 'Day 1', dependsOnTaskIds: ['tpl-sop-02'] },
      { id: 'tpl-sop-05', title: 'Give introduction to ministry, role expectations and KPIs', department: 'Manager', timeline: 'Day 2', assignedRole: 'Line Manager', dueDate: 'Day 2', dependsOnTaskIds: [] },
      { id: 'tpl-sop-06', title: 'Conduct recurring one-on-one check-in meetings', department: 'Manager', timeline: '90 Days', assignedRole: 'Line Manager', dueDate: '90 Days', dependsOnTaskIds: ['tpl-sop-05'] },
      // PCCM Tasks (7)
      { id: 'tpl-sop-07', title: 'Send new hire welcome packet (Bio-data, NDA, Handbook)', department: 'PCCM', timeline: 'Day 1', assignedRole: 'PCCM / HR Coordinator', dueDate: 'Day 1', requiredDocument: 'Welcome Packet', dependsOnTaskIds: [] },
      { id: 'tpl-sop-08', title: 'Share essential ministry policies, hours of operation, dress code', department: 'PCCM', timeline: 'Day 1', assignedRole: 'PCCM / HR Coordinator', dueDate: 'Day 1', requiredDocument: 'Employee Handbook', dependsOnTaskIds: [] },
      { id: 'tpl-sop-09', title: 'Document role & compensation in Citadel HRIS system', department: 'PCCM', timeline: 'Week 1', assignedRole: 'PCCM / HR Coordinator', dueDate: 'Week 1', dependsOnTaskIds: ['tpl-sop-07'] },
      { id: 'tpl-sop-10', title: 'Complete background check (guarantors, reference checks)', department: 'PCCM', timeline: '1st Month', assignedRole: 'PCCM / HR Coordinator', dueDate: '1st Month', requiredDocument: 'Guarantor Form', dependsOnTaskIds: ['tpl-sop-07'] },
      { id: 'tpl-sop-11', title: 'Review policy understanding, Job Description & KPIs', department: 'PCCM', timeline: '1st Three Weeks', assignedRole: 'PCCM / HR Coordinator', dueDate: '1st Three Weeks', dependsOnTaskIds: ['tpl-sop-08'] },
      { id: 'tpl-sop-12', title: 'Periodic reviews of important milestones during 90-day probation', department: 'PCCM', timeline: '90 Days', assignedRole: 'PCCM / HR Coordinator', dueDate: '90 Days', dependsOnTaskIds: ['tpl-sop-11'] },
      { id: 'tpl-sop-13', title: 'New hire evaluation with manager and confirmation', department: 'PCCM', timeline: '90 Days', assignedRole: 'PCCM / HR Coordinator', dueDate: '90 Days', dependsOnTaskIds: ['tpl-sop-12'] },
      // Finance Tasks (2)
      { id: 'tpl-sop-14', title: 'Add new employee to monthly payroll template', department: 'Finance', timeline: 'Week 1', assignedRole: 'Finance & Payroll Officer', dueDate: 'Week 1', requiredDocument: 'Bank Bio-data', dependsOnTaskIds: ['tpl-sop-09'] },
      { id: 'tpl-sop-15', title: 'Confirm employee financial and pension details (RSA PIN)', department: 'Finance', timeline: 'Week 1', assignedRole: 'Finance & Payroll Officer', dueDate: 'Week 1', dependsOnTaskIds: ['tpl-sop-09'] },
      // IT Tasks (3)
      { id: 'tpl-sop-16', title: 'Create ministry email address for new hire', department: 'IT', timeline: 'Before Resumption', assignedRole: 'IT Systems Lead', dueDate: 'Before Resumption', dependsOnTaskIds: [] },
      { id: 'tpl-sop-17', title: 'Set up account permissions for platforms & software', department: 'IT', timeline: 'Before Resumption', assignedRole: 'IT Systems Lead', dueDate: 'Before Resumption', dependsOnTaskIds: ['tpl-sop-16'] },
      { id: 'tpl-sop-18', title: 'Prepare computer, phone equipment and tech accessories', department: 'IT', timeline: 'Before Resumption', assignedRole: 'IT Systems Lead', dueDate: 'Before Resumption', dependsOnTaskIds: [] },
      // Mentor Tasks (1)
      { id: 'tpl-sop-19', title: 'Office & Campus tour (parking spots, break room, chapel)', department: 'Mentor', timeline: 'Day 1', assignedRole: 'Onboarding Buddy / Mentor', dueDate: 'Day 1', dependsOnTaskIds: ['tpl-sop-03'] },
    ]);
    showToast('Loaded 19 official CGCC SOP tasks into checklist template builder.');
  };

  const handleOpenCreateChecklist = () => {
    setEditingTemplateId(null);
    setEditingTemplateVersion(undefined);
    setNewChecklistTitle('');
    setNewChecklistCategory('General');
    setNewChecklistTarget('');
    setNewChecklistDuration('1 Month');
    setNewChecklistDesc('');
    setTemplateCustomTasks([]);
    setNewTaskInputDepId('');
    setChecklistUploadError(null);
    setChecklistUploadWarnings([]);
    setUploadedChecklistFileName(null);
    setIsAddChecklistModalOpen(true);
  };

  const handleDownloadSampleChecklistCsv = () => {
    try {
      const csv = generateSampleOnboardingCsv();
      if (typeof window !== 'undefined' && typeof window.Blob !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'CGCC_Onboarding_Checklist_Sample.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      showToast('Sample onboarding checklist CSV downloaded.');
    } catch (error) {
      showToast(`Could not download sample CSV: ${errorMessage(error)}`, true);
    }
  };

  const handleDownloadSampleChecklistXlsx = () => {
    try {
      const bytes = generateSampleOnboardingXlsx();
      if (typeof window !== 'undefined' && typeof window.Blob !== 'undefined' && typeof window.URL?.createObjectURL === 'function') {
        const blob = new Blob([bytes as BlobPart], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'CGCC_Onboarding_Checklist_Template.xlsx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      showToast('Official Excel (.xlsx) onboarding checklist template downloaded.');
    } catch (error) {
      showToast(`Could not download sample Excel template: ${errorMessage(error)}`, true);
    }
  };

  const handleChecklistFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
    openModalAfterParse = false
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setChecklistUploadError(null);
    setChecklistUploadWarnings([]);

    try {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const parsed =
        ext === 'xlsx' || ext === 'xls'
          ? parseOnboardingChecklistWorkbook(await file.arrayBuffer(), file.name, file.size)
          : parseOnboardingChecklistFile(await file.text(), file.name, file.size);

      if (openModalAfterParse) {
        setEditingTemplateId(null);
        setEditingTemplateVersion(undefined);
        setNewTaskInputDepId('');
      }

      if (parsed.title && (openModalAfterParse || !newChecklistTitle.trim())) {
        setNewChecklistTitle(parsed.title);
      }
      if (parsed.category) {
        setNewChecklistCategory(parsed.category);
      }
      if (parsed.targetAudience && (openModalAfterParse || !newChecklistTarget.trim())) {
        setNewChecklistTarget(parsed.targetAudience);
      } else if (openModalAfterParse && !newChecklistTarget.trim()) {
        setNewChecklistTarget('All New Hires');
      }
      if (parsed.duration && (openModalAfterParse || !newChecklistDuration.trim())) {
        setNewChecklistDuration(parsed.duration);
      } else if (openModalAfterParse && !newChecklistDuration.trim()) {
        setNewChecklistDuration('3 Months');
      }
      if (parsed.description && (openModalAfterParse || !newChecklistDesc.trim())) {
        setNewChecklistDesc(parsed.description);
      } else if (openModalAfterParse && !newChecklistDesc.trim()) {
        setNewChecklistDesc(`Imported from ${file.name} (${parsed.tasks.length} onboarding tasks).`);
      }

      const mappedDraftTasks: TemplateDraftTask[] = parsed.tasks.map((task, idx) => {
        const dept = task.department === 'Human Resources' ? 'PCCM' : task.department;
        return {
          id: task.id || `upload-task-${Date.now()}-${idx + 1}`,
          title: task.title,
          department: dept,
          timeline: task.timeline,
          assignedRole: task.assignedRole || DEFAULT_ROLE_FOR_DEPT[dept] || 'PCCM / HR Coordinator',
          dueDate: task.dueDate || task.timeline,
          dependsOnTaskIds: task.dependsOnTaskIds ? [...task.dependsOnTaskIds] : [],
          requiredDocument: task.requiredDocument,
        };
      });

      setTemplateCustomTasks(mappedDraftTasks);
      setUploadedChecklistFileName(file.name);
      setChecklistUploadWarnings(parsed.warnings || []);

      if (openModalAfterParse) {
        setIsAddChecklistModalOpen(true);
      }
      showToast(`Imported ${mappedDraftTasks.length} tasks from "${file.name}". Review and save as a reusable template.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to parse the uploaded checklist file.';
      setChecklistUploadError(msg);
      showToast(msg, true);
    }
  };

  const handleOpenEditChecklist = (tpl: OnboardingChecklistTemplate) => {
    setEditingTemplateId(tpl.id);
    setEditingTemplateVersion(tpl.version);
    setNewChecklistTitle(tpl.title);
    setNewChecklistCategory(tpl.category);
    setNewChecklistTarget(tpl.targetAudience);
    setNewChecklistDuration(tpl.duration);
    setNewChecklistDesc(tpl.description || '');
    setTemplateCustomTasks(
      (tpl.tasks || []).map((t, idx) => ({
        id: t.id || `task-tpl-${idx + 1}`,
        title: t.title,
        department: t.department === 'Human Resources' ? 'PCCM' : t.department,
        timeline: t.timeline,
        assignedRole: t.assignedRole || DEFAULT_ROLE_FOR_DEPT[t.department] || 'PCCM / HR Coordinator',
        dueDate: t.dueDate || t.timeline,
        dependsOnTaskIds: t.dependsOnTaskIds ? [...t.dependsOnTaskIds] : [],
        requiredDocument: t.requiredDocument,
      }))
    );
    setNewTaskInputDepId('');
    setChecklistUploadError(null);
    setChecklistUploadWarnings([]);
    setUploadedChecklistFileName(null);
    setIsAddChecklistModalOpen(true);
  };

  const handleAddTaskToTemplate = () => {
    if (!newTaskInputTitle.trim()) return;
    const dept = newTaskInputDept === 'Human Resources' ? 'PCCM' : newTaskInputDept;
    const newId = `task-tpl-${Date.now()}-${templateCustomTasks.length + 1}`;
    setTemplateCustomTasks([
      ...templateCustomTasks,
      {
        id: newId,
        title: newTaskInputTitle.trim(),
        department: dept,
        timeline: newTaskInputTimeline,
        assignedRole: DEFAULT_ROLE_FOR_DEPT[dept] || 'PCCM / HR Coordinator',
        dueDate: newTaskInputTimeline,
        dependsOnTaskIds: newTaskInputDepId ? [newTaskInputDepId] : [],
      },
    ]);
    setNewTaskInputTitle('');
    setNewTaskInputDepId('');
  };

  const handleMoveTemplateTask = (index: number, direction: 'up' | 'down') => {
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= templateCustomTasks.length) return;
    const next = [...templateCustomTasks];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setTemplateCustomTasks(next);
  };

  const handleRemoveTaskFromTemplate = (index: number) => {
    const removed = templateCustomTasks[index];
    setTemplateCustomTasks(
      templateCustomTasks
        .filter((_, i) => i !== index)
        .map((t) => ({
          ...t,
          dependsOnTaskIds: (t.dependsOnTaskIds || []).filter((id) => id !== removed?.id),
        }))
    );
  };

  const handleSaveNewChecklist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChecklistTitle.trim() || !newChecklistTarget.trim() || !newChecklistDuration.trim()) {
      showToast('Enter a title, target audience, and duration for the checklist template.', true);
      return;
    }

    const templateRequest: OnboardingChecklistTemplate = {
      id: editingTemplateId || '',
      title: newChecklistTitle.trim(),
      category: newChecklistCategory,
      targetAudience: newChecklistTarget.trim(),
      duration: newChecklistDuration.trim(),
      taskCount: templateCustomTasks.length,
      description: newChecklistDesc.trim(),
      version: editingTemplateVersion,
      tasks: templateCustomTasks.map((t, i) => ({
        id: t.id || `task-tpl-${Date.now()}-${i}`,
        order: i + 1,
        title: t.title,
        department: t.department === 'Human Resources' ? 'PCCM' : t.department,
        timeline: t.timeline,
        assignedRole: t.assignedRole || DEFAULT_ROLE_FOR_DEPT[t.department] || 'PCCM / HR Coordinator',
        dueDate: t.dueDate || t.timeline,
        dependsOnTaskIds: t.dependsOnTaskIds || [],
        status: 'Pending',
        isComplete: false,
        requiredDocument: t.requiredDocument,
      })),
    };

    try {
      if (editingTemplateId) {
        if (!talentRepository.updateChecklistTemplate) {
          throw new Error('Checklist template updates are unavailable.');
        }
        const saved = await talentRepository.updateChecklistTemplate(
          editingTemplateId,
          templateRequest,
          editingTemplateVersion
        );
        setChecklistTemplates((previous) => previous.map((t) => (t.id === editingTemplateId ? saved : t)));
        showToast(`Checklist template "${saved.title}" updated (${saved.taskCount} tasks).`);
      } else {
        if (!talentRepository.createChecklistTemplate) throw new Error('Checklist template persistence is unavailable.');
        const template = await talentRepository.createChecklistTemplate(templateRequest);
        setChecklistTemplates((previous) => [template, ...previous]);
        if (isStartOnboardingModalOpen) setStartChecklistId(template.id);
        await auditRepository.logAction({
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentRole,
          module: 'Talent & Onboarding',
          action: 'Created Checklist Template',
          recordAffectedId: template.id,
          recordAffectedTitle: template.title,
          newValue: template.category,
          severity: 'Info',
        });
        showToast(`Checklist template "${template.title}" created with ${template.taskCount} tasks.`);
      }
      setEditingTemplateId(null);
      setEditingTemplateVersion(undefined);
      setNewChecklistTitle('');
      setNewChecklistTarget('');
      setNewChecklistDesc('');
      setTemplateCustomTasks([]);
      setIsAddChecklistModalOpen(false);
    } catch (err: any) {
      const msg = errorMessage(err);
      showToast(`Error saving template: ${msg}`, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  const handleToggleJourneyStatus = async (journeyId: string) => {
    const journey = journeys.find((j) => j.id === journeyId);
    if (!journey) return;
    if (journey.status === 'Completed') {
      showToast('Reopen a task inside the schedule to revert an already-completed journey back to In Progress.', true);
      return;
    }
    try {
      if (!talentRepository.completeOnboardingJourney) {
        throw new Error('Onboarding journey completion service is unavailable.');
      }
      const updated = await talentRepository.completeOnboardingJourney(journeyId, journey.version);
      setJourneys((previous) => previous.map((j) => (j.id === journeyId ? updated : j)));
      showToast(`Onboarding formally completed for ${updated.employeeName}.`);
    } catch (error) {
      const msg = errorMessage(error);
      showToast(msg, true);
      if (msg.includes('Reloading')) void loadData();
    }
  };

  // Filter tasks based on Department, Timeline, Status, and Search
  const filteredTasks = (currentJourney?.tasks || []).filter((task) => {
    if (departmentFilter !== 'All' && task.department !== departmentFilter) return false;
    if (timelineFilter !== 'All' && task.timeline !== timelineFilter) return false;
    if (statusFilter === 'Pending' && task.isCompleted) return false;
    if (statusFilter === 'Completed' && !task.isCompleted) return false;
    if (statusFilter === 'Flagged' && !task.requiresHrConfirmation && !task.isConditional) return false;
    if (
      searchQuery &&
      !task.title.toLowerCase().includes(searchQuery.toLowerCase()) &&
      !(task.description || '').toLowerCase().includes(searchQuery.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  // Calculate task counts per department for current journey
  const getDeptStats = (dept: OnboardingDepartment) => {
    const deptTasks = (currentJourney?.tasks || []).filter((t) => t.department === dept);
    const completed = deptTasks.filter((t) => t.isCompleted).length;
    const total = deptTasks.length;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { completed, total, pct };
  };

  const deptConfigs: { id: OnboardingDepartment; label: string; icon: any }[] = [
    { id: 'IT', label: 'IT Checklist', icon: Laptop },
    { id: 'Manager', label: 'Unit Manager', icon: Briefcase },
    { id: 'PCCM', label: 'People, Culture & Change', icon: ShieldCheck },
    { id: 'Finance', label: 'Finance & Account', icon: CreditCard },
    { id: 'Mentor', label: 'Mentor / Buddy', icon: HeartHandshake },
  ];

  const welcomeEmailTemplate = currentJourney
    ? `Dear ${currentJourney.employeeName},\n\nCongratulations!\n\nWe are pleased to inform you that after successfully completing all phases of our recruitment and selection process, you have been selected for the role of ${currentJourney.jobTitle} at The Citadel Global Community Church.\n\nAttached to this email is a tentative letter of offer outlining the terms of employment. Kindly review it carefully and confirm your acceptance or rejection of the offer within 72 hours of receipt.\n\nShould you accept, also attached is a copy of the Job Description for your attention.\n\nAdditionally, as part of our onboarding process, we have attached a list of required documents. You are required to provide:\n\n● Two (2) financial guarantors\n● Three (3) references (two professional references and one character reference. The character reference should be a letter written and typed by the referee)\n● Copies of all relevant credentials, including:\n  ○ Academic certificates\n  ○ Professional certifications\n  ○ Training certificates\n  ○ Birth certificate\n  ○ NYSC certificate (where applicable)\n  ○ Etc\n\nPlease note that all submitted documents will undergo a verification process in line with our policy. Upon successful verification of documents and acceptance of tentative letter of offer, an official letter with the same provisions as the tentative will be issued.\n\nTo facilitate a smooth onboarding, we kindly request that you submit all required documents within two weeks of receipt of this email.\n\nWe look forward to your response and to welcoming you to our team. If you have any questions or require further clarification, please do not hesitate to reach out.\n\nOnce again, congratulations!\n\nBest regards,\nPeople, Culture & Change Management (PCCM)\nThe Citadel Global Community Church\n30 March 2024 Onboarding SOP Framework`
    : '';

  const handleCopyWelcomeEmail = async () => {
    if (!welcomeEmailTemplate) return;
    try {
      await navigator.clipboard.writeText(welcomeEmailTemplate);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 2000);
      showToast('Welcome email template copied to clipboard.');
    } catch {
      setCopiedEmail(false);
    }
  };

  return (
    <div className="space-y-6 text-slate-900">
      {/* Toast Notification Banner */}
      {toastMessage && (
        <div
          role={toastIsError ? 'alert' : 'status'}
          className={`fixed top-20 right-4 sm:right-6 z-50 px-4 py-3 rounded-xl shadow-lg border flex items-center gap-2.5 text-xs font-medium animate-fade-in max-w-[calc(100vw-2rem)] ${
            toastIsError
              ? 'bg-rose-950 text-white border-rose-800'
              : 'bg-slate-900 text-white border-slate-700'
          }`}
        >
          {toastIsError ? (
            <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span>{toastMessage}</span>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 flex items-center justify-between gap-2"
        >
          <span>Some onboarding data could not be loaded. {loadError}</span>
          <button
            type="button"
            onClick={() => void loadData()}
            className="h-7 px-2.5 rounded-lg bg-white border border-rose-200 text-rose-800 hover:bg-rose-100 font-semibold text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      )}
      {isLoading && (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs font-medium text-slate-600"
        >
          Loading onboarding records…
        </div>
      )}

      {/* Top Header & Primary Navigation — single clean Start Onboarding CTA, zero duplicated Checklists button */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Onboarding &amp; Induction
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            Three-month structured induction across Line Managers, PCCM HR, IT, Finance, and Onboarding Buddies.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setStartEmployeeId('');
            setStartChecklistId(checklistTemplates[0]?.id || '');
            setStartDateInput(new Date().toISOString().slice(0, 10));
            setStartOnboardingStep(1);
            setIsStartOnboardingModalOpen(true);
          }}
          className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs transition-colors inline-flex items-center gap-1.5 self-start sm:self-auto shrink-0 cursor-pointer"
          title="Start new employee onboarding"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
          <span>Start Onboarding</span>
        </button>
      </div>

      {/* Primary View Tabs (Employee Onboardings | Onboarding Checklists) */}
      <div className="border-b border-slate-200 overflow-x-auto no-scrollbar -mx-1 px-1">
        <nav className="flex items-center gap-1" role="tablist" aria-label="Onboarding workspaces">
          <button
            type="button"
            role="tab"
            aria-selected={mainTab === 'employee_onboardings'}
            onClick={() => setMainTab('employee_onboardings')}
            className={`relative px-3.5 py-2.5 text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
              mainTab === 'employee_onboardings'
                ? 'text-[#174EA6]'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Employee Onboardings</span>
            <span
              className={`text-[11px] tabular-nums px-1.5 py-0.25 rounded-full ${
                mainTab === 'employee_onboardings'
                  ? 'bg-[#EFF6FF] text-[#174EA6]'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {journeys.length}
            </span>
            {mainTab === 'employee_onboardings' && (
              <span className="absolute inset-x-0 -bottom-px h-0.5 bg-[#174EA6] rounded-full" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mainTab === 'onboarding_checklists'}
            onClick={() => {
              setMainTab('onboarding_checklists');
              setOnboardingViewMode('roster');
            }}
            className={`relative px-3.5 py-2.5 text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
              mainTab === 'onboarding_checklists'
                ? 'text-[#174EA6]'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>Onboarding Checklists</span>
            <span
              className={`text-[11px] tabular-nums px-1.5 py-0.25 rounded-full ${
                mainTab === 'onboarding_checklists'
                  ? 'bg-[#EFF6FF] text-[#174EA6]'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {checklistTemplates.length}
            </span>
            {mainTab === 'onboarding_checklists' && (
              <span className="absolute inset-x-0 -bottom-px h-0.5 bg-[#174EA6] rounded-full" />
            )}
          </button>
        </nav>
      </div>

      {/* =========================================================================
          VIEW 1: EMPLOYEE ONBOARDINGS ROSTER & TELEMETRY
         ========================================================================= */}
      {mainTab === 'employee_onboardings' && onboardingViewMode === 'roster' && (
        <div className="space-y-5">
          {/* Unified Onboarding Roster Telemetry Strip */}
          <div className="bg-white rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 overflow-hidden">
            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Total Onboardings
                </span>
                <Users className="w-4 h-4 text-[#174EA6] shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {journeys.length}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Active &amp; archived cohorts</p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  In Progress
                </span>
                <Clock className="w-4 h-4 text-amber-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {journeys.filter((j) => j.status === 'In Progress').length}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Within 90-day probation</p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Completed
                </span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {journeys.filter((j) => j.status === 'Completed').length}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Induction signed off</p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  SOP Templates
                </span>
                <ListChecks className="w-4 h-4 text-slate-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {checklistTemplates.length}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Reusable induction playbooks</p>
            </div>
          </div>

          {/* Single-DOM Responsive Employee Onboardings Ledger */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-visible">
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 rounded-t-xl">
              <div className="md:col-span-3">Employee</div>
              <div className="md:col-span-3">Induction Checklist</div>
              <div className="md:col-span-2">Progress</div>
              <div className="md:col-span-2">Status</div>
              <div className="md:col-span-1">Start Date</div>
              <div className="md:col-span-1 text-right">Action</div>
            </div>

            {journeys.length === 0 ? (
              <div className="p-10 text-center text-slate-500">
                <Users className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                <p className="text-sm font-semibold text-slate-900">No active employee onboardings</p>
                <p className="text-xs text-slate-500 mt-1">
                  Click Start Onboarding above to enroll a new joiner into a structured 90-day checklist.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {journeys.map((j) => {
                  const completedCount = (j.tasks || []).filter((t) => t.isCompleted).length;
                  const totalCount = (j.tasks || []).length || 1;
                  return (
                    <div
                      key={j.id}
                      onClick={() => {
                        setSelectedJourneyId(j.id);
                        setOnboardingViewMode('detail');
                      }}
                      className="grid grid-cols-1 md:grid-cols-12 gap-3 px-4 py-3.5 items-center hover:bg-slate-50/80 transition-colors cursor-pointer group"
                    >
                      {/* Employee */}
                      <div className="md:col-span-3 flex items-center gap-3 min-w-0">
                        {j.avatarUrl ? (
                          <img
                            src={j.avatarUrl}
                            alt={j.employeeName}
                            className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center font-bold text-xs shrink-0">
                            {j.employeeName
                              .split(' ')
                              .map((part) => part[0])
                              .join('')
                              .slice(0, 2)
                              .toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 text-[13px] group-hover:text-[#174EA6] transition-colors truncate">
                            {j.employeeName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {j.jobTitle || j.departmentName}
                            {j.staffId ? ` · ${j.staffId}` : ''}
                          </div>
                        </div>
                      </div>

                      {/* Checklist */}
                      <div className="md:col-span-3 min-w-0">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-slate-50 border border-slate-200 text-slate-700 max-w-full">
                          <FileText className="w-3.5 h-3.5 text-[#174EA6] shrink-0" />
                          <span className="truncate">
                            {j.checklistTitle || 'CGCC Standard 3-Month Induction Checklist'}
                          </span>
                        </span>
                      </div>

                      {/* Progress */}
                      <div className="md:col-span-2">
                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 max-w-[100px] bg-slate-100 rounded-full h-1.5 overflow-hidden">
                            <div
                              className="bg-[#174EA6] h-1.5 rounded-full transition-all duration-300"
                              style={{ width: `${j.overallProgressPercent}%` }}
                            />
                          </div>
                          <span className="text-xs font-medium text-slate-600 tabular-nums shrink-0">
                            {completedCount}/{totalCount} ({j.overallProgressPercent}%)
                          </span>
                        </div>
                      </div>

                      {/* Status */}
                      <div className="md:col-span-2">
                        {j.status === 'Completed' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            <span>Completed</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#174EA6]" />
                            <span>In Progress</span>
                          </span>
                        )}
                      </div>

                      {/* Start Date */}
                      <div className="md:col-span-1 text-xs text-slate-600 tabular-nums">
                        {formatDateDisplay(j.startDate)}
                      </div>

                      {/* Action */}
                      <div className="md:col-span-1 flex md:justify-end">
                        <div className="relative inline-block text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActionMenuOpenId(actionMenuOpenId === j.id ? null : j.id);
                            }}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                            title="Actions"
                            aria-label={`Actions for ${j.employeeName}`}
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                          {actionMenuOpenId === j.id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-0 mt-1 w-48 bg-white rounded-xl shadow-lg border border-slate-200 py-1 z-40 text-left"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedJourneyId(j.id);
                                  setOnboardingViewMode('detail');
                                  setActionMenuOpenId(null);
                                }}
                                className="w-full px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5 text-[#174EA6]" />
                                <span>View Detailed Schedule</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleSendBulkReminders(j.id);
                                  setActionMenuOpenId(null);
                                }}
                                className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                              >
                                <Bell className="w-3.5 h-3.5 text-slate-500" />
                                <span>Send Reminders</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleToggleJourneyStatus(j.id);
                                  setActionMenuOpenId(null);
                                }}
                                className="w-full px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer border-t border-slate-100"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                <span>{j.status === 'Completed' ? 'Completed' : 'Mark as Completed'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          VIEW 2: ONBOARDING CHECKLISTS TEMPLATES LIBRARY
         ========================================================================= */}
      {mainTab === 'onboarding_checklists' && (
        <div className="space-y-5">
          {/* Clean Editorial Header Card */}
          <div className="bg-white rounded-xl p-5 border border-slate-200 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center shrink-0">
                <ListChecks className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Onboarding Checklist Templates</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Standardized induction workflows, statutory compliance packs, and departmental task blueprints.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadSampleChecklistCsv}
                className="h-9 px-3 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-medium text-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>Sample CSV</span>
              </button>
              <label
                data-testid="upload-checklist-header-label"
                className="h-9 px-3 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-medium text-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#174EA6]" />
                <span>Upload Checklist File</span>
                <input
                  type="file"
                  data-testid="upload-checklist-header-input"
                  accept=".xlsx,.xls,.csv,.tsv,.json,.txt,.md"
                  onChange={(e) => void handleChecklistFileUpload(e, true)}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={handleOpenCreateChecklist}
                className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Add Checklist Template</span>
              </button>
            </div>
          </div>

          {/* Category Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            {['All', 'General', 'ICT & Systems', 'Legal & Corporate', 'Pastoral & Ministry', 'Operations & Facilities'].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setChecklistFilter(cat)}
                className={`h-8 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  checklistFilter === cat
                    ? 'bg-[#174EA6] text-white'
                    : 'bg-white hover:bg-slate-50 text-slate-600 border border-slate-200'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Templates Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {checklistTemplates
              .filter((tpl) => checklistFilter === 'All' || tpl.category === checklistFilter)
              .map((tpl) => (
                <div
                  key={tpl.id}
                  className="bg-white rounded-xl border border-slate-200 p-5 hover:border-slate-300 transition-colors flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]">
                        {tpl.category}
                      </span>
                      <span className="text-[11px] font-medium text-slate-600 bg-slate-50 px-2 py-0.5 rounded-md border border-slate-200 tabular-nums">
                        {tpl.duration}
                      </span>
                    </div>

                    <h3 className="text-sm font-bold text-slate-900 mt-3">{tpl.title}</h3>
                    <p className="text-xs text-slate-500 mt-1.5 leading-relaxed line-clamp-3">
                      {tpl.description}
                    </p>

                    <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-500 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span>Target</span>
                        <span className="font-semibold text-slate-800 truncate">{tpl.targetAudience}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Induction Tasks</span>
                        <span className="font-semibold text-slate-800 tabular-nums">{tpl.taskCount} tasks</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 pt-3 border-t border-slate-100 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenEditChecklist(tpl)}
                      className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium text-xs transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      title="Edit template tasks & dependencies"
                    >
                      <Edit2 className="w-3.5 h-3.5 text-slate-500" />
                      <span>Edit SOP</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStartChecklistId(tpl.id);
                        setStartEmployeeId('');
                        setStartDateInput(new Date().toISOString().slice(0, 10));
                        setStartOnboardingStep(1);
                        setIsStartOnboardingModalOpen(true);
                      }}
                      className="flex-1 h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>Use for Onboarding</span>
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* =========================================================================
          VIEW 3: DETAILED 30 MARCH 2024 CGCC ONBOARDING JOURNEY & SCHEDULE
         ========================================================================= */}
      {mainTab === 'employee_onboardings' && onboardingViewMode === 'detail' && !currentJourney && (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-bold text-slate-900">No onboarding journey selected.</p>
          <button
            type="button"
            onClick={() => setOnboardingViewMode('roster')}
            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer"
          >
            Back to Employee Onboardings
          </button>
        </div>
      )}

      {mainTab === 'employee_onboardings' && onboardingViewMode === 'detail' && currentJourney && (
        <div className="space-y-6">
          {/* Top Breadcrumb & Journey Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={() => setOnboardingViewMode('roster')}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-slate-500" />
                <span>Back to Employee Onboardings</span>
              </button>
              <span className="text-xs text-slate-400 hidden sm:inline">·</span>
              <span className="text-xs text-slate-500">
                CGCC Induction Protocol · 90-Day Probation Cycle
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsSopModalOpen(true)}
                className="h-8 px-3 rounded-lg bg-white hover:bg-slate-50 text-slate-700 font-medium text-xs border border-slate-200 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                title="View CGCC Induction SOP Guide"
              >
                <Eye className="w-3.5 h-3.5 text-slate-500" />
                <span>View SOP Guide</span>
              </button>

              <button
                type="button"
                onClick={() => void handleSendBulkReminders()}
                className="h-8 px-3 rounded-lg bg-white hover:bg-slate-50 text-slate-700 font-medium text-xs border border-slate-200 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                title="Send reminders for pending onboarding obligations"
              >
                <Bell className="w-3.5 h-3.5 text-slate-500" />
                <span>Send Reminders</span>
              </button>

              {isHrOrAdminUser(currentUser) && talentRepository.decideProbation && (
                <button
                  type="button"
                  data-testid="open-probation-decision-btn"
                  onClick={() => {
                    setProbationDecision('CONFIRM');
                    setProbationNotes('');
                    setIsProbationModalOpen(true);
                  }}
                  className="h-8 px-3 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white font-semibold text-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  title="Record Day-90 probation confirmation, extension, or exit decision"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Probation Decision</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsNewTaskModalOpen(true)}
                className="h-8 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                title="Create an onboarding task"
              >
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Add Task</span>
              </button>
            </div>
          </div>

          {/* Compact Journey Switcher — only shown when multiple active journeys exist (no duplicate single-hire card) */}
          {journeys.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
              {journeys.map((j) => {
                const isSelected = j.id === currentJourney.id;
                return (
                  <button
                    key={j.id}
                    type="button"
                    onClick={() => setSelectedJourneyId(j.id)}
                    className={`px-3 py-2 rounded-lg border text-left transition-colors flex items-center gap-2.5 shrink-0 cursor-pointer ${
                      isSelected
                        ? 'bg-[#EFF6FF] border-[#174EA6]/40 text-slate-900'
                        : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="text-xs font-semibold block truncate">{j.employeeName}</span>
                      <span className="text-[10px] font-mono text-slate-500 block">{j.staffId}</span>
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#174EA6] tabular-nums">
                      {j.overallProgressPercent}%
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Hero Employee Induction Summary & SVG Radial Progress Ring */}
          <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
            <div className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                    {currentJourney.employeeName}
                  </h2>
                  <span className="font-mono text-[11px] font-medium text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md">
                    {currentJourney.staffId}
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#EFF6FF] text-[#174EA6] border border-[#174EA6]/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#174EA6]" />
                    {currentJourney.status}
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                    90-Day Induction
                  </span>
                  {currentJourney.probationStatus && (
                    <span
                      data-testid="journey-probation-status-pill"
                      className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border capitalize ${
                        currentJourney.probationStatus === 'confirmed'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : currentJourney.probationStatus === 'rejected'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : currentJourney.probationStatus === 'extended'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                      }`}
                    >
                      Probation: {String(currentJourney.probationStatus).replaceAll('_', ' ')}
                    </span>
                  )}
                </div>

                <p className="text-xs sm:text-[13px] font-medium text-slate-700 mt-1.5">
                  {currentJourney.jobTitle} · {currentJourney.departmentName} ({currentJourney.entityName})
                </p>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 mt-2.5">
                  <span>
                    Resumption:{' '}
                    <strong className="font-mono font-semibold text-slate-800">
                      {currentJourney.startDate}
                    </strong>
                  </span>
                  <span>
                    Unit Manager:{' '}
                    <strong className="font-medium text-slate-800">
                      {currentJourney.teamRoster?.managerName || 'Not assigned'}
                    </strong>
                  </span>
                  <span>
                    Assigned Buddy:{' '}
                    <strong className="font-medium text-slate-800">
                      {currentJourney.mentorBuddyName || currentJourney.mentorName}
                    </strong>
                  </span>
                </div>
              </div>

              {/* Bespoke Radial Progress Gauge */}
              {(() => {
                const pct = Math.max(0, Math.min(100, Number(currentJourney.overallProgressPercent || 0)));
                const completedCount = currentJourney.tasks.filter((t) => t.isCompleted).length;
                const totalCount = currentJourney.tasks.length;
                const radius = 26;
                const circumference = 2 * Math.PI * radius;
                const strokeOffset = circumference - (pct / 100) * circumference;

                return (
                  <div className="flex items-center gap-4 px-4 py-3 rounded-xl bg-slate-50/80 border border-slate-200/80 shrink-0 self-start lg:self-auto">
                    <div className="relative w-16 h-16 shrink-0">
                      <svg className="w-16 h-16 -rotate-90" viewBox="0 0 64 64" aria-hidden="true">
                        <circle
                          cx="32"
                          cy="32"
                          r={radius}
                          fill="none"
                          stroke="#E2E8F0"
                          strokeWidth="5"
                        />
                        <circle
                          cx="32"
                          cy="32"
                          r={radius}
                          fill="none"
                          stroke="#174EA6"
                          strokeWidth="5"
                          strokeLinecap="round"
                          strokeDasharray={circumference}
                          strokeDashoffset={strokeOffset}
                          className="transition-all duration-300"
                        />
                      </svg>
                      <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-slate-900 tabular-nums">
                        {pct}%
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] font-medium text-slate-500 block">
                        Overall Induction Progress
                      </span>
                      <span className="text-sm font-semibold text-slate-900 tabular-nums block mt-0.5">
                        {completedCount} of {totalCount} tasks confirmed
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums block mt-0.5">
                        {totalCount - completedCount} remaining
                      </span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Interactive Departmental Readiness Tiles */}
            <div className="px-4 py-4 sm:px-6 bg-slate-50/60 border-t border-slate-200/70 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {deptConfigs.map((dept) => {
                const stats = getDeptStats(dept.id);
                const Icon = dept.icon;
                const active = departmentFilter === dept.id;
                return (
                  <button
                    key={dept.id}
                    type="button"
                    onClick={() => {
                      setActiveTab('schedule');
                      setDepartmentFilter(active ? 'All' : dept.id);
                    }}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#EFF6FF] border-[#174EA6]/45'
                        : 'bg-white border-slate-200/80 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-900">
                      <span className="truncate">{dept.label}</span>
                      <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#174EA6]' : 'text-slate-400'}`} />
                    </div>
                    <div className="mt-2 flex items-baseline justify-between text-xs tabular-nums">
                      <span className="text-[11px] text-slate-500">
                        {stats.completed}/{stats.total} done
                      </span>
                      <span className="font-semibold text-slate-900">{stats.pct}%</span>
                    </div>
                    <div className="mt-1.5 w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                      <div
                        className="bg-[#174EA6] h-1.5 rounded-full transition-all duration-300"
                        style={{ width: `${stats.pct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Architectural Underline Sub-Tabs */}
          <div className="border-b border-slate-200 overflow-x-auto no-scrollbar -mx-1 px-1">
            <nav className="flex items-center gap-1" role="tablist" aria-label="Induction sections">
              {[
                { id: 'schedule' as const, label: 'Checklist & Schedule', count: currentJourney.tasks?.length || 0, icon: CheckCircle2 },
                { id: 'milestones' as const, label: '90-Day Milestones', icon: Clock },
                { id: 'documents' as const, label: 'Compliance Documents', count: currentJourney.requiredDocuments?.length || 0, icon: FileText },
                { id: 'orientation' as const, label: 'On-Site Orientation', icon: Gift },
                { id: 'accountability' as const, label: 'Team Accountability', icon: Users },
                { id: 'welcome-email' as const, label: 'Welcome Email', icon: Send },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative px-3.5 py-2.5 text-xs font-semibold transition-colors flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer ${
                      active ? 'text-[#174EA6]' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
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

          {/* =========================================================================
              TAB 1: ONBOARDING CHECKLIST & MASTER SCHEDULE (TABLE / CARDS)
             ========================================================================= */}
          {activeTab === 'schedule' && (
            <div className="space-y-4">
              {/* Filters Bar */}
              <div className="bg-white rounded-xl border border-slate-200/90 p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <div className="relative">
                    <select
                      aria-label="Filter by team"
                      value={departmentFilter}
                      onChange={(e) => setDepartmentFilter(e.target.value as any)}
                      className="h-9 pl-3 pr-8 appearance-none rounded-lg border border-slate-200 bg-white font-medium text-slate-700 focus:border-[#174EA6] outline-none cursor-pointer"
                    >
                      <option value="All">All Teams ({currentJourney?.tasks?.length || 0})</option>
                      <option value="IT">IT Checklist ({getDeptStats('IT').total})</option>
                      <option value="Manager">Unit Manager ({getDeptStats('Manager').total})</option>
                      <option value="PCCM">People, Culture &amp; Change ({getDeptStats('PCCM').total})</option>
                      <option value="Finance">Finance &amp; Account ({getDeptStats('Finance').total})</option>
                      <option value="Mentor">Mentor / Buddy ({getDeptStats('Mentor').total})</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                  </div>

                  <div className="relative">
                    <select
                      aria-label="Filter by timeline"
                      value={timelineFilter}
                      onChange={(e) => setTimelineFilter(e.target.value)}
                      className="h-9 pl-3 pr-8 appearance-none rounded-lg border border-slate-200 bg-white font-medium text-slate-700 focus:border-[#174EA6] outline-none cursor-pointer"
                    >
                      <option value="All">All Timelines</option>
                      <option value="Before Resumption">Before Resumption</option>
                      <option value="Day 1">Day 1</option>
                      <option value="Day 2">Day 2</option>
                      <option value="Week 1">Week 1</option>
                      <option value="1st Two Weeks">1st Two Weeks</option>
                      <option value="1st Three Weeks">1st Three Weeks</option>
                      <option value="1st Month">1st Month (30 Days)</option>
                      <option value="90 Days">90 Days (Probation End)</option>
                      <option value="Post-3-Months">Post-3-Months Continuous</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                  </div>

                  <div className="relative">
                    <select
                      aria-label="Filter by task status"
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value as any)}
                      className="h-9 pl-3 pr-8 appearance-none rounded-lg border border-slate-200 bg-white font-medium text-slate-700 focus:border-[#174EA6] outline-none cursor-pointer"
                    >
                      <option value="All">All Statuses</option>
                      <option value="Pending">Pending Only</option>
                      <option value="Completed">Completed Only</option>
                      <option value="Flagged">Conditional / Flagged</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                  </div>

                  {(departmentFilter !== 'All' || timelineFilter !== 'All' || statusFilter !== 'All' || searchQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setDepartmentFilter('All');
                        setTimelineFilter('All');
                        setStatusFilter('All');
                        setSearchQuery('');
                      }}
                      className="h-9 px-2.5 text-xs font-medium text-[#174EA6] hover:bg-[#EFF6FF] rounded-lg transition-colors cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>

                {/* Search & View Mode Switcher */}
                <div className="flex items-center gap-2 w-full lg:w-auto">
                  <div className="relative flex-1 lg:w-60">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search checklist tasks..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full h-9 pl-8 pr-3 text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                  </div>

                  <div className="flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200/80 shrink-0">
                    <button
                      type="button"
                      onClick={() => setViewMode('table')}
                      className={`h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                        viewMode === 'table'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                      title="List View"
                    >
                      <TableIcon className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Table</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('cards')}
                      className={`h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                        viewMode === 'cards'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                      title="Cards View"
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Cards</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* RESPONSIVE TABLE / LIST VIEW — clean slate header, formatted dates, no duplicate Due: labels */}
              {viewMode === 'table' && (
                <div className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
                  {/* Desktop Column Header */}
                  <div className="hidden lg:grid lg:grid-cols-12 items-center px-5 py-3 bg-slate-50/70 border-b border-slate-200/80 text-[11px] font-medium text-slate-500">
                    <div className="col-span-6 pl-8 pr-4">Action Item &amp; Prerequisites</div>
                    <div className="col-span-2 pr-3">Team &amp; Owner</div>
                    <div className="col-span-2 pr-3">Timeline</div>
                    <div className="col-span-2 text-right">Status &amp; Actions</div>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {filteredTasks.map((task) => {
                      const blockingDeps = (task.dependsOnTaskIds || [])
                        .map((depId) => currentJourney.tasks.find((t) => t.id === depId))
                        .filter((dep): dep is OnboardingTask => Boolean(dep && !dep.isCompleted));
                      const taskPos = currentJourney.tasks.findIndex((t) => t.id === task.id);
                      const hasDistinctDue =
                        Boolean(task.dueDate) &&
                        (task.dueDate || '').trim().toLowerCase() !== task.timeline.trim().toLowerCase();

                      return (
                        <div
                          key={task.id}
                          className={`px-4 py-3.5 sm:px-5 transition-colors ${
                            task.isCompleted ? 'bg-slate-50/50' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 lg:gap-0 items-start text-xs">
                            {/* Checkbox + Title + Description + Blocked/Conditional Chips */}
                            <div className="lg:col-span-6 lg:pr-4 flex items-start gap-3 min-w-0">
                              <button
                                type="button"
                                onClick={() =>
                                  handleToggleTask(currentJourney.id, task.id, Boolean(task.isCompleted))
                                }
                                className="mt-0.5 shrink-0 cursor-pointer text-slate-400 hover:text-[#174EA6] transition-colors"
                                title={
                                  blockingDeps.length > 0
                                    ? `Blocked until prerequisite completes: ${blockingDeps.map((d) => d.title).join(', ')}`
                                    : task.isCompleted
                                      ? 'Mark as pending'
                                      : 'Mark as completed'
                                }
                              >
                                {task.isCompleted ? (
                                  <CheckCircle2 className="w-5 h-5 text-[#174EA6] fill-[#EFF6FF]" />
                                ) : blockingDeps.length > 0 ? (
                                  <Lock className="w-4 h-4 text-amber-600 mt-0.5" />
                                ) : (
                                  <Circle className="w-5 h-5 text-slate-300 hover:text-[#174EA6]" />
                                )}
                              </button>

                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-[13px] font-semibold leading-snug ${
                                      task.isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                                    }`}
                                  >
                                    {task.title}
                                  </span>
                                </div>

                                {task.description && task.description.trim() !== task.title.trim() && (
                                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                                    {task.description}
                                  </p>
                                )}

                                {(blockingDeps.length > 0 && !task.isCompleted) ||
                                task.isConditional ||
                                task.requiresHrConfirmation ? (
                                  <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                    {blockingDeps.length > 0 && !task.isCompleted && (
                                      <span
                                        className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-md"
                                        title={`Requires completion of: ${blockingDeps.map((d) => d.title).join(', ')}`}
                                      >
                                        <Lock className="w-3 h-3 shrink-0" />
                                        <span className="truncate max-w-[260px] sm:max-w-xs">
                                          Blocked by: {blockingDeps[0].title}
                                        </span>
                                      </span>
                                    )}
                                    {task.isConditional && (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                                        <Info className="w-3 h-3" />
                                        Role Dependent
                                      </span>
                                    )}
                                    {task.requiresHrConfirmation && (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                                        <AlertTriangle className="w-3 h-3" />
                                        HR Confirmation
                                      </span>
                                    )}
                                  </div>
                                ) : null}

                                {task.conditionNote && (
                                  <p className="mt-1.5 text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 px-2.5 py-1.5 rounded-md">
                                    <strong className="font-semibold text-slate-700">Note:</strong>{' '}
                                    {task.conditionNote}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Team & Owner */}
                            <div className="lg:col-span-2 lg:pr-3 pl-8 lg:pl-0">
                              <span className="font-semibold text-slate-800 block">
                                {task.department}
                              </span>
                              <span className="text-[11px] text-slate-500 block truncate">
                                {task.assignedToName || task.assignedRole}
                              </span>
                            </div>

                            {/* Timeline (no duplicate Due: Day 1 when identical) */}
                            <div className="lg:col-span-2 lg:pr-3 pl-8 lg:pl-0">
                              <span className="inline-block text-[11px] font-medium text-slate-700 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md whitespace-nowrap">
                                {task.timeline}
                              </span>
                              {hasDistinctDue && (
                                <span className="block text-[11px] text-slate-400 mt-0.5">
                                  Due {task.dueDate}
                                </span>
                              )}
                            </div>

                            {/* Formatted Completion Status & Actions */}
                            <div className="lg:col-span-2 pl-8 lg:pl-0 flex items-center justify-between lg:justify-end gap-2">
                              <div className="lg:text-right">
                                {task.completedAt ? (
                                  <span
                                    title={task.completedAt}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 whitespace-nowrap"
                                  >
                                    <Check className="w-3 h-3" />
                                    Done {formatCompletedAt(task.completedAt)}
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
                                    Pending
                                  </span>
                                )}
                              </div>

                              <div className="inline-flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={taskPos <= 0}
                                  onClick={() => void handleReorderJourneyTask(task.id, 'up')}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-30 transition-colors cursor-pointer"
                                  title="Move task earlier"
                                  aria-label={`Move ${task.title} up`}
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={taskPos >= currentJourney.tasks.length - 1}
                                  onClick={() => void handleReorderJourneyTask(task.id, 'down')}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-30 transition-colors cursor-pointer"
                                  title="Move task later"
                                  aria-label={`Move ${task.title} down`}
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSendReminder(task)}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-[#174EA6] hover:bg-[#EFF6FF] transition-colors cursor-pointer"
                                  title={
                                    task.reminderSentAt
                                      ? `Reminder sent ${formatCompletedAt(task.reminderSentAt)}`
                                      : 'Send reminder notification'
                                  }
                                  aria-label={`Remind assignee for ${task.title}`}
                                >
                                  <Bell
                                    className={`w-3.5 h-3.5 ${
                                      task.reminderSentAt ? 'text-[#174EA6] fill-[#EFF6FF]' : ''
                                    }`}
                                  />
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* CARDS VIEW — parity for blockingDeps + formatted dates */}
              {viewMode === 'cards' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {filteredTasks.map((task) => {
                    const blockingDeps = (task.dependsOnTaskIds || [])
                      .map((depId) => currentJourney.tasks.find((t) => t.id === depId))
                      .filter((dep): dep is OnboardingTask => Boolean(dep && !dep.isCompleted));

                    return (
                      <div
                        key={task.id}
                        className={`p-4 rounded-xl border text-xs transition-colors flex items-start gap-3 ${
                          task.isCompleted
                            ? 'bg-slate-50/70 border-slate-200/80'
                            : 'bg-white border-slate-200/90 hover:border-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            handleToggleTask(currentJourney.id, task.id, Boolean(task.isCompleted))
                          }
                          className="mt-0.5 shrink-0 text-slate-400 hover:text-[#174EA6] transition-colors cursor-pointer"
                          title={
                            blockingDeps.length > 0
                              ? `Blocked by: ${blockingDeps.map((d) => d.title).join(', ')}`
                              : task.isCompleted
                                ? 'Mark as pending'
                                : 'Mark as completed'
                          }
                        >
                          {task.isCompleted ? (
                            <CheckCircle2 className="w-5 h-5 text-[#174EA6] fill-[#EFF6FF]" />
                          ) : blockingDeps.length > 0 ? (
                            <Lock className="w-4 h-4 text-amber-600 mt-0.5" />
                          ) : (
                            <Circle className="w-5 h-5 text-slate-300 hover:text-[#174EA6]" />
                          )}
                        </button>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <span
                              className={`font-semibold text-[13px] leading-snug ${
                                task.isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                              }`}
                            >
                              {task.title}
                            </span>
                            <span className="text-[11px] font-medium text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md shrink-0 whitespace-nowrap">
                              {task.timeline}
                            </span>
                          </div>

                          {task.description && task.description.trim() !== task.title.trim() && (
                            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                              {task.description}
                            </p>
                          )}

                          {blockingDeps.length > 0 && !task.isCompleted && (
                            <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-md">
                              <Lock className="w-3 h-3 shrink-0" />
                              <span className="truncate">Blocked by: {blockingDeps[0].title}</span>
                            </div>
                          )}

                          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]">
                            <div className="truncate">
                              <span className="font-semibold text-slate-800">{task.department}</span>
                              <span className="text-slate-400"> · </span>
                              <span className="text-slate-500">
                                {task.assignedToName || task.assignedRole}
                              </span>
                            </div>

                            {task.completedAt ? (
                              <span
                                title={task.completedAt}
                                className="text-emerald-700 font-medium inline-flex items-center gap-1 shrink-0"
                              >
                                <Check className="w-3 h-3" /> Done {formatCompletedAt(task.completedAt)}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSendReminder(task)}
                                className="text-xs font-medium text-slate-600 hover:text-[#174EA6] inline-flex items-center gap-1 cursor-pointer shrink-0"
                              >
                                <Bell className="w-3 h-3" />
                                <span>Remind</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredTasks.length === 0 && (
                <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500">
                  <AlertCircle className="w-7 h-7 mx-auto text-slate-300 mb-2" />
                  <p className="text-sm font-semibold text-slate-900">
                    No onboarding tasks match your filters
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Reset the team, timeline, or status filters to view the full checklist.
                  </p>
                </div>
              )}
            </div>
          )}

      {/* =========================================================================
          TAB 2: 90-DAY PROBATION & MILESTONES TIMELINE
         ========================================================================= */}
      {activeTab === 'milestones' && (() => {
        const milestonePhases = [
          {
            index: 0,
            shortTitle: 'Pre-Boarding',
            title: 'Pre-Boarding: Before Resumption',
            owner: 'IT & Systems Setup',
            timelines: ['Before Resumption'],
            badge: null,
            bullets: [
              'Create official @citadel.ng email address for new hire',
              'Set up account permissions for all required platforms and software',
              'Prepare computer, phone equipment, and necessary tech accessories',
            ],
          },
          {
            index: 1,
            shortTitle: 'Day 1 & 2',
            title: 'Day 1 & Day 2: Welcome, Orientation & Role Alignment',
            owner: 'Manager, PCCM & Buddy',
            timelines: ['Day 1', 'Day 2'],
            badge: null,
            bullets: [
              'Manager sends departmental welcome email introducing new hire',
              'Host welcome meeting to kick off first day and introduce team',
              'Formally assign and introduce mentor / onboarding buddy',
              'Prioritize intro calls with close collaborating colleagues',
              'Day 2: Ministry introduction, role fit, and performance expectations walk-through',
              'PCCM transmits new hire welcome packet and essential policies (handbook, hours, SOPs)',
              'Buddy gives tour of office, parking spots, break room, and chapel',
            ],
          },
          {
            index: 2,
            shortTitle: 'Week 1–2',
            title: 'Week 1 & Week 2: HRIS Records, Payroll & Regular Check-ins',
            owner: 'Finance, PCCM & Buddy',
            timelines: ['Week 1', '1st Two Weeks'],
            badge: null,
            bullets: [
              'Document role and compensation details in Citadel HRIS system',
              'Finance adds new employee to payroll ledger and confirms bank, tax, and RSA info',
              'Buddy conducts regular daily and weekly check-ins across the first two weeks',
            ],
          },
          {
            index: 3,
            shortTitle: '3 Weeks',
            title: '1st Three Weeks: Policy & KPI Understanding Review',
            owner: 'PCCM HR',
            timelines: ['1st Three Weeks'],
            badge: 'Mandatory Review',
            bullets: [
              'Formal review meeting scheduled by PCCM to evaluate comprehension of ministry policies, detailed Job Description, and departmental KPIs.',
            ],
          },
          {
            index: 4,
            shortTitle: '30 Days',
            title: '1st Month (30 Days): Background Checks & 30-Day Milestone Review',
            owner: 'PCCM & Line Manager',
            timelines: ['1st Month'],
            badge: 'Role-Dependent Checks',
            bullets: [
              'Complete employee background verification (guarantors, reference checks, certificates)',
              '30-Day Milestone Check: Ascertain progress and identify early difficulties before first performance review',
            ],
          },
          {
            index: 5,
            shortTitle: '60 Days',
            title: '2nd Month (60 Days): Mid-Probation Tools & Difficulties Review',
            owner: 'Line Manager & PCCM',
            timelines: ['60 Days'],
            badge: 'HR Check-In',
            bullets: [
              'Confirm every resource or tool required for success in the role has been provisioned to the new hire',
              'Intermediate review with Manager and HR to address operational roadblocks ahead of confirmation',
            ],
          },
          {
            index: 6,
            shortTitle: '90 Days',
            title: 'End of Probation (90 Days): Joint Evaluation & Confirmation',
            owner: 'Unit Manager & PCCM',
            timelines: ['90 Days'],
            badge: 'Probation Confirmation',
            highlight: true,
            bullets: [
              'Formal evaluation with Unit Manager and PCCM for permanent appointment',
              'Issuance of official confirmation letter of employment',
              'Onboarding team assessment on execution of induction duties',
            ],
          },
          {
            index: 7,
            shortTitle: 'Post-90d',
            title: 'Post-Three-Month: Continuous Assimilation',
            owner: 'Ongoing Review',
            timelines: ['Post-3-Months'],
            badge: null,
            bullets: [
              'Assimilation continues beyond 90 days through periodic check-ins to track progress and resolve bottlenecks ahead of the first annual performance review.',
            ],
          },
        ];

        const visiblePhases =
          selectedMilestonePhase === null
            ? milestonePhases
            : milestonePhases.filter((p) => p.index === selectedMilestonePhase);

        return (
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
            <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-[#174EA6]" />
                  <span>90-Day Probation &amp; Milestone Roadmap</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Select a milestone phase below to focus on its deliverables or inspect live task completion across all 8 phases.
                </p>
              </div>
              {selectedMilestonePhase !== null && (
                <button
                  type="button"
                  onClick={() => setSelectedMilestonePhase(null)}
                  className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium self-start sm:self-auto cursor-pointer"
                >
                  Show All Phases
                </button>
              )}
            </div>

            {/* Interactive Milestone Phase Navigator */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              <button
                type="button"
                onClick={() => setSelectedMilestonePhase(null)}
                className={`h-8 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  selectedMilestonePhase === null
                    ? 'bg-[#174EA6] text-white'
                    : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200'
                }`}
              >
                All Phases
              </button>
              {milestonePhases.map((phase) => {
                const phaseTasks = (currentJourney.tasks || []).filter((t) =>
                  phase.timelines.includes(t.timeline)
                );
                const doneCount = phaseTasks.filter((t) => t.isCompleted).length;
                const isSelected = selectedMilestonePhase === phase.index;
                return (
                  <button
                    key={phase.index}
                    type="button"
                    onClick={() => setSelectedMilestonePhase(isSelected ? null : phase.index)}
                    className={`h-8 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 inline-flex items-center gap-1.5 ${
                      isSelected
                        ? 'bg-[#174EA6] text-white'
                        : 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-200'
                    }`}
                  >
                    <span>{phase.shortTitle}</span>
                    {phaseTasks.length > 0 && (
                      <span
                        className={`text-[10px] tabular-nums px-1.5 py-0.25 rounded-full ${
                          isSelected
                            ? 'bg-white/20 text-white'
                            : doneCount === phaseTasks.length
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {doneCount}/{phaseTasks.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Milestone Cards */}
            <div className="space-y-3">
              {visiblePhases.map((phase) => {
                const phaseTasks = (currentJourney.tasks || []).filter((t) =>
                  phase.timelines.includes(t.timeline)
                );
                const doneCount = phaseTasks.filter((t) => t.isCompleted).length;
                return (
                  <div
                    key={phase.index}
                    className={`rounded-xl p-4 border transition-colors ${
                      phase.highlight
                        ? 'bg-[#EFF6FF]/60 border-[#BFDBFE]'
                        : 'bg-slate-50/60 border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 tabular-nums ${
                            phase.highlight
                              ? 'bg-[#174EA6] text-white'
                              : 'bg-white text-[#174EA6] border border-[#BFDBFE]'
                          }`}
                        >
                          {phase.index}
                        </span>
                        <h3 className="text-sm font-bold text-slate-900">{phase.title}</h3>
                      </div>
                      <div className="flex items-center gap-2">
                        {phaseTasks.length > 0 && (
                          <span className="text-[11px] font-semibold text-slate-600 bg-white px-2 py-0.5 rounded-full border border-slate-200 tabular-nums">
                            {doneCount} of {phaseTasks.length} tasks done
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                            phase.highlight
                              ? 'bg-[#174EA6] text-white border-[#174EA6]'
                              : phase.badge
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-white text-slate-600 border-slate-200'
                          }`}
                        >
                          {phase.badge || phase.owner}
                        </span>
                      </div>
                    </div>
                    <ul className="mt-3 space-y-1.5 text-xs text-slate-700">
                      {phase.bullets.map((item, bIdx) => (
                        <li key={bIdx} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-[#174EA6] shrink-0 mt-0.5" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* =========================================================================
          TAB 3: REQUIRED COMPLIANCE DOCUMENTS VAULT
         ========================================================================= */}
      {activeTab === 'documents' && (() => {
        const docs = currentJourney.requiredDocuments || [];
        const submittedDocs = docs.filter((d) => d.isSubmitted).length;
        const docsPct = docs.length > 0 ? Math.round((submittedDocs / docs.length) * 100) : 0;
        return (
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-[#174EA6]" />
                  <span>Required Compliance Documents</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Click any item to toggle verification status as personnel files are received.
                </p>
              </div>
              <div className="flex items-center gap-3 self-start sm:self-auto">
                <div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#174EA6] rounded-full transition-all duration-300"
                    style={{ width: `${docsPct}%` }}
                  />
                </div>
                <span className="text-xs font-semibold text-slate-700 bg-slate-50 px-2.5 py-1 rounded-full border border-slate-200 tabular-nums">
                  {submittedDocs} of {docs.length} received
                </span>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {docs.map((doc, idx) => (
                <div key={doc.id || idx} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <span
                      className={`w-7 h-7 rounded-full font-semibold text-xs flex items-center justify-center shrink-0 tabular-nums border ${
                        doc.isSubmitted
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-50 text-slate-600 border-slate-200'
                      }`}
                    >
                      {doc.isSubmitted ? <Check className="w-3.5 h-3.5 stroke-[2.5]" /> : idx + 1}
                    </span>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[13px] font-semibold text-slate-900">{doc.name}</h3>
                        {doc.isConditional && (
                          <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                            Conditional
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {doc.conditionNote || 'Mandatory compliance document for personnel file.'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    <button
                      type="button"
                      onClick={() => handleToggleDocument(doc.id, doc.isSubmitted)}
                      className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors border ${
                        doc.isSubmitted
                          ? 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100/70'
                          : 'text-slate-700 bg-white border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {doc.isSubmitted ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span>
                            Received{doc.submittedAt ? ` · ${formatCompletedAt(doc.submittedAt)}` : ''}
                          </span>
                        </>
                      ) : (
                        <>
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          <span>Mark Received</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* =========================================================================
          TAB 4: ON-SITE ORIENTATION & FACILITIES
         ========================================================================= */}
      {activeTab === 'orientation' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Gift className="w-4 h-4 text-[#174EA6]" />
                <span>On-Site Orientation &amp; Facilities Checklist</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Physical workstation staging, campus facility tours, staff ID issuance, and welcome pack reception.
              </p>
            </div>
            <span className="text-xs font-semibold text-slate-700 bg-slate-50 px-2.5 py-1 rounded-full border border-slate-200 self-start sm:self-auto tabular-nums">
              {(currentJourney.orientationItems || []).filter((i) => i.isCompleted).length} of{' '}
              {(currentJourney.orientationItems || []).length} verified
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(currentJourney.orientationItems || []).map((item, idx) => (
              <button
                key={item.id || idx}
                type="button"
                onClick={() => handleToggleOrientation(item.id, item.isCompleted)}
                className={`p-4 rounded-xl border text-left cursor-pointer transition-colors flex items-start gap-3 ${
                  item.isCompleted
                    ? 'bg-emerald-50/50 border-emerald-200'
                    : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/50'
                }`}
              >
                <div
                  className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 tabular-nums border ${
                    item.isCompleted
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                  }`}
                >
                  {item.isCompleted ? <Check className="w-3.5 h-3.5 stroke-[2.5]" /> : idx + 1}
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-[13px] font-semibold text-slate-900">{item.name}</h3>
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500">Facility Induction Step</span>
                    {item.isCompleted ? (
                      <span className="text-emerald-700 font-semibold inline-flex items-center gap-1 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                        <Check className="w-3 h-3" /> Completed
                      </span>
                    ) : (
                      <span className="text-amber-800 font-semibold bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                        Pending
                      </span>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB 5: ONBOARDING TEAM ACCOUNTABILITY & ROSTER
         ========================================================================= */}
      {activeTab === 'accountability' && (() => {
        const accountabilityCards: {
          dept: OnboardingDepartment;
          title: string;
          lead: string;
          scope: string;
          icon: any;
        }[] = [
          {
            dept: 'Manager',
            title: 'Department / Unit Manager',
            lead: currentJourney.teamRoster?.managerName || 'Assigned Department Head',
            scope: 'Welcome email, kick-off meeting, mentor pairing, role alignment, and recurring 1-on-1 check-ins.',
            icon: Briefcase,
          },
          {
            dept: 'PCCM',
            title: 'People, Culture & Change (HR)',
            lead: currentJourney.teamRoster?.pccmOfficerName || 'Dr. Bukola Adeleke / Sussan Afuwape',
            scope: 'Welcome packets, policy briefings, background verification, milestone tracking, and 90-day confirmation.',
            icon: ShieldCheck,
          },
          {
            dept: 'IT',
            title: 'IT & Digital Infrastructure',
            lead: currentJourney.teamRoster?.itLeadName || 'Femi Olatunji',
            scope: '@citadel.ng email provisioning, platform permissions, and workstation hardware staging.',
            icon: Laptop,
          },
          {
            dept: 'Finance',
            title: 'Finance & Account Team',
            lead: currentJourney.teamRoster?.financeLeadName || 'Kemi Adebayo (Finance Lead)',
            scope: 'Monthly payroll ledger enrollment and verification of bank details, tax ID, and RSA PIN.',
            icon: CreditCard,
          },
          {
            dept: 'Mentor',
            title: 'Mentor / Onboarding Buddy',
            lead: currentJourney.teamRoster?.mentorBuddyName || currentJourney.mentorBuddyName || 'Assigned Buddy',
            scope: 'Campus tours, two-week check-ins, meeting shadowing opportunities, and day-to-day Q&A.',
            icon: HeartHandshake,
          },
        ];

        return (
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="border-b border-slate-200 pb-4">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-[#174EA6]" />
                <span>Onboarding Team Accountability &amp; Assessment</span>
              </h2>
              <p className="text-xs text-slate-600 mt-1.5 bg-slate-50 px-3.5 py-2.5 rounded-lg border border-slate-200">
                Every member of the onboarding team is assessed on timely completion of their assigned induction responsibilities across the 90-day cycle.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {accountabilityCards.map((card) => {
                const Icon = card.icon;
                const stats = getDeptStats(card.dept);
                return (
                  <div
                    key={card.dept}
                    className="p-4 rounded-xl border border-slate-200 bg-white flex flex-col justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#174EA6] bg-[#EFF6FF] px-2.5 py-1.5 rounded-lg border border-[#BFDBFE]">
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{card.title}</span>
                      </div>
                      <h3 className="text-sm font-bold text-slate-900 mt-3">{card.lead}</h3>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">{card.scope}</p>
                    </div>

                    <div className="pt-3 border-t border-slate-100 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500 font-medium">Execution</span>
                        <span className="font-semibold text-slate-900 tabular-nums">
                          {stats.completed}/{stats.total} ({stats.pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#174EA6] rounded-full transition-all duration-300"
                          style={{ width: `${stats.pct}%` }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setDepartmentFilter(card.dept);
                          setActiveTab('schedule');
                        }}
                        className="text-[11px] font-semibold text-[#174EA6] hover:text-[#0B1F3A] inline-flex items-center gap-1 cursor-pointer pt-0.5"
                      >
                        <span>Inspect {card.dept} tasks</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* =========================================================================
          TAB 6: WELCOME EMAIL TEMPLATE
         ========================================================================= */}
      {activeTab === 'welcome-email' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                New Hire Offer &amp; Welcome Email Template
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Outlines 72-hour offer acceptance, Job Description, 2 financial guarantors, 3 references, and 2-week credential deadline.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyWelcomeEmail}
              className="h-9 px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer self-start sm:self-auto shrink-0"
            >
              {copiedEmail ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
              <span>{copiedEmail ? 'Copied to Clipboard' : 'Copy Email'}</span>
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between text-xs text-slate-600 border-b border-slate-200 pb-3 gap-2">
              <span><span className="font-semibold text-slate-900">To:</span> {currentJourney?.employeeName || 'New Employee'}</span>
              <span><span className="font-semibold text-slate-900">Subject:</span> Offer of Employment &amp; Onboarding Requirements — The Citadel Global Community Church</span>
            </div>

            <div className="whitespace-pre-wrap text-[13px] leading-6 text-slate-700">
              {welcomeEmailTemplate || 'No template available.'}
            </div>
          </div>
        </div>
      )}
        </div>
      )}

      {/* =========================================================================
          MODAL: START ONBOARDING WIZARD (Chevron Stepper: Select > Details > Verify > Finish)
         ========================================================================= */}
      {isStartOnboardingModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full overflow-hidden flex flex-col max-h-[92vh]">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70 shrink-0">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <UserPlus className="w-5 h-5 text-[#2563EB]" />
                  <span>Start Employee Onboarding</span>
                </h3>
                <p className="text-xs text-slate-500 font-medium">
                  Follow the 4-step wizard to assign a standardized induction checklist and support team.
                </p>
              </div>
              <button
                onClick={() => setIsStartOnboardingModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Chevron Stepper Nav */}
            <div className="bg-slate-100 border-b border-slate-200 px-4 py-2 shrink-0">
              <ChevronStepper
                steps={[
                  { id: 1, title: 'Select', subtitle: 'Employee' },
                  { id: 2, title: 'Details', subtitle: 'Checklist' },
                  { id: 3, title: 'Verify', subtitle: 'Schedule & Team' },
                  { id: 4, title: 'Finish', subtitle: 'Review & Launch' },
                ]}
                currentStep={startOnboardingStep}
                onStepClick={(step) => {
                  if (step === 1) setStartOnboardingStep(1);
                  if (step === 2 && startEmployeeId) setStartOnboardingStep(2);
                  if (step === 3 && startEmployeeId && startChecklistId) setStartOnboardingStep(3);
                  if (step === 4 && startEmployeeId && startChecklistId) setStartOnboardingStep(4);
                }}
                variant="numbered"
              />
            </div>

            {/* Modal Wizard Body */}
            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              {/* STEP 1: SELECT EMPLOYEE */}
              {startOnboardingStep === 1 && (
                <div className="space-y-4 animate-fade-in">
                  <div>
                    <label htmlFor="start-employee-select" className="block text-xs font-bold text-slate-700 mb-1.5">
                      Choose Employee to Onboard <span className="text-[#111827]">*</span>
                    </label>
                    <div className="relative">
                      <select
                        id="start-employee-select"
                        name="employee"
                        value={startEmployeeId}
                        onChange={(e) => setStartEmployeeId(e.target.value)}
                        className="w-full appearance-none px-3.5 py-2.5 pr-10 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white cursor-pointer"
                        required
                      >
                        <option value="">-- Select Employee --</option>
                        {employeesList.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.fullName} ({emp.staffId} • {emp.jobTitle})
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>

                  {/* Selected Employee Preview Card */}
                  {(() => {
                    const selectedEmp = employeesList.find((e) => String(e.id) === String(startEmployeeId));
                    if (!selectedEmp) {
                      return (
                        <div className="rounded-xl border border-dashed border-slate-300 p-5 text-center bg-slate-50 text-slate-500">
                          <Users className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                          <p className="text-xs font-semibold">Select an employee from the dropdown above to view profile details.</p>
                        </div>
                      );
                    }
                    return (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                        <div className="flex items-center gap-3">
                          <div className="w-12 h-12 rounded-xl bg-slate-200 border border-slate-300 flex items-center justify-center font-black text-slate-700 text-sm shrink-0">
                            {selectedEmp.fullName.split(' ').map((n) => n[0]).join('').slice(0, 2)}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="text-sm font-black text-slate-900">{selectedEmp.fullName}</h4>
                              <span className="font-mono text-xs font-bold text-slate-600 bg-white px-2 py-0.5 rounded border border-slate-200">
                                {selectedEmp.staffId}
                              </span>
                            </div>
                            <p className="text-xs text-slate-600 font-medium">
                              {selectedEmp.jobTitle} &middot; {selectedEmp.departmentName}
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 text-xs">
                          <div>
                            <span className="text-slate-400 font-semibold block text-[10px] uppercase">Entity</span>
                            <span className="text-slate-800 font-bold">{selectedEmp.entityName}</span>
                          </div>
                          <div>
                            <span className="text-slate-400 font-semibold block text-[10px] uppercase">Manager / Lead</span>
                            <span className="text-slate-800 font-bold">{selectedEmp.managerName || 'Not assigned'}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* STEP 2: DETAILS (CHECKLIST TEMPLATE) */}
              {startOnboardingStep === 2 && (
                <div className="space-y-4 animate-fade-in">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="start-checklist-select" className="text-xs font-bold text-slate-700">
                        Select Checklist Template <span className="text-[#111827]">*</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsAddChecklistModalOpen(true)}
                        className="text-xs font-bold text-[#0B1F3A] hover:text-[#0369A1] flex items-center gap-1 cursor-pointer transition"
                      >
                        <Plus className="w-3.5 h-3.5 stroke-[3]" />
                        <span>Add Checklist</span>
                      </button>
                    </div>
                    <div className="relative">
                      <select
                        id="start-checklist-select"
                        name="checklist"
                        value={startChecklistId}
                        onChange={(e) => setStartChecklistId(e.target.value)}
                        className="w-full appearance-none px-3.5 py-2.5 pr-10 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white cursor-pointer"
                        required
                      >
                        <option value="">-- Select Checklist --</option>
                        {checklistTemplates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.title} ({tpl.duration})
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>

                  {/* Selected Checklist Template Preview */}
                  {(() => {
                    const selectedTpl = checklistTemplates.find((t) => String(t.id) === String(startChecklistId));
                    if (!selectedTpl) {
                      return (
                        <div className="rounded-xl border border-dashed border-slate-300 p-5 text-center bg-slate-50 text-slate-500">
                          <FileText className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                          <p className="text-xs font-semibold">Choose an onboarding checklist template from the dropdown above.</p>
                        </div>
                      );
                    }
                    return (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE]">
                            {selectedTpl.category}
                          </span>
                          <span className="text-xs font-mono font-bold text-slate-600 bg-white px-2 py-0.5 rounded border border-slate-200">
                            {selectedTpl.duration}
                          </span>
                        </div>

                        <div>
                          <h4 className="text-sm font-black text-slate-900">{selectedTpl.title}</h4>
                          <p className="text-xs text-slate-600 font-medium mt-1 leading-relaxed">
                            {selectedTpl.description}
                          </p>
                        </div>

                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 text-xs">
                          <div>
                            <span className="text-slate-400 font-semibold block text-[10px] uppercase">Target Audience</span>
                            <span className="text-slate-800 font-bold">{selectedTpl.targetAudience}</span>
                          </div>
                          <div>
                            <span className="text-slate-400 font-semibold block text-[10px] uppercase">Induction Tasks</span>
                            <span className="text-slate-800 font-bold">{selectedTpl.taskCount || selectedTpl.tasks?.length || 6} Tasks Queued</span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* STEP 3: VERIFY (SCHEDULE & TEAM) */}
              {startOnboardingStep === 3 && (
                <div className="space-y-4 animate-fade-in">
                  <div>
                    <label htmlFor="start-date-input" className="block text-xs font-bold text-slate-700 mb-1.5">
                      Resumption / Start Date <span className="text-[#111827]">*</span>
                    </label>
                    <input
                      id="start-date-input"
                      name="startDate"
                      type="date"
                      value={startDateInput}
                      onChange={(e) => setStartDateInput(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                      required
                    />
                  </div>

                  {/* Team Roster Grid */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Assigned Induction Team
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      <div className="p-3 rounded-lg border border-slate-200 bg-white">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Unit Manager</span>
                        <span className="font-bold text-slate-900 block mt-0.5">
                          {employeesList.find((e) => String(e.id) === String(startEmployeeId))?.managerName || 'Not assigned'}
                        </span>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-white">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">PCCM (HR) Lead</span>
                        <span className="font-bold text-slate-900 block mt-0.5">Dr. Bukola Adeleke</span>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-white">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">ICT / Systems Lead</span>
                        <span className="font-bold text-slate-900 block mt-0.5">Engr. Femi Olatunji</span>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 bg-white">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Assigned Buddy</span>
                        <span className="font-bold text-slate-900 block mt-0.5">Assigned Buddy</span>
                      </div>
                    </div>
                  </div>

                  {/* Compliance Documentation Notice */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#174EA6] shrink-0 mt-0.5" />
                    <p className="text-[11px] text-slate-600 font-medium">
                      Standard statutory compliance forms (Bio-Data, Emergency Contacts, NDA, Employee Handbook, SOP Manual) will be queued automatically upon launch.
                    </p>
                  </div>
                </div>
              )}

              {/* STEP 4: FINISH (REVIEW & LAUNCH) */}
              {startOnboardingStep === 4 && (
                <div className="space-y-4 animate-fade-in">
                  <div className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] p-4">
                    <div className="flex items-center gap-2 text-[#174EA6] font-black text-xs">
                      <CheckCircle2 className="w-4 h-4 text-[#174EA6]" />
                      <span>Ready to Initiate Onboarding</span>
                    </div>
                    <p className="text-xs text-[#174EA6] font-medium mt-1">
                      Review the onboarding parameters below before launching the official 3-month induction schedule.
                    </p>
                  </div>

                  {(() => {
                    const emp = employeesList.find((e) => String(e.id) === String(startEmployeeId));
                    const tpl = checklistTemplates.find((t) => String(t.id) === String(startChecklistId));
                    return (
                      <div className="border border-slate-200 rounded-xl bg-white p-4 space-y-3 text-xs">
                        <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                          <span className="text-slate-500 font-semibold">Staff Member:</span>
                          <span className="font-bold text-slate-900">{emp?.fullName || '—'} ({emp?.staffId})</span>
                        </div>
                        <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                          <span className="text-slate-500 font-semibold">Entity & Department:</span>
                          <span className="font-bold text-slate-900">{emp?.entityName} &middot; {emp?.departmentName}</span>
                        </div>
                        <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                          <span className="text-slate-500 font-semibold">Induction Checklist:</span>
                          <span className="font-bold text-slate-900">{tpl?.title} ({tpl?.duration})</span>
                        </div>
                        <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                          <span className="text-slate-500 font-semibold">Official Resumption Date:</span>
                          <span className="font-bold text-slate-900">{startDateInput}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 font-semibold">Initial Tasks Queued:</span>
                          <span className="font-bold text-slate-900">{tpl?.taskCount || 6} Tasks</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* Modal Wizard Navigation Footer */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (startOnboardingStep > 1) {
                    setStartOnboardingStep(startOnboardingStep - 1);
                  } else {
                    setIsStartOnboardingModalOpen(false);
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-200 transition cursor-pointer flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{startOnboardingStep === 1 ? 'Cancel' : 'Back'}</span>
              </button>

              <div className="text-xs text-slate-500 font-bold">
                Step <span className="text-black font-black">{startOnboardingStep}</span> of 4
              </div>

              {startOnboardingStep < 4 ? (
                <button
                  type="button"
                  onClick={() => {
                    if (startOnboardingStep === 1) {
                      if (!startEmployeeId) {
                        showToast('Please select an employee first.', true);
                        return;
                      }
                      setStartOnboardingStep(2);
                    } else if (startOnboardingStep === 2) {
                      if (!startChecklistId) {
                        showToast('Please choose a checklist template.', true);
                        return;
                      }
                      setStartOnboardingStep(3);
                    } else if (startOnboardingStep === 3) {
                      if (!startDateInput) {
                        showToast('Select a resumption date before continuing.', true);
                        return;
                      }
                      setStartOnboardingStep(4);
                    }
                  }}
                  className="h-9 px-5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <span>Next Step</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSaveNewOnboarding}
                  className="h-9 px-5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Check className="w-4 h-4 stroke-[2.5]" />
                  <span>Launch Onboarding Journey</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: ADD ONBOARDING CHECKLIST TEMPLATE
         ========================================================================= */}
      {isAddChecklistModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fade-in overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full my-6 overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center font-bold">
                  <ListChecks className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {editingTemplateId ? 'Edit Onboarding Checklist Template' : 'Create Onboarding Checklist Template'}
                  </h3>
                  <p className="text-[11px] text-slate-500">Design reusable onboarding workflows with task order &amp; prerequisites.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddChecklistModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/70 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveNewChecklist} className="p-6 space-y-4 overflow-y-auto flex-1">
              {/* Quick Load CGCC Standard Template Banner */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-xs font-semibold text-slate-900 block">CGCC Standard SOP Preset (30 March 2024)</span>
                  <p className="text-[11px] text-slate-500">
                    Auto-load the 19 standard tasks across Manager, HR, IT, Finance, and Mentor.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleLoadCgccStandardTasks}
                  className="h-8 px-3 rounded-lg bg-white hover:bg-slate-100 text-slate-800 border border-slate-200 font-semibold text-xs transition-colors cursor-pointer shrink-0"
                >
                  Load CGCC SOP Preset
                </button>
              </div>

              {/* Upload HR Custom Checklist File Banner */}
              <div className="p-3.5 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-xs font-semibold text-[#174EA6] block">
                    Import Custom Checklist File (CSV, TSV, JSON, or TXT)
                  </span>
                  <p className="text-[11px] text-slate-600">
                    Upload your own onboarding checklist document to populate tasks below and save as a reusable template.
                  </p>
                  {uploadedChecklistFileName && (
                    <p className="text-[11px] font-semibold text-[#174EA6] mt-1">
                      Loaded file: {uploadedChecklistFileName} ({templateCustomTasks.length} tasks)
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    onClick={handleDownloadSampleChecklistXlsx}
                    className="h-8 px-2.5 rounded-lg bg-white hover:bg-slate-50 text-[#174EA6] border border-[#BFDBFE] font-semibold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Sample Excel (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSampleChecklistCsv}
                    className="h-8 px-2.5 rounded-lg bg-white hover:bg-slate-50 text-[#174EA6] border border-[#BFDBFE] font-semibold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Sample CSV</span>
                  </button>
                  <label
                    data-testid="upload-checklist-modal-label"
                    className="h-8 px-3 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-[11px] transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Excel / CSV</span>
                    <input
                      type="file"
                      data-testid="upload-checklist-modal-input"
                      accept=".xlsx,.xls,.csv,.tsv,.json,.txt,.md"
                      onChange={(e) => void handleChecklistFileUpload(e, false)}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {checklistUploadError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{checklistUploadError}</span>
                </div>
              )}

              {checklistUploadWarnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] space-y-0.5">
                  {checklistUploadWarnings.map((warning, i) => (
                    <p key={i} className="font-medium">Note: {warning}</p>
                  ))}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Checklist Title <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={newChecklistTitle}
                  onChange={(e) => setNewChecklistTitle(e.target.value)}
                  placeholder="e.g., The Citadel Global Community Church — Standard Induction"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Category <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={newChecklistCategory}
                    onChange={(e) => setNewChecklistCategory(e.target.value as any)}
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white cursor-pointer"
                  >
                    <option value="General">General</option>
                    <option value="ICT & Systems">ICT & Systems</option>
                    <option value="Legal & Corporate">Legal & Corporate</option>
                    <option value="Pastoral & Ministry">Pastoral & Ministry</option>
                    <option value="Operations & Facilities">Operations & Facilities</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Duration <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newChecklistDuration}
                    onChange={(e) => setNewChecklistDuration(e.target.value)}
                    placeholder="e.g. 2 Weeks, 1 Month, 3 Months"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Target Audience <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={newChecklistTarget}
                  onChange={(e) => setNewChecklistTarget(e.target.value)}
                  placeholder="e.g., All Pastoral, Operations & Administrative Joiners"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Description
                </label>
                <textarea
                  value={newChecklistDesc}
                  onChange={(e) => setNewChecklistDesc(e.target.value)}
                  rows={2}
                  placeholder="Outline the scope and mandatory procedures in this induction checklist..."
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white resize-none"
                />
              </div>

              {/* Task Items Builder */}
              <div className="pt-2 border-t border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-slate-800">
                    Template Tasks &amp; Milestones ({templateCustomTasks.length} tasks added)
                  </label>
                  <span className="text-[10px] text-slate-500 font-semibold">Stakeholder &amp; Timeline Allocated</span>
                </div>

                {/* Add Item Row */}
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input
                      type="text"
                      placeholder="e.g., Conduct 1-on-1 milestone review"
                      value={newTaskInputTitle}
                      onChange={(e) => setNewTaskInputTitle(e.target.value)}
                      className="sm:col-span-6 px-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white font-medium focus:outline-none focus:border-[#174EA6]"
                    />
                    <select
                      value={newTaskInputDept}
                      onChange={(e) => setNewTaskInputDept(e.target.value as any)}
                      className="sm:col-span-3 px-2 py-1.5 rounded-lg border border-slate-300 text-xs bg-white font-medium focus:outline-none"
                    >
                      <option value="Manager">Manager</option>
                      <option value="PCCM">PCCM (Human Resources)</option>
                      <option value="IT">IT</option>
                      <option value="Finance">Finance</option>
                      <option value="Mentor">Mentor</option>
                    </select>
                    <select
                      value={newTaskInputTimeline}
                      onChange={(e) => setNewTaskInputTimeline(e.target.value as any)}
                      className="sm:col-span-3 px-2 py-1.5 rounded-lg border border-slate-300 text-xs bg-white font-medium focus:outline-none"
                    >
                      <option value="Before Resumption">Before Resumption</option>
                      <option value="Day 1">Day 1</option>
                      <option value="Day 2">Day 2</option>
                      <option value="Week 1">Week 1</option>
                      <option value="1st Two Weeks">1st Two Weeks</option>
                      <option value="1st Three Weeks">1st Three Weeks</option>
                      <option value="1st Month">1st Month</option>
                      <option value="60 Days">60 Days</option>
                      <option value="90 Days">90 Days</option>
                      <option value="Post-3-Months">Post-3-Months</option>
                    </select>
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-1">
                    <select
                      value={newTaskInputDepId}
                      onChange={(e) => setNewTaskInputDepId(e.target.value)}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs bg-white font-medium focus:outline-none flex-1"
                    >
                      <option value="">No prerequisite dependency</option>
                      {templateCustomTasks.map((prevTask) => (
                        <option key={prevTask.id} value={prevTask.id}>
                          Depends on: {prevTask.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleAddTaskToTemplate}
                      className="px-3 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition cursor-pointer flex items-center justify-center gap-1 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Task</span>
                    </button>
                  </div>
                </div>

                {/* List of Tasks in Template */}
                {templateCustomTasks.length > 0 && (
                  <div className="max-h-56 overflow-y-auto space-y-1.5 p-2 bg-slate-50 border border-slate-200 rounded-xl custom-scrollbar">
                    {templateCustomTasks.map((t, idx) => {
                      const depNames = (t.dependsOnTaskIds || [])
                        .map((depId) => templateCustomTasks.find((cand) => cand.id === depId)?.title)
                        .filter(Boolean);
                      return (
                      <div key={t.id || idx} className="p-2 rounded-lg bg-white border border-slate-200 flex items-center justify-between text-xs gap-2">
                        <div className="min-w-0 pr-2 flex items-center gap-2">
                          <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 flex items-center justify-center font-mono text-[10px] font-bold shrink-0">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-800 block truncate">{t.title}</span>
                            {depNames.length > 0 && (
                              <span className="text-[10px] text-[#B88A24] font-semibold block truncate">
                                Requires: {depNames.join(', ')}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                            {t.department}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] text-[10px] font-semibold">
                            {t.timeline}
                          </span>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveTemplateTask(idx, 'up')}
                            className="p-1 rounded border border-slate-200 text-slate-500 hover:text-black disabled:opacity-30 cursor-pointer"
                            title="Move up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === templateCustomTasks.length - 1}
                            onClick={() => handleMoveTemplateTask(idx, 'down')}
                            className="p-1 rounded border border-slate-200 text-slate-500 hover:text-black disabled:opacity-30 cursor-pointer"
                            title="Move down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveTaskFromTemplate(idx)}
                            className="text-[#111827] hover:text-[#111827] p-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsAddChecklistModalOpen(false)}
                  className="h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs inline-flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Check className="w-4 h-4 stroke-[2.5]" />
                  <span>{editingTemplateId ? 'Update SOP Template' : 'Save Reusable Template'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: CREATE ONBOARDING TASK
         ========================================================================= */}
      {isNewTaskModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl max-w-xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center">
                  <Plus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Create Onboarding Task</h3>
                  <p className="text-[11px] text-slate-500">Add an induction task to {currentJourney?.employeeName}'s journey</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsNewTaskModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleCreateTask} className="p-6 overflow-y-auto space-y-4 text-xs text-slate-800 custom-scrollbar">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Task Title <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Schedule 30-day progress and difficulty review"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={3}
                  placeholder="Provide guidance on obligations, meeting participants, or documentation requirements..."
                  value={newTaskDesc}
                  onChange={(e) => setNewTaskDesc(e.target.value)}
                  className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Responsible Team *</label>
                  <select
                    value={newTaskDept}
                    onChange={(e) => {
                      const dept = e.target.value as OnboardingDepartment;
                      setNewTaskDept(dept);
                      const roleMap: Record<string, 'PCCM' | 'Department Head' | 'Employee' | 'ICT' | 'Finance' | 'Mentor'> = {
                        Manager: 'Department Head',
                        PCCM: 'PCCM',
                        IT: 'ICT',
                        Finance: 'Finance',
                        Mentor: 'Mentor',
                        Operations: 'Department Head',
                      };
                      if (roleMap[dept]) setNewTaskRole(roleMap[dept]);
                    }}
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                  >
                    <option value="Manager">Unit Manager</option>
                    <option value="PCCM">People, Culture &amp; Change</option>
                    <option value="IT">IT &amp; Systems</option>
                    <option value="Finance">Finance &amp; Account</option>
                    <option value="Mentor">Mentor / Buddy</option>
                    <option value="Operations">Operations &amp; Facilities</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Assigned Role *</label>
                  <select
                    value={newTaskRole}
                    onChange={(e) => setNewTaskRole(e.target.value as any)}
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                  >
                    <option value="PCCM">PCCM</option>
                    <option value="Department Head">Department Head</option>
                    <option value="Employee">Employee (New Hire)</option>
                    <option value="ICT">ICT</option>
                    <option value="Finance">Finance</option>
                    <option value="Mentor">Mentor</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Due Timeline *</label>
                  <select
                    value={newTaskTimeline}
                    onChange={(e) => setNewTaskTimeline(e.target.value as any)}
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                  >
                    <option value="Before Resumption">Before Resumption</option>
                    <option value="Day 1">Day 1</option>
                    <option value="Day 2">Day 2</option>
                    <option value="Week 1">Week 1</option>
                    <option value="1st Two Weeks">1st Two Weeks</option>
                    <option value="1st Three Weeks">1st Three Weeks</option>
                    <option value="1st Month">1st Month (30 Days)</option>
                    <option value="60 Days">60 Days (Mid-Probation)</option>
                    <option value="90 Days">90 Days (End of Probation)</option>
                    <option value="Post-3-Months">Post-3-Months Continuous</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Assignee Name</label>
                  <input
                    type="text"
                    placeholder="e.g. Dr. Bukola Adeleke"
                    value={newTaskAssignee}
                    onChange={(e) => setNewTaskAssignee(e.target.value)}
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Due Date / Timeframe</label>
                  <input
                    type="text"
                    placeholder={`Defaults to ${newTaskTimeline}`}
                    value={newTaskDueDate}
                    onChange={(e) => setNewTaskDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
                  />
                </div>
              </div>

              {/* Conditional & Flag Toggles */}
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newTaskIsConditional}
                    onChange={(e) => setNewTaskIsConditional(e.target.checked)}
                    className="rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                  />
                  <span className="font-semibold text-slate-800 text-xs">Role-Dependent / Conditional Task</span>
                </label>

                {newTaskIsConditional && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Condition Details</label>
                    <input
                      type="text"
                      placeholder="e.g. Role dependent: background checks or confidential NDA where relevant"
                      value={newTaskConditionNote}
                      onChange={(e) => setNewTaskConditionNote(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6] bg-white"
                    />
                  </div>
                )}

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newTaskRequiresHr}
                    onChange={(e) => setNewTaskRequiresHr(e.target.checked)}
                    className="rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                  />
                  <span className="font-semibold text-slate-800 text-xs">Flag for HR Confirmation (Dates / Milestones)</span>
                </label>
              </div>

              {(currentJourney?.tasks?.length ?? 0) > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Prerequisite Tasks (Optional — blocks completion until finished)
                  </label>
                  <div className="max-h-28 overflow-y-auto space-y-1 p-2 border border-slate-200 rounded-xl bg-slate-50">
                    {currentJourney!.tasks.map((prevTask) => {
                      const checked = newTaskDependsOnIds.includes(prevTask.id);
                      return (
                        <label key={prevTask.id} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-white p-1 rounded">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setNewTaskDependsOnIds([...newTaskDependsOnIds, prevTask.id]);
                              } else {
                                setNewTaskDependsOnIds(newTaskDependsOnIds.filter((id) => id !== prevTask.id));
                              }
                            }}
                            className="rounded border-slate-300 text-[#174EA6]"
                          />
                          <span className="truncate font-medium text-slate-800">{prevTask.title}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Modal Actions */}
              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsNewTaskModalOpen(false)}
                  className="h-9 px-4 border border-slate-200 bg-white rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer"
                >
                  Create Task
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: OFFICIAL CITADEL SOP VIEWER (Full Document Presentation)
         ========================================================================= */}
      {isSopModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">The Citadel Global Community Church</h3>
                  <p className="text-xs text-[#174EA6] font-semibold">
                    Onboarding Checklist &amp; Schedule (SOP)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsSopModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Document Body */}
            <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-800 custom-scrollbar">
              {/* Introduction Box */}
              <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h4 className="font-bold text-slate-900 text-xs uppercase tracking-wider">Introduction</h4>
                  <span className="text-[11px] font-semibold text-[#174EA6] bg-[#EFF6FF] border border-[#BFDBFE] px-2.5 py-0.5 rounded-full">
                    Dated 30 March 2024
                  </span>
                </div>
                <p className="text-slate-700 leading-relaxed">
                  The onboarding checklist and schedule is designed to serve as a guide on the induction and on-boarding process for new employees with the aim to help them settle properly into the ministry. This is a breakdown of activities and task that is coordinated by the onboarding team to help the new joiner learn about the ministry, organization structure, her policies and culture, values and people as well as to understand their job expectations and KPI&apos;s.
                </p>
                <div className="pt-2">
                  <strong className="text-slate-900 block mb-1">Onboarding Team:</strong>
                  <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-slate-700 font-medium list-disc list-inside">
                    <li>Department or Unit Manager/Supervisor</li>
                    <li>People, Culture &amp; Change (Human Resources)</li>
                    <li>IT</li>
                    <li>Finance &amp; Account</li>
                    <li className="sm:col-span-2">Mentor or Onboarding Buddy</li>
                  </ul>
                </div>
              </div>

              {/* Task Allocation Breakdown Table */}
              <div className="space-y-3">
                <h4 className="font-bold text-slate-900 text-xs uppercase tracking-wider border-b border-slate-200 pb-2">
                  New Hire Onboarding Task Allocation
                </h4>

                <div className="overflow-x-auto custom-scrollbar border border-slate-200 rounded-xl">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-slate-600 text-[11px] font-semibold uppercase tracking-wider border-b border-slate-200">
                        <th className="p-3">Team / Role</th>
                        <th className="p-3">Tasks &amp; Action Obligations</th>
                        <th className="p-3 w-36">Timeline</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-slate-800 font-medium">
                      <tr>
                        <td className="p-2.5 font-bold bg-slate-50 border-r border-slate-200" rowSpan={6}>Tasks for Managers</td>
                        <td className="p-2.5">Send a welcome email introducing your new hire.</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Coordinate a welcome meeting to kick off your new hire's first day and introduce the new hire to the team.</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Assign your new hire a mentor and/or onboarding buddy.</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Schedule your new hire’s first day meetings, prioritizing intro calls with colleagues who will work closely with the new hire.</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Give the new employee an introduction to the ministry, including how their roles fits in and any performance expectations you'll have.</td>
                        <td className="p-2.5 font-bold">Day 2</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Invite your new employee to recurring one-on-one meetings to provide regular check-ins.</td>
                        <td className="p-2.5 font-bold">1st Three Months of Resumption</td>
                      </tr>

                      {/* PCCM */}
                      <tr className="border-t-2 border-slate-300">
                        <td className="p-2.5 font-bold bg-slate-50 border-r border-slate-200" rowSpan={6}>Tasks for People, Culture &amp; Change Team</td>
                        <td className="p-2.5">Send out a new hire welcome packet that includes the forms and documents new hires must complete.</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Share essential ministry policies (e.g., hours of operation, dress code, employee handbook, SOPs, etc.)</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Document the new hire's role and compensation information in your HRIS system or records.</td>
                        <td className="p-2.5 font-bold">Week 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Complete background check of new hire (Employee verification, Guarantors verification, Reference checks, etc) - <em>Role dependent</em>.</td>
                        <td className="p-2.5 font-bold">Within the first month of resumption</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Schedule a meeting to review the new hire's understanding of ministry’s policies (same as above), Job Description &amp; KPI's.</td>
                        <td className="p-2.5 font-bold">1st Three weeks of Resumption</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Schedule periodic reviews of important milestones during 90-day probationary period with new hire and the new hire's manager; evaluation and confirmation.</td>
                        <td className="p-2.5 font-bold">1st three Months / End of probation</td>
                      </tr>

                      {/* Finance */}
                      <tr className="border-t-2 border-slate-300">
                        <td className="p-2.5 font-bold bg-slate-50 border-r border-slate-200" rowSpan={2}>Tasks for Finance &amp; Account Team</td>
                        <td className="p-2.5">Add the new employee to the payroll.</td>
                        <td className="p-2.5 font-bold">Week 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Confirm employee financial details.</td>
                        <td className="p-2.5 font-bold">Week 1</td>
                      </tr>

                      {/* IT */}
                      <tr className="border-t-2 border-slate-300">
                        <td className="p-2.5 font-bold bg-slate-50 border-r border-slate-200" rowSpan={3}>IT Onboarding Checklist</td>
                        <td className="p-2.5">Create an email address for the new hire.</td>
                        <td className="p-2.5 font-bold">Before Resumption</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Set up account permissions for any platforms or software the role requires.</td>
                        <td className="p-2.5 font-bold">Before Resumption</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Prepare a computer and any phone equipment or tech accessories a new hire may need.</td>
                        <td className="p-2.5 font-bold">Before Resumption</td>
                      </tr>

                      {/* Mentor / Buddy */}
                      <tr className="border-t-2 border-slate-300">
                        <td className="p-2.5 font-bold bg-slate-50 border-r border-slate-200" rowSpan={4}>Mentor or Onboarding Buddy Checklist</td>
                        <td className="p-2.5">Take your new hire on a tour of the office.</td>
                        <td className="p-2.5 font-bold">Day 1</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Schedule regular check-ins throughout the first two weeks.</td>
                        <td className="p-2.5 font-bold">1st Two Weeks</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Invite new hires to shadow relevant meetings or projects.</td>
                        <td className="p-2.5 font-bold">Through Probationary period</td>
                      </tr>
                      <tr>
                        <td className="p-2.5">Be responsive to ad hoc questions throughout the day!</td>
                        <td className="p-2.5 font-bold">Through Probationary period</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Required Documents Section */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <h4 className="font-black text-black text-sm uppercase tracking-wider">Required Onboarding Documents for New Hires</h4>
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-700 font-semibold list-disc list-inside">
                  <li>Benefits enrollment paperwork</li>
                  <li>Emergency contact information</li>
                  <li>Employee handbook featuring all company policies</li>
                  <li>Standard Operating Procedure manual</li>
                  <li>Payroll information</li>
                  <li>Employee Bio-data form</li>
                  <li className="sm:col-span-2">Non-disclosure agreement, non-compete, or confidentiality agreement (if applicable)</li>
                </ul>
              </div>

              {/* On-Site Orientation */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <h4 className="font-black text-black text-sm uppercase tracking-wider">On-Site Orientation Checklist</h4>
                <ul className="space-y-1 text-xs text-slate-700 font-medium list-disc list-inside">
                  <li>Show new hires their new office space, including important areas such as parking spots, break room.</li>
                  <li>Create employee ID.</li>
                  <li>Set up the new hire's work space, including any equipment they may need (e.g., computer, phone, business cards, office supplies, etc.).</li>
                  <li>Place a welcome gift on the new hire’s desk (typically company swag such as a mug, t-shirt, or stationery).</li>
                </ul>
              </div>

              {/* Closing Principles */}
              <div className="p-4 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] space-y-2">
                <h4 className="font-bold text-[#174EA6] text-xs uppercase tracking-wider">Closing Operational Principle</h4>
                <p className="text-slate-700 leading-relaxed">
                  While this is a three months onboarding schedule, the onboarding and assimilation process of new employees is continuous and should be reviewed periodically to ascertain the progress of the new employee and areas of difficulty before the employee&apos;s first performance review. All resource or tool required for success in the role should be provided to the new hire.
                </p>
                <p className="text-[#174EA6] font-semibold text-xs pt-1">
                  Every member of the onboarding team will also be assessed on their responsible task through the onboarding process and period.
                </p>
              </div>

              {/* Document Sign-off Footer */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between text-xs gap-2">
                <div className="text-slate-700">
                  <span className="font-semibold text-slate-900">Prepared By: </span>
                  <span>Sussan Afuwape</span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="font-semibold text-slate-900">For: </span>
                  <span>The Citadel Global Community Church</span>
                </div>
                <span className="font-mono font-semibold text-slate-600">Date: 30 March 2024</span>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setIsSopModalOpen(false)}
                className="h-9 px-5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                Close Document
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Day-90 Probation Decision Modal (ONB-01) */}
      {isProbationModalOpen && currentJourney && (
        <div
          data-testid="probation-decision-modal"
          role="dialog"
          aria-modal="true"
          aria-label={`Probation Decision for ${currentJourney.employeeName}`}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsProbationModalOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in"
        >
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
            <div className="bg-[#0B1F3A] text-white px-5 py-4 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white">Day-90 Probation Decision</h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {currentJourney.employeeName} ({currentJourney.staffId}) · {currentJourney.departmentName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsProbationModalOpen(false)}
                aria-label="Close Probation Decision Modal"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitProbationDecision} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-2">Outcome Decision</label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'CONFIRM', label: 'Confirm Permanent', tone: 'bg-[#EFF6FF] border-[#174EA6] text-[#174EA6]' },
                      { id: 'EXTEND', label: 'Extend Probation', tone: 'bg-amber-50 border-amber-400 text-amber-800' },
                      { id: 'REJECT', label: 'End Probation', tone: 'bg-rose-50 border-rose-400 text-rose-800' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`probation-option-${opt.id}`}
                      onClick={() => setProbationDecision(opt.id)}
                      className={`p-2.5 rounded-xl border text-center font-semibold transition cursor-pointer ${
                        probationDecision === opt.id
                          ? opt.tone
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {probationDecision === 'CONFIRM' && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Effective Confirmation Date
                  </label>
                  <input
                    type="date"
                    value={probationConfirmationDate}
                    onChange={(e) => setProbationConfirmationDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-900"
                  />
                </div>
              )}

              {probationDecision === 'EXTEND' && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Extension Duration (Months)
                  </label>
                  <select
                    value={probationExtensionMonths}
                    onChange={(e) => setProbationExtensionMonths(Number(e.target.value))}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    {[1, 2, 3, 4, 5, 6].map((m) => (
                      <option key={m} value={m}>
                        {m} {m === 1 ? 'Month' : 'Months'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Evaluation &amp; Decision Notes <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  data-testid="probation-notes-input"
                  placeholder="Summarize 90-day evaluation review and HR/manager sign-off rationale..."
                  value={probationNotes}
                  onChange={(e) => setProbationNotes(e.target.value)}
                  className="w-full p-3 rounded-lg border border-slate-300 bg-white text-slate-900"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSubmittingProbation}
                  onClick={() => setIsProbationModalOpen(false)}
                  className="h-9 px-4 rounded-lg border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingProbation}
                  data-testid="submit-probation-decision-btn"
                  className="h-9 px-5 rounded-lg bg-[#0B1F3A] hover:bg-[#174EA6] text-white font-semibold transition cursor-pointer disabled:opacity-60"
                >
                  {isSubmittingProbation ? 'Recording...' : 'Record Probation Decision'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
