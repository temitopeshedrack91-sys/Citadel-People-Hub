import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { AuthContext, PRESET_PERSONAS } from '../context/AuthContext';
import { ReportsView } from '../components/views/ReportsView';
import {
  LaravelPayrollRepository,
  LaravelPerformanceRepository,
} from '../services/laravelAdapter';
import { setLaravelAccessToken } from '../services/laravelClient';
import { reportRepository, employeeRepository, organizationRepository, leaveRepository } from '../services';

describe('Audit Remediation — Frontend Contracts, Security & Error Handling', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    setLaravelAccessToken(null);
    vi.unstubAllEnvs();
  });

  it('handles HTTP 204 No Content in LaravelPerformanceRepository.deleteKpi without throwing', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    setLaravelAccessToken('test-token-123');

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 204 })
    );
    global.fetch = fetchMock as any;

    const repo = new LaravelPerformanceRepository();
    await expect(repo.deleteKpi(42)).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.test/api/v1/performance/kpis/42');
    expect(init.method).toBe('DELETE');
  });

  it('removes the 18 unimplemented /payroll/* endpoints from LaravelPayrollRepository', () => {
    const repo = new LaravelPayrollRepository() as Record<string, any>;
    const removedMethods = [
      'getExcelTemplates',
      'createExcelTemplate',
      'getExcelTemplate',
      'updateExcelTemplate',
      'deleteExcelTemplate',
      'getImportBatches',
      'previewExcelUpload',
      'importExcelPayroll',
      'getImportBatch',
      'updateImportRow',
      'processImportBatch',
      'getAdjustments',
      'createAdjustment',
      'getPenaltyRules',
      'createPenaltyRule',
      'updatePenaltyRule',
      'deletePenaltyRule',
      'getProrationRecords',
    ];

    for (const method of removedMethods) {
      expect(repo[method]).toBeUndefined();
    }
  });

  it('surfaces report API failures with a Retry button instead of silently swallowing errors', async () => {
    const hrPersona = PRESET_PERSONAS.find((p) => p.user.role === 'ADMIN') || PRESET_PERSONAS[0];

    vi.spyOn(employeeRepository, 'getAll').mockResolvedValue([]);
    vi.spyOn(organizationRepository, 'getEntities').mockResolvedValue([]);
    vi.spyOn(organizationRepository, 'getDepartments').mockResolvedValue([]);
    vi.spyOn(leaveRepository, 'getAll').mockResolvedValue([]);
    const wfSpy = vi
      .spyOn(reportRepository, 'getWorkforceReport')
      .mockRejectedValueOnce(new Error('Workforce analytics service unavailable'))
      .mockResolvedValueOnce({
        totalEmployees: 12,
        totalActive: 11,
        byEntity: {},
        byDepartment: {},
        byGender: {},
        byEmploymentType: {},
      });
    vi.spyOn(reportRepository, 'getLeaveReport').mockResolvedValue({
      year: 2026,
      summary: { totalEntitled: 200, totalUsed: 40, totalPending: 5, totalRemaining: 155 },
      byCategory: [],
      requestsByStatus: { Approved: 3 },
    });

    render(
      <AuthContext.Provider
        value={{
          currentUser: hrPersona.user,
          currentRole: hrPersona.user.role,
          isAuthenticated: true,
          isLoading: false,
          backendEnabled: false,
          login: vi.fn(),
          register: vi.fn(),
          logout: vi.fn(),
          switchPersona: vi.fn(),
          refreshUser: vi.fn(),
        } as any}
      >
        <ReportsView />
      </AuthContext.Provider>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Workforce analytics service unavailable/i);
    });

    const retryBtn = screen.getByRole('button', { name: /Retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(wfSpy).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('blocks VIEWER role from ReportsView to match backend authorization', async () => {
    const viewerUser = {
      ...PRESET_PERSONAS[0].user,
      id: 'viewer-99',
      role: 'VIEWER' as const,
      name: 'Grace Okafor',
      email: 'grace@citadel.ng',
    };

    render(
      <AuthContext.Provider
        value={{
          currentUser: viewerUser,
          currentRole: 'VIEWER',
          isAuthenticated: true,
          isLoading: false,
          backendEnabled: false,
          login: vi.fn(),
          register: vi.fn(),
          logout: vi.fn(),
          switchPersona: vi.fn(),
          refreshUser: vi.fn(),
        } as any}
      >
        <ReportsView />
      </AuthContext.Provider>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Forbidden/i);
    });
  });

  it('authenticates realtime SSE via Authorization Bearer header rather than query string', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.example.test');
    vi.stubEnv('VITE_REALTIME_SSE', 'true');
    setLaravelAccessToken('secret-sanctum-token');

    const encoder = new TextEncoder();
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: connected\ndata: {"latestId":10}\n\n' +
              'id: 11\nevent: change\ndata: {"id":11,"table":"employees","eventType":"UPDATE","recordId":"5","payload":{"name":"Updated"}}\n\n'
          )
        );
        controller.close();
      },
    });

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/realtime/stream')) {
        return Promise.resolve(
          new Response(sseStream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ data: { latestId: 11, cursor: 11, hasMore: false, events: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });
    global.fetch = fetchMock as any;

    const { realtimeSync } = await import('../services/realtimeSync');
    const received: any[] = [];
    const unsubscribe = realtimeSync.subscribe('employees', (payload) => {
      received.push(payload);
    });

    try {
      await waitFor(() => {
        expect(received.length).toBeGreaterThanOrEqual(1);
      });

      const streamCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/realtime/stream'));
      expect(streamCall).toBeDefined();
      const [streamUrl, streamInit] = streamCall!;
      expect(String(streamUrl)).not.toContain('token=');
      expect(String(streamUrl)).not.toContain('secret-sanctum-token');
      expect(streamInit.headers.Authorization).toBe('Bearer secret-sanctum-token');
      expect(streamInit.headers.Accept).toBe('text/event-stream');
    } finally {
      unsubscribe();
    }
  });
});
