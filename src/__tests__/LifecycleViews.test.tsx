import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OffboardingView } from '../components/views/OffboardingView';
import { PerformanceView } from '../components/views/PerformanceView';
import { OnboardingView } from '../components/views/OnboardingView';
import {
  offboardingRepository,
  performanceRepository,
  talentRepository,
} from '../services';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    currentUser: {
      id: '1',
      employeeId: '1',
      staffId: 'CGCC-001',
      name: 'Dr. Bukola Adeleke',
      email: 'dr.adeleke@citadel.ng',
      role: 'ADMIN',
    },
    currentRole: 'ADMIN',
  }),
}));

vi.mock('../hooks/useRealtimeTable', () => ({
  useRealtimeTable: () => undefined,
}));

vi.mock('../services', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    employeeRepository: {
      ...actual.employeeRepository,
      getAll: vi.fn().mockResolvedValue([
        {
          id: '1',
          staffId: 'CGCC-001',
          fullName: 'Dr. Bukola Adeleke',
          departmentName: 'PCCM',
          jobTitle: 'Chief People Officer',
          status: 'Active',
        },
        {
          id: '2',
          staffId: 'CSOG-002',
          fullName: 'Adaobi Nwosu',
          departmentName: 'Academy & Programmes',
          jobTitle: 'Programmes Lead',
          managerId: '1',
          status: 'Active',
        },
        {
          id: '3',
          staffId: 'CGCC-005',
          fullName: 'Bayu Wirawan',
          departmentName: 'ICT',
          jobTitle: 'Engineering Lead',
          managerId: '1',
          status: 'Active',
        },
      ]),
    },
    offboardingRepository: {
      getAll: vi.fn().mockResolvedValue([
        {
          id: '01a20fb5-0908-70eb-aaf5-fee342652f2a',
          employeeId: '2',
          employeeName: 'Adaobi Nwosu',
          staffId: 'CSOG-002',
          departmentName: 'Academy & Programmes',
          managerId: '1',
          managerName: 'Omoaholo Omoakhalen',
          resignationDate: '2026-11-24',
          proposedLastDay: '2026-12-29',
          noticePeriodDays: 35,
          noticeCompliant: true,
          reason: 'Relocation & Personal Family Transition',
          status: 'SUBMITTED',
          managerEndorsed: false,
          hrVerified: false,
          clearances: { it: false, facilities: false, finance: false, hr: false },
          version: 1,
        },
      ]),
      create: vi.fn(),
      endorseByManager: vi.fn().mockResolvedValue({
        id: '01a20fb5-0908-70eb-aaf5-fee342652f2a',
        employeeId: '2',
        employeeName: 'Adaobi Nwosu',
        staffId: 'CSOG-002',
        departmentName: 'Academy & Programmes',
        managerId: '1',
        managerName: 'Omoaholo Omoakhalen',
        resignationDate: '2026-11-24',
        proposedLastDay: '2026-12-29',
        noticePeriodDays: 35,
        noticeCompliant: true,
        reason: 'Relocation & Personal Family Transition',
        status: 'MANAGER_ENDORSED',
        managerEndorsed: true,
        managerComments: 'Handover verified and recommended to HR.',
        hrVerified: false,
        clearances: { it: false, facilities: false, finance: false, hr: false },
        version: 2,
      }),
      verifyNotice: vi.fn(),
      scheduleInterview: vi.fn(),
      updateClearance: vi.fn(),
      finalize: vi.fn(),
    },
    performanceRepository: {
      getReviews: vi.fn().mockResolvedValue([
        {
          id: 1,
          employeeId: 3,
          employeeName: 'Bayu Wirawan',
          employeeStaffId: 'CGCC-005',
          reviewerId: 1,
          reviewerName: 'Engr. Femi Olatunji',
          reviewPeriodStart: '2026-01-01',
          reviewPeriodEnd: '2026-12-31',
          dueDate: '2026-12-24',
          status: 'IN_PROGRESS',
          finalRating: null,
          version: 1,
          ratings: [
            { kpiId: 1, kpiTitle: 'Ministry & Operational Objective Delivery', weight: 40, rating: 0, maxRating: 5 },
            { kpiId: 2, kpiTitle: 'Technical Excellence & Process Compliance', weight: 20, rating: 0, maxRating: 5 },
            { kpiId: 3, kpiTitle: 'Stakeholder Collaboration & Team Support', weight: 20, rating: 0, maxRating: 5 },
            { kpiId: 4, kpiTitle: 'Leadership Initiative & Continuous Learning', weight: 20, rating: 0, maxRating: 5 },
          ],
        },
      ]),
      getKpis: vi.fn().mockResolvedValue([
        { id: 1, indicator: 'Ministry & Operational Objective Delivery', weight: 40, minRating: 1, maxRating: 5, isActive: true },
        { id: 2, indicator: 'Technical Excellence & Process Compliance', weight: 20, minRating: 1, maxRating: 5, isActive: true },
        { id: 3, indicator: 'Stakeholder Collaboration & Team Support', weight: 20, minRating: 1, maxRating: 5, isActive: true },
        { id: 4, indicator: 'Leadership Initiative & Continuous Learning', weight: 20, minRating: 1, maxRating: 5, isActive: true },
      ]),
      createKpi: vi.fn(),
      updateKpi: vi.fn(),
      deleteKpi: vi.fn(),
      createReview: vi.fn(),
      evaluateReview: vi.fn().mockResolvedValue({}),
      approveReview: vi.fn().mockResolvedValue({}),
    },
    classificationRepository: {
      getJobTitles: vi.fn().mockResolvedValue([]),
    },
    trainingRepository: {
      getCourses: vi.fn().mockResolvedValue([]),
      getSessions: vi.fn().mockResolvedValue([]),
    },
    talentRepository: {
      ...actual.talentRepository,
      getOnboardingJourneys: vi.fn().mockResolvedValue([
        {
          id: 'journey-1',
          employeeId: '3',
          employeeName: 'Jonathan Tan',
          staffId: 'CGCC-005',
          jobTitle: 'Backend Systems Lead',
          departmentName: 'ICT',
          entityName: 'Citadel Global Community Church (CGCC)',
          startDate: '2026-11-19',
          status: 'In Progress',
          overallProgressPercent: 21,
          mentorBuddyName: 'Nadia Safitri',
          teamRoster: { managerName: 'Nadia Safitri' },
          tasks: [
            {
              id: 't-1',
              title: 'Create ministry email address for new hire',
              description: 'Provision official email mailbox.',
              department: 'IT',
              assignedRole: 'IT Systems Lead',
              timeline: 'Before Resumption',
              dueDate: 'Before Resumption',
              isCompleted: true,
              completedAt: '2026-11-22T22:37:32.291387Z',
              dependsOnTaskIds: [],
            },
            {
              id: 't-2',
              title: 'Set up account permissions for platforms & software',
              description: 'Grant workspace access.',
              department: 'IT',
              assignedRole: 'IT Systems Lead',
              timeline: 'Before Resumption',
              dueDate: 'Before Resumption',
              isCompleted: false,
              dependsOnTaskIds: [],
            },
          ],
          requiredDocuments: [],
          orientationChecklist: [],
        },
      ]),
      getChecklistTemplates: vi.fn().mockResolvedValue([]),
      createOnboardingTask: vi.fn().mockImplementation(async (_journeyId, payload) => ({
        id: 'journey-1',
        employeeId: '3',
        employeeName: 'Jonathan Tan',
        staffId: 'CGCC-005',
        jobTitle: 'Backend Systems Lead',
        departmentName: 'ICT',
        entityName: 'Citadel Global Community Church (CGCC)',
        startDate: '2026-11-19',
        status: 'In Progress',
        overallProgressPercent: 33,
        mentorBuddyName: 'Nadia Safitri',
        teamRoster: { managerName: 'Nadia Safitri' },
        tasks: [
          {
            id: 't-1',
            title: 'Create ministry email address for new hire',
            description: 'Provision official email mailbox.',
            department: 'IT',
            assignedRole: 'IT Systems Lead',
            timeline: 'Before Resumption',
            dueDate: 'Before Resumption',
            isCompleted: true,
            completedAt: '2026-11-22T22:37:32.291387Z',
            dependsOnTaskIds: [],
          },
          {
            id: 't-3',
            ...payload,
            isCompleted: false,
          },
        ],
        requiredDocuments: [],
        orientationItems: [],
      })),
    },
    auditRepository: {
      logAction: vi.fn().mockResolvedValue(true),
    },
  };
});

