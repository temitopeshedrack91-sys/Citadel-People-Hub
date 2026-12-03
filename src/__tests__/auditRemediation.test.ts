import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateAttendancePunch,
  formatClockTimeLocal,
  parseTimeToMinutes,
} from '../domain/workbook/leaveAndAttendance';
import {
  inferRealtimeTablesFromPath,
  setLaravelAccessToken,
} from '../services/laravelClient';
import {
  LaravelDocumentRepository,
  LaravelPayrollRepository,
} from '../services/laravelAdapter';
import { canAccessModule } from '../utils/rbac';

describe('QA Audit Remediation — Cross-Module Regression Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLaravelAccessToken(null);
  });

  describe('Module 4 — Attendance ISO Timestamp Parsing & Local Formatting', () => {
    it('parses HH:MM, SQL datetime, and ISO-8601 timestamps without returning null', () => {
      expect(parseTimeToMinutes('08:15')).toBe(8 * 60 + 15);
      expect(parseTimeToMinutes('08:15:30')).toBe(8 * 60 + 15);
      expect(parseTimeToMinutes('2026-12-02 08:45:00')).toBe(8 * 60 + 45);
      expect(parseTimeToMinutes('2026-12-02T07:30:00.000000Z')).not.toBeNull();
      expect(parseTimeToMinutes('')).toBeNull();
      expect(parseTimeToMinutes(null)).toBeNull();
    });

    it('formats ISO timestamps into HH:MM and returns em-dash for null/empty punches', () => {
      expect(formatClockTimeLocal('08:05')).toBe('08:05');
      expect(formatClockTimeLocal('2026-12-02 09:20:00')).toBe('09:20');
      expect(formatClockTimeLocal('2026-12-02T07:15:00.000Z')).toMatch(/^\d{2}:\d{2}$/);
      expect(formatClockTimeLocal(null)).toBe('—');
      expect(formatClockTimeLocal('')).toBe('—');
    });

    it('does not misclassify a valid SQL datetime clock-in as Absent', () => {
      const result = evaluateAttendancePunch({
        entityName: 'CGCC',
        departmentName: 'ICT',
        date: '2026-12-02',
        clockInTime: '2026-12-02 08:10:00',
        clockOutTime: '2026-12-02 17:05:00',
      });
      expect(result.status).toBe('Present');
      expect(result.lateMinutes).toBe(0);
    });
  });

  describe('Module 5 — Employee Performance RBAC Alignment', () => {
    it('grants EMPLOYEE role access to the performance module', () => {
      expect(canAccessModule('EMPLOYEE', 'performance')).toBe(true);
    });
  });

  describe('Module 6 — Document FormData Boolean Encoding & Realtime Table Inference', () => {
    it('serializes isSensitive as "1" or "0" for Laravel boolean FormData validation', async () => {
      vi.stubEnv('VITE_API_BASE_URL', 'https://api.citadel.test');
      setLaravelAccessToken('test-token');

      let capturedForm: FormData | null = null;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        capturedForm = init?.body as FormData;
        return new Response(
          JSON.stringify({
            data: {
              id: 'doc-1',
              title: 'Policy Handbook',
              fileName: 'policy.pdf',
              fileSize: '120',
              fileType: 'application/pdf',
              category: 'Company Policy',
              accessLevel: 'Public',
              uploadedBy: 'HR',
              uploadedDate: '2026-12-02T10:00:00Z',
              version: '1.0',
              isSensitive: true,
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const repo = new LaravelDocumentRepository();
      const file = new File(['hello'], 'policy.pdf', { type: 'application/pdf' });
      await repo.uploadDocument(
        {
          title: 'Policy Handbook',
          fileName: 'policy.pdf',
          fileSize: '5',
          fileType: 'application/pdf',
          category: 'Company Policy',
          accessLevel: 'Public',
          uploadedBy: 'HR',
          version: '1.0',
          isSensitive: true,
        },
        file
      );

      expect(capturedForm).toBeInstanceOf(FormData);
      expect((capturedForm as unknown as FormData).get('isSensitive')).toBe('1');
    });

    it('infers realtime tables for shifts, overtimes, holidays, hrm_settings, and leave_categories', () => {
      expect(inferRealtimeTablesFromPath('/shifts/1')).toEqual(['shifts', 'employees']);
      expect(inferRealtimeTablesFromPath('/overtimes')).toEqual(['overtimes']);
      expect(inferRealtimeTablesFromPath('/holidays/2')).toEqual(['holidays']);
      expect(inferRealtimeTablesFromPath('/hrm-settings')).toEqual(['hrm_settings']);
      expect(inferRealtimeTablesFromPath('/leave-categories/3')).toEqual([
        'leave_categories',
        'leave_balances',
      ]);
    });
  });

  describe('Module 3 — Payroll Adapter Contract Alignment', () => {
    it('maps createSalaryTemplate and approveLoan payloads to Laravel backend contract', async () => {
      vi.stubEnv('VITE_API_BASE_URL', 'https://api.citadel.test');
      setLaravelAccessToken('test-token');

      const calls: Array<{ url: string; method?: string; body?: Record<string, any> }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        calls.push({
          url: String(url),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(
          JSON.stringify({
            data: {
              id: '1',
              name: 'Level 4 Engineer',
              base_salary: 650000,
              status: 'Approved',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const payroll = new LaravelPayrollRepository();
      await payroll.createSalaryTemplate({
        name: 'Level 4 Engineer',
        basic_salary: 650000,
        allowances: [
          { name: 'Housing Allowance', amount: 100000, is_percentage: false },
          { name: 'Transport Allowance', amount: 50000, is_percentage: false },
        ],
        deductions: [
          { name: 'PAYE Tax', amount: 7.5, is_percentage: true },
          { name: 'Pension Fund', amount: 8, is_percentage: true },
        ],
        pay_frequency: 'monthly',
        is_active: true,
      });

      await payroll.approveLoan('loan-42', 'supervisor', 'Approved by line manager');

      expect(calls[0].url).toContain('/api/v1/payroll/templates');
      expect(calls[0].body).toMatchObject({
        name: 'Level 4 Engineer',
        basic_salary: 650000,
        house_rent: 100000,
        conveyance_allowance: 50000,
        tax_percent: 7.5,
        provident_fund_percent: 8,
        pay_frequency: 'monthly',
      });

      expect(calls[1].url).toContain('/api/v1/payroll/loans/loan-42/approve');
      expect(calls[1].body).toMatchObject({
        step: 'supervisor',
        remarks: 'Approved by line manager',
      });
    });
  });
});
