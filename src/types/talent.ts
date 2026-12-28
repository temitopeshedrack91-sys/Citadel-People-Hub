/**
 * Talent, Onboarding & Performance Types
 * Citadel People Hub
 */

export interface RecruitmentRequisition {
  id: string;
  requisitionCode: string;
  jobTitle: string;
  entityId: string;
  entityName: string;
  departmentId: string;
  departmentName: string;
  openPositions: number;
  employmentType: string;
  status: 'Draft' | 'Approved' | 'Open' | 'Interviewing' | 'Filled' | 'Closed';
  targetDate: string;
  targetHiringDate?: string;
  hiringManager?: string;
  workLocation?: string;
  salaryBand?: string;
  justification?: string;
  interviewFormat?: string;
  sourcingChannel?: string;
  keyRequirements?: string;
  applicantsCount: number;
  candidates?: any[];
}

export interface CitadelRecruitmentStage {
  step: number;
  stageName: string;
  category: 'Request & Approval' | 'Sourcing' | 'Assessment' | 'Finalization';
  description: string;
  primaryActor: string;
  keyRequirement: string;
  slaDays: number;
  interviewType?: 'Physical - Technical' | 'Virtual - Competency-Based' | 'Two-Stage (Physical + Virtual)' | 'None';
}


export interface PreOnboardingItem {
  id: string;
  candidateName: string;
  position: string;
  entityName: string;
  departmentName: string;
  offerAcceptedDate: string;
  expectedStartDate: string;
  documentsVerified: boolean;
  backgroundCheckStatus: 'Pending' | 'In Progress' | 'Cleared' | 'Flagged';
  workstationReady: boolean;
  emailAccountCreated: boolean;
}

export type OnboardingDepartment =
  | 'Manager'
  | 'PCCM'
  | 'IT'
  | 'Finance'
  | 'Mentor'
  | 'Human Resources'
  | 'Operations'
  | (string & {});

export type OnboardingTimeline =
  | 'Before Resumption'
  | 'Day 1'
  | 'Day 2'
  | 'Week 1'
  | '1st Two Weeks'
  | '1st Three Weeks'
  | '1st Month'
  | 'Within 1st Month'
  | '1st Three Months'
  | '60 Days'
  | '90 Days'
  | 'Post-3-Months'
  | 'End of Probation'
  | (string & {});

export interface OnboardingRequiredDoc {
  id: string;
  name: string;
  isSubmitted: boolean;
  submittedAt?: string;
  isConditional?: boolean;
  conditionNote?: string;
}

export interface OnboardingOrientationItem {
  id: string;
  name: string;
  isCompleted: boolean;
  category?: string;
}

export interface OnboardingTeamRoster {
  managerName: string;
  pccmOfficerName: string;
  itLeadName: string;
  financeLeadName: string;
  mentorBuddyName: string;
}

export interface OnboardingTask {
  id: string;
  order?: number;
  title: string;
  description?: string;
  category?: string;
  department: OnboardingDepartment;
  timeline: OnboardingTimeline;
  assignedRole?: 'PCCM' | 'Department Head' | 'Employee' | 'ICT' | 'Finance' | 'Mentor' | string;
  responsibleRole?: string;
  assignedToName?: string;
  dueDate?: string;
  dependsOnTaskIds?: string[];
  isCompleted?: boolean;
  isComplete?: boolean;
  completedAt?: string;
  isConditional?: boolean;
  conditionNote?: string;
  requiresHrConfirmation?: boolean;
  status?: 'Pending' | 'In Progress' | 'Completed' | 'Waived' | string;
  reminderSentAt?: string;
  requiredDocument?: string;
}

export interface OnboardingChecklistTemplate {
  id: string;
  title: string;
  description: string;
  category: 'General' | 'Pastoral & Ministry' | 'Operations & Facilities' | 'Legal & Corporate' | 'ICT & Systems';
  targetAudience: string;
  duration: string;
  taskCount: number;
  tasks?: OnboardingTask[];
  version?: number;
  createdAt?: string;
}

export interface OnboardingJourney {
  id: string;
  employeeId: string;
  employeeName: string;
  staffId: string;
  jobTitle: string;
  entityName: string;
  departmentName: string;
  startDate: string;
  checklistId?: string;
  checklistTitle?: string;
  avatarUrl?: string;
  mentorName?: string;
  mentorBuddyName?: string;
  overallProgressPercent: number;
  status: 'In Progress' | 'Completed' | 'Delayed';
  tasks: OnboardingTask[];
  requiredDocuments?: OnboardingRequiredDoc[];
  orientationItems?: OnboardingOrientationItem[];
  teamRoster?: OnboardingTeamRoster;
  teamRosterIds?: Record<string, number | null>;
  probationStatus?: 'in_progress' | 'pending_confirmation' | 'confirmed' | 'extended' | 'rejected' | string;
  probationEndDate?: string | null;
  probationDecisionNotes?: string | null;
  version?: number;
  updatedAt?: string;
}

export interface PerformanceGoal {
  id: string;
  title: string;
  category: 'Strategic' | 'Operational' | 'Culture & Values' | 'Personal Development';
  weightPercent: number;
  targetMetric: string;
  progressPercent: number;
  status: 'On Track' | 'At Risk' | 'Achieved' | 'Behind';
}

export interface AppraisalCycle {
  id: string;
  cycleName: string;
  period: string; // e.g., '2026 Mid-Year Appraisal'
  status: 'Goal Setting' | 'Self Assessment' | 'Manager Review' | 'PCCM Calibration' | 'Completed';
  startDate: string;
  endDate: string;
  submissionRatePercent: number;
}

export type ExitStageStatus =
  | 'SUBMITTED'
  | 'MANAGER_REVIEWED'
  | 'NOTICE_VERIFIED'
  | 'INTERVIEW_SCHEDULED'
  | 'CLEARANCE_IN_PROGRESS'
  | 'OFFBOARDED';

export interface ExitInterviewDetails {
  date: string;
  time: string;
  interviewer: string;
  mode: 'In-Person' | 'MS Teams';
  feedback?: string;
}

export interface ExitClearances {
  it: boolean;
  facilities: boolean;
  finance: boolean;
  hr: boolean;
}

export interface ExitRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  staffId: string;
  departmentName: string;
  entityName: string;
  resignationDate: string;
  proposedLastDay: string;
  noticePeriodDays: number;
  noticeCompliant: boolean;
  reason: string;
  managerId?: string | null;
  managerName: string;
  managerEndorsed: boolean;
  managerEndorsedAt?: string | null;
  managerComments?: string | null;
  hrVerified: boolean;
  hrVerifiedAt?: string | null;
  contractNotes?: string | null;
  status: ExitStageStatus;
  exitInterview?: ExitInterviewDetails | null;
  clearances: ExitClearances;
  clearanceNotes?: Record<string, string>;
  blockingLoans?: string[];
  finalSettledAt?: string | null;
  settlementNotes?: string | null;
  version?: number;
  updatedAt?: string;
}