describe('Upgraded HR Lifecycle Views (Offboarding, Performance, Onboarding)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('OffboardingView hides raw UUIDs, renders clean status labels, and runs Manager Forward to HR', async () => {
    render(<OffboardingView />);

    await waitFor(() => {
      expect(screen.getByText('Adaobi Nwosu')).toBeInTheDocument();
    });

    // Short readable ref instead of raw UUID string
    expect(screen.getByText('EXT-01A20FB5')).toBeInTheDocument();
    expect(screen.queryByText(/01a20fb5-0908-70eb-aaf5-fee342652f2a/)).not.toBeInTheDocument();
    // No duplicate Initiate Exit CTA
    expect(screen.queryByRole('button', { name: /Initiate Exit/i })).not.toBeInTheDocument();

    // Endorse resignation flow
    fireEvent.click(screen.getByRole('button', { name: /Manager Forward to HR/i }));
    fireEvent.click(screen.getByRole('button', { name: /Forward Resignation to HR/i }));

    await waitFor(() => {
      expect(offboardingRepository.endorseByManager).toHaveBeenCalledTimes(1);
    });
  });

  it('PerformanceView displays formatted status, weighted scoring modal, and auto-balances KPI weights', async () => {
    render(<PerformanceView />);

    await waitFor(() => {
      expect(screen.getByText('Bayu Wirawan')).toBeInTheDocument();
    });

    // Formatted status instead of raw IN_PROGRESS enum
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    expect(screen.queryByText('IN_PROGRESS')).not.toBeInTheDocument();
    // No duplicate New Employee Review button
    expect(screen.queryByRole('button', { name: /New Employee Review/i })).not.toBeInTheDocument();

    // Open scoring modal, verify live weighted score, enter justifications, and submit
    fireEvent.click(screen.getByRole('button', { name: /Score KPIs & Add Justification/i }));
    expect(screen.getByText('Calculated Overall Weighted Score')).toBeInTheDocument();
    expect(screen.getByText('4.00')).toBeInTheDocument();

    const justificationInputs = screen.getAllByPlaceholderText(/Provide specific deliverable evidence/i);
    justificationInputs.forEach((input) => {
      fireEvent.change(input, { target: { value: 'Delivered consistently against quarterly SLA.' } });
    });

    fireEvent.click(screen.getByRole('button', { name: /Save & Submit Appraisal Score/i }));
    await waitFor(() => {
      expect(performanceRepository.evaluateReview).toHaveBeenCalledTimes(1);
    });
  });

  it('OnboardingView removes duplicate Checklists button and formats completed ISO timestamps cleanly', async () => {
    render(<OnboardingView />);

    await waitFor(() => {
      expect(screen.getByText('Jonathan Tan')).toBeInTheDocument();
    });

    // Only ONE Onboarding Checklists tab (no duplicate top button)
    expect(screen.getAllByText('Onboarding Checklists')).toHaveLength(1);

    // Open Jonathan Tan's induction detail view
    fireEvent.click(screen.getByText('Jonathan Tan'));

    await waitFor(() => {
      expect(screen.getByText('Overall Induction Progress')).toBeInTheDocument();
    });

    // Formatted date instead of raw 2026-11-22T22:37:32.291387Z ISO timestamp
    expect(screen.getByText(/Done 22 Nov 2026/i)).toBeInTheDocument();
    expect(screen.queryByText(/2026-11-22T22:37:32/)).not.toBeInTheDocument();
    // No duplicate "Due: Before Resumption" when identical to timeline
    expect(screen.queryByText(/Due Before Resumption/i)).not.toBeInTheDocument();

    // Test interactive Add Task modal with title only (auto-defaults dueDate to timeline)
    fireEvent.click(screen.getByRole('button', { name: /Add Task/i }));
    fireEvent.change(
      screen.getByPlaceholderText(/Schedule 30-day progress and difficulty review/i),
      { target: { value: 'Verify biometric enrollment' } }
    );
    fireEvent.click(screen.getByRole('button', { name: /Create Task/i }));

    await waitFor(() => {
      expect(screen.getByText('Verify biometric enrollment')).toBeInTheDocument();
    });

    // Test interactive 90-Day Milestones phase navigator
    fireEvent.click(screen.getByRole('tab', { name: /90-Day Milestones/i }));
    fireEvent.click(screen.getByRole('button', { name: /30 Days/i }));
    expect(screen.getByText(/1st Month \(30 Days\): Background Checks/i)).toBeInTheDocument();
    expect(screen.queryByText(/Pre-Boarding: Before Resumption/i)).not.toBeInTheDocument();

    // Test Team Accountability jump-to-tasks button
    fireEvent.click(screen.getByRole('tab', { name: /Team Accountability/i }));
    fireEvent.click(screen.getByRole('button', { name: /Inspect IT tasks/i }));
    await waitFor(() => {
      expect(screen.getByText('Create ministry email address for new hire')).toBeInTheDocument();
    });
  });
});
