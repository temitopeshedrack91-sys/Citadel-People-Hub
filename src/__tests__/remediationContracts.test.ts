import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  LaravelHolidayRepository,
  LaravelLeaveRepository,
  LaravelPayrollRepository,
  LaravelPerformanceRepository,
  LaravelRecruitmentPipelineRepository,
  LaravelTalentRepository,
} from '../services/laravelAdapter';
import {
  persistStatutoryRatesToServer,
  syncStatutoryRatesFromServer,
} from '../services/payrollStorage';
import { DEFAULT_NIGERIAN_STATUTORY_RATES } from '../domain/payroll/statutoryCalculator';
import { canAccessModule } from '../utils/rbac';
import { User } from '../types';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Remediation API Contract & RBAC Parity Tests (Phases A–E)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.citadel-test.local');
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('PAY-04/05/02 & AUD-05: LaravelPayrollRepository calls maker-checker, adjustment, and unverified-rule exception endpoints with exact backend contract', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/payroll/runs/42/submit')) {
        return mockJsonResponse({ data: { id: 42, status: 'pending_approval', total_gross: 500000, total_deduction: 50000, total_net: 450000 } });
      }
      if (url.endsWith('/api/v1/payroll/runs/42/approve')) {
        return mockJsonResponse({ data: { id: 42, status: 'approved', total_gross: 500000, total_deduction: 50000, total_net: 450000 } });
      }
      if (url.endsWith('/api/v1/payroll/runs/42/reject')) {
        return mockJsonResponse({ data: { id: 42, status: 'draft', rejection_reason: 'Mismatch' } });
      }
      if (url.endsWith('/api/v1/payroll/runs/42/adjustments')) {
        return mockJsonResponse({ data: { id: 43, run_type: 'adjustment', parent_run_id: 42, status: 'draft', total_gross: 25000, total_deduction: 0, total_net: 25000 } }, 201);
      }
      if (url.endsWith('/api/v1/payroll/runs/42/finalize')) {
        return mockJsonResponse({ data: { id: 42, status: 'processed', total_gross: 500000, total_deduction: 50000, total_net: 450000 } });
      }
      return mockJsonResponse({ message: `Unexpected ${init?.method} ${url}` }, 404);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const repo = new LaravelPayrollRepository();

    const submitted = await repo.submitPayrollRun('42');
    expect(submitted.status).toBe('pending_approval');

    const approved = await repo.approvePayrollRun('42');
    expect(approved.status).toBe('approved');

    const rejected = await repo.rejectPayrollRun('42', 'Mismatch');
    expect(rejected.status).toBe('draft');

    const adj = await repo.createAdjustmentRun('42', {
      reason: 'Retroactive overtime correction',
      adjustments: [{ employee_id: 7, bonus_total: 25000 }],
    });
    expect(adj.id).toBe('43');
    expect(adj.run_type).toBe('adjustment');

    const adjCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/api/v1/payroll/runs/42/adjustments'));
    const adjBody = JSON.parse(String(adjCall?.[1]?.body || '{}'));
    expect(adjBody.reason).toBe('Retroactive overtime correction');
    expect(adjBody.adjustments[0].bonus_total).toBe(25000);

    const finalized = await repo.finalizePayrollRun('42', {
      allowUnverifiedRuleException: true,
      exceptionReason: 'CFO authorized transitional PITA run',
    });
    expect(finalized.status).toBe('processed');

    const finalizeCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/api/v1/payroll/runs/42/finalize'));
    expect(finalizeCall).toBeDefined();
    const finalizeBody = JSON.parse(String(finalizeCall?.[1]?.body || '{}'));
    expect(finalizeBody.allow_unverified_rule_exception).toBe(true);
    expect(finalizeBody.exception_reason).toBe('CFO authorized transitional PITA run');
  });

  it('PAY-01/02: payrollStorage syncs statutory rules from and persists updates to DB-backed /payroll/tax-rules', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/payroll/tax-rules') && (!init?.method || init.method === 'GET')) {
        return mockJsonResponse({
          data: [
            {
              code: 'NG-PITA-2020',
              rules_payload: {
                minimum_tax_rate: 0.015,
                brackets: [
                  { band_width_annual: 300000, rate: 0.07 },
                  { band_width_annual: null, rate: 0.24 },
                ],
                statutory_rules: [
                  { code: 'PENSION_EMP', rate: 0.09, base: 'bht' },
                  { code: 'PENSION_ER', rate: 0.11, base: 'bht' },
                  { code: 'NHF', rate: 0.025, base: 'basic' },
                ],
              },
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/payroll/tax-rules/NG-PITA-2020') && init?.method === 'PUT') {
        return mockJsonResponse({ data: { code: 'NG-PITA-2020', version: 2 } });
      }
      return mockJsonResponse({ message: `Unexpected ${url}` }, 404);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const synced = await syncStatutoryRatesFromServer('NG-PITA-2020');
    expect(synced.pensionEmployeePercent).toBe(9);
    expect(synced.pensionEmployerPercent).toBe(11);
    expect(synced.payeMinimumTaxPercent).toBe(1.5);
    expect(synced.nhfEnabled).toBe(true);

    await persistStatutoryRatesToServer(
      { ...DEFAULT_NIGERIAN_STATUTORY_RATES, pensionEmployeePercent: 8.5 },
      'NG-PITA-2020'
    );

    const putCall = fetchMock.mock.calls.find(
      ([u, opts]) => String(u).endsWith('/api/v1/payroll/tax-rules/NG-PITA-2020') && opts?.method === 'PUT'
    );
    expect(putCall).toBeDefined();
    const putPayload = JSON.parse(String(putCall?.[1]?.body || '{}'));
    const empRule = putPayload.statutory_rules.find((r: any) => r.code === 'PENSION_EMP');
    expect(empRule.rate).toBeCloseTo(0.085, 5);
  });

  it('LVE-02/LVE-03: LaravelLeaveRepository uploads real FormData attachments and passes overridePayrollLock', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/leave-requests') && init?.method === 'POST') {
        return mockJsonResponse({
          data: {
            id: 'lr-10',
            employeeId: '5',
            leaveType: 'Medical / Sick Leave',
            status: 'Pending',
            attachmentName: 'clinic-note.pdf',
          },
        }, 201);
      }
      if (url.endsWith('/api/v1/leave-requests/lr-10/status') && init?.method === 'PATCH') {
        return mockJsonResponse({
          data: { id: 'lr-10', status: 'Cancelled' },
        });
      }
      return mockJsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const repo = new LaravelLeaveRepository();
    const medicalPdf = new File(['%PDF-1.4 sample'], 'clinic-note.pdf', { type: 'application/pdf' });

    await repo.submitRequest({
      employeeId: '5',
      employeeName: 'Grace Okafor',
      employeeStaffId: 'CGCC-006',
      entityName: 'CGCC',
      departmentName: 'PCCM',
      leaveType: 'Medical / Sick Leave',
      startDate: '2026-12-28',
      endDate: '2026-12-29',
      totalDays: 2,
      reason: 'Clinical follow-up',
      attachmentFile: medicalPdf,
    });

    const postCall = fetchMock.mock.calls[0];
    expect(postCall[1]?.body).toBeInstanceOf(FormData);
    const fd = postCall[1]?.body as FormData;
    expect(fd.get('attachment')).toBeInstanceOf(File);
    expect((fd.get('attachment') as File).name).toBe('clinic-note.pdf');
    expect(fd.get('reason')).toBe('Clinical follow-up');

    await repo.updateStatus('lr-10', 'Cancelled', 'Dr. Bukola', 'Payroll adjustment issued', {
      overridePayrollLock: true,
    });
    const patchBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body || '{}'));
    expect(patchBody.overridePayrollLock).toBe(true);
    expect(patchBody.status).toBe('Cancelled');
  });

  it('LVE-01 / REC-03 / REC-04 / ONB-01 / PERF-01 / PERF-03: adapters forward entity holiday scope, 2-stage interviews, probation decisions, calibration return & recommendations', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/holidays')) {
        return mockJsonResponse({ data: { id: 'h-1', title: 'Founders Day', entityId: 'CSOG', countryCode: 'NG' } }, 201);
      }
      if (url.endsWith('/api/v1/recruitment/candidates/12/interviews')) {
        return mockJsonResponse({
          data: {
            id: 99,
            interviewTitle: 'Stage 1 Technical Panel',
            interviewStage: 1,
            interviewMode: 'Physical - Technical',
            isHistorical: true,
            scheduledDate: '2026-11-10',
            result: 'Pending',
          },
        }, 201);
      }
      if (url.endsWith('/api/v1/onboarding-journeys/j-1/probation-decision')) {
        return mockJsonResponse({
          data: { id: 'j-1', probationStatus: 'confirmed', status: 'Completed', tasks: [] },
        });
      }
      if (url.endsWith('/api/v1/performance/reviews/77/return-for-calibration')) {
        return mockJsonResponse({ data: { id: 77, status: 'IN_PROGRESS', version: 4 } });
      }
      if (url.endsWith('/api/v1/performance/reviews/77/recommend-action')) {
        return mockJsonResponse({ data: { id: 'ev-1', status: 'PENDING_HR_APPROVAL', eventType: 'PROMOTION' } }, 201);
      }
      return mockJsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const holidayRepo = new LaravelHolidayRepository();
    await holidayRepo.create({
      title: 'Founders Day',
      fromDate: '2026-12-30',
      toDate: '2026-12-30',
      entityId: 'CSOG',
      countryCode: 'NG',
    });
    const holidayPayload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body || '{}'));
    expect(holidayPayload.entityId).toBe('CSOG');
    expect(holidayPayload.countryCode).toBe('NG');

    const recruitmentRepo = new LaravelRecruitmentPipelineRepository();
    const interview = await recruitmentRepo.scheduleInterview(12, {
      interviewTitle: 'Stage 1 Technical Panel',
      scheduledDate: '2026-11-10',
      interviewStage: 1,
      interviewMode: 'Physical - Technical',
      isHistorical: true,
    });
    expect(interview.interviewStage).toBe(1);
    expect(interview.interviewMode).toBe('Physical - Technical');
    expect(interview.isHistorical).toBe(true);

    const talentRepo = new LaravelTalentRepository();
    const decided = await talentRepo.decideProbation('j-1', {
      decision: 'CONFIRM',
      notes: '90-day probation passed cleanly',
      version: 3,
    });
    expect(decided.probationStatus).toBe('confirmed');

    const perfRepo = new LaravelPerformanceRepository();
    const returned = await perfRepo.returnForCalibration(77, {
      reason: 'Calibration committee requested weighting review',
      version: 3,
    });
    expect(returned.status).toBe('IN_PROGRESS');

    const recommended = await perfRepo.recommendAction(77, {
      eventType: 'PROMOTION',
      notes: 'Exceeded all Q4 deliverables',
    });
    expect(recommended.status).toBe('PENDING_HR_APPROVAL');
  });

  it('REC-02: RBAC allows MANAGER / DEPARTMENT_HEAD / BUSINESS_HEAD recruitment access while blocking EMPLOYEE and VIEWER', () => {
    const baseUser: User = {
      id: 'u-1',
      staffId: 'CGCC-010',
      name: 'Line Lead',
      email: 'lead@citadel.ng',
      role: 'MANAGER',
      entityId: 'CGCC',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-1',
      departmentName: 'ICT',
      jobTitle: 'Team Lead',
      avatarUrl: '',
      permissions: [],
    };

    expect(canAccessModule({ ...baseUser, role: 'MANAGER' }, 'recruitment')).toBe(true);
    expect(canAccessModule({ ...baseUser, role: 'DEPARTMENT_HEAD' }, 'recruitment')).toBe(true);
    expect(canAccessModule({ ...baseUser, role: 'BUSINESS_HEAD' }, 'recruitment')).toBe(true);
    expect(canAccessModule({ ...baseUser, role: 'EMPLOYEE' }, 'recruitment')).toBe(false);
    expect(canAccessModule({ ...baseUser, role: 'VIEWER' }, 'recruitment')).toBe(false);
  });
});
