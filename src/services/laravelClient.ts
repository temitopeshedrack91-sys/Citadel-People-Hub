/**
 * ============================================================
 * PROJECT: Citadel People Hub
 *
 * ORIGINAL AUTHOR: Vincent Agber
 * GITHUB: https://github.com/vincentagber
 * REPOSITORY: https://github.com/vincentagber/Citadel-People-Hub
 *
 * COPYRIGHT: © 2026 Vincent Agber
 * ALL RIGHTS RESERVED.
 *
 * This software is the intellectual property of Vincent Agber.
 *
 * Unauthorized reproduction, redistribution, or modification
 * of this software is prohibited except as expressly permitted
 * by the applicable licence or written authorization.
 *
 * For licensing and modification permissions, contact:
 * vincent.agber@citadel.org
 *
 * ============================================================
 */

/**
 * Citadel Laravel API HTTP Client
 *
 * Provides a resilient, type-safe HTTP client for interacting with the Laravel backend.
 * Handles Bearer token persistence, automatic retries with exponential backoff on transient errors,
 * 401 unauthenticated session revocation, and response unwrapping.
 */

const TOKEN_KEY = 'citadel_laravel_token';
const TOKEN_EXPIRES_KEY = 'citadel_laravel_token_expires_at';
const TOKEN_REMEMBER_KEY = 'citadel_laravel_token_remember';
const REMEMBERED_EMAIL_KEY = 'citadel_remembered_email';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

export interface TokenPersistenceOptions {
  remember?: boolean;
  expiresAt?: string | null;
}

function clearStoredTokenFrom(storage: Storage): void {
  try {
    storage.removeItem(TOKEN_KEY);
    storage.removeItem(TOKEN_EXPIRES_KEY);
    storage.removeItem(TOKEN_REMEMBER_KEY);
  } catch {}
}

function readValidTokenFrom(storage: Storage): { token: string; expiresAt: string | null; remember: boolean } | null {
  try {
    const rawToken = storage.getItem(TOKEN_KEY);
    if (!rawToken) return null;
    const rawExpires = storage.getItem(TOKEN_EXPIRES_KEY);
    if (rawExpires) {
      const expiresMs = Date.parse(rawExpires);
      if (Number.isFinite(expiresMs) && Date.now() >= expiresMs) {
        clearStoredTokenFrom(storage);
        return null;
      }
    }
    const remember = storage.getItem(TOKEN_REMEMBER_KEY) === 'true';
    return { token: rawToken, expiresAt: rawExpires, remember };
  } catch {
    return null;
  }
}

function readStoredToken(): { token: string; expiresAt: string | null; remember: boolean } | null {
  if (typeof window === 'undefined') return null;
  return (
    readValidTokenFrom(window.sessionStorage) ||
    readValidTokenFrom(window.localStorage)
  );
}

let accessToken: string | null = readStoredToken()?.token ?? null;
let accessTokenExpiresAt: string | null = readStoredToken()?.expiresAt ?? null;

/**
 * Standardized API error thrown on non-2xx HTTP responses from Laravel.
 */
export class LaravelApiError extends Error {
  /**
   * @param message Human-readable error description or aggregated validation messages.
   * @param status HTTP response status code (e.g. 422, 403, 404, 500).
   * @param errors Validation error dictionary keyed by field name.
   */
  constructor(
    message: string,
    readonly status: number,
    readonly errors?: Record<string, string[]>
  ) {
    super(message);
    this.name = 'LaravelApiError';
  }
}

/**
 * Normalizes a configured API base URL by stripping trailing slashes and an optional
 * trailing `/api/v1` segment so callers that append `/api/v1/...` work identically
 * whether `VITE_API_BASE_URL` is `https://api.africabroadcastingacademy.com` or
 * `https://api.africabroadcastingacademy.com/api/v1`.
 */
export const normalizeLaravelApiBaseUrl = (rawUrl: string): string =>
  (rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '');

/**
 * Checks whether the Laravel backend API base URL is configured in the environment.
 */
export const getLaravelApiBaseUrl = (): string =>
  normalizeLaravelApiBaseUrl(import.meta.env.VITE_API_BASE_URL || '');
export const isLaravelApiConfigured = (): boolean => Boolean(getLaravelApiBaseUrl());

export function inferRealtimeTablesFromPath(path: string): string[] {
  if (path.startsWith('/employees')) return ['employees'];
  if (path.startsWith('/leave-categories') || path.startsWith('/leave/categories')) {
    return ['leave_categories', 'leave_balances'];
  }
  if (path.startsWith('/leave')) return ['leave_requests', 'leave_balances'];
  if (path.startsWith('/entities')) return ['entities'];
  if (path.startsWith('/departments')) return ['departments'];
  if (path.startsWith('/notifications')) return ['notifications'];
  if (path.startsWith('/attendance')) return ['attendance_records'];
  if (path.startsWith('/shifts')) return ['shifts', 'employees'];
  if (path.startsWith('/overtimes')) return ['overtimes'];
  if (path.startsWith('/holidays')) return ['holidays'];
  if (path.startsWith('/hrm-settings')) return ['hrm_settings'];
  if (path.startsWith('/performance/kpis')) return ['kpis'];
  if (path.startsWith('/performance/reviews')) return ['performance_reviews'];
  if (path.startsWith('/onboarding-journeys')) {
    return path.includes('/reminder') ? ['onboarding_journeys', 'notifications'] : ['onboarding_journeys'];
  }
  if (path.startsWith('/checklist-templates')) return ['onboarding_checklist_templates'];
  if (path.startsWith('/offboarding')) return ['offboarding_requests', 'employees', 'notifications'];
  if (path.startsWith('/tasks') || path.startsWith('/projects')) return ['tasks'];
  if (path.startsWith('/documents')) return ['documents'];
  if (path.startsWith('/timesheets')) return ['timesheets'];
  if (path.startsWith('/claims')) return ['claim_requests'];
  if (path.startsWith('/team-notes')) return ['team_notes'];
  if (path.startsWith('/governance')) return ['profile_change_requests', 'employee_lifecycle_events', 'employees'];
  if (path.startsWith('/admin/users') || path.startsWith('/admin/invitations') || path.startsWith('/auth/registrations') || path.startsWith('/auth/invitations')) {
    return ['users', 'employees'];
  }
  return [];
}

function notifyRealtimeMutation(path: string, method?: string): void {
  const upper = (method || 'GET').toUpperCase();
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(upper)) return;
  const tables = inferRealtimeTablesFromPath(path);
  if (tables.length === 0 || typeof window === 'undefined') return;
  const eventType = upper === 'POST' ? 'INSERT' : upper === 'DELETE' ? 'DELETE' : 'UPDATE';
  for (const table of tables) {
    window.dispatchEvent(new CustomEvent('citadel:local-mutation', { detail: { table, eventType } }));
    try {
      if ('BroadcastChannel' in window) {
        const ch = new BroadcastChannel('citadel_realtime');
        ch.postMessage({ table, eventType, timestamp: Date.now() });
        ch.close();
      }
    } catch {}
  }
}

/**
 * Returns the active Sanctum bearer token from memory or valid browser storage.
 * Automatically revokes and clears any token whose 30-day or 12-hour TTL has elapsed.
 */
export const getLaravelAccessToken = (): string | null => {
  if (accessToken && accessTokenExpiresAt) {
    const expiresMs = Date.parse(accessTokenExpiresAt);
    if (Number.isFinite(expiresMs) && Date.now() >= expiresMs) {
      setLaravelAccessToken(null);
      return null;
    }
  }
  if (accessToken) {
    return accessToken;
  }
  const stored = readStoredToken();
  if (stored) {
    accessToken = stored.token;
    accessTokenExpiresAt = stored.expiresAt;
    return stored.token;
  }
  return null;
};

/**
 * Returns metadata describing the current persisted token session.
 */
export const getTokenSessionMeta = (): { remember: boolean; expiresAt: string | null } => {
  const stored = readStoredToken();
  return {
    remember: stored?.remember ?? false,
    expiresAt: stored?.expiresAt ?? accessTokenExpiresAt,
  };
};

/**
 * Reads or updates the remembered corporate email for returning sign-ins.
 */
export const getRememberedEmail = (): string => {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(REMEMBERED_EMAIL_KEY) || '';
  } catch {
    return '';
  }
};

export const setRememberedEmail = (email: string | null): void => {
  if (typeof window === 'undefined') return;
  try {
    if (email && email.trim()) {
      window.localStorage.setItem(REMEMBERED_EMAIL_KEY, email.trim().toLowerCase());
    } else {
      window.localStorage.removeItem(REMEMBERED_EMAIL_KEY);
    }
  } catch {}
};

/**
 * Sets or clears the active Sanctum bearer token.
 * - `remember: true` persists across browser restarts in localStorage for 30 days.
 * - `remember: false` persists only for the active browser tab/window in sessionStorage (12h max).
 */
export const setLaravelAccessToken = (
  token: string | null,
  options?: TokenPersistenceOptions
): void => {
  const remember = options?.remember ?? true;
  const resolvedExpiresAt = token
    ? options?.expiresAt ||
      new Date(Date.now() + (remember ? THIRTY_DAYS_MS : TWELVE_HOURS_MS)).toISOString()
    : null;

  accessToken = token;
  accessTokenExpiresAt = resolvedExpiresAt;

  if (typeof window !== 'undefined') {
    clearStoredTokenFrom(window.localStorage);
    clearStoredTokenFrom(window.sessionStorage);
    if (token) {
      const targetStorage = remember ? window.localStorage : window.sessionStorage;
      try {
        targetStorage.setItem(TOKEN_KEY, token);
        if (resolvedExpiresAt) {
          targetStorage.setItem(TOKEN_EXPIRES_KEY, resolvedExpiresAt);
        }
        targetStorage.setItem(TOKEN_REMEMBER_KEY, remember ? 'true' : 'false');
      } catch {}
    }
    window.dispatchEvent(new Event('citadel:auth-changed'));
  }
};

/**
 * Executes an HTTP request against the Laravel API with automatic retry and auth handling.
 *
 * - Automatically attaches Bearer token Authorization and JSON headers.
 * - Handles 401 responses by clearing token and firing the 'citadel:unauthorized' window event.
 * - Retries transient failures (network/5xx) with exponential backoff (300ms, 600ms...).
 * - Immediately rejects 4xx client errors (validation, permissions) without retrying.
 *
 * @template T Expected response payload type.
 * @param path Relative path under /api/v1 (e.g. '/payroll/runs').
 * @param options Standard fetch RequestInit options.
 * @param maxRetries Maximum retry attempts for transient errors (default: 2).
 * @returns Parsed JSON response body or undefined on 204 No Content.
 * @throws {LaravelApiError} On HTTP 4xx/5xx responses.
 */
export const requestLaravel = async <T>(
  path: string,
  options: RequestInit = {},
  maxRetries = 2
): Promise<T> => {
  const baseUrl = getLaravelApiBaseUrl();
  if (!baseUrl) {
    throw new Error('VITE_API_BASE_URL is not configured.');
  }

  const activeToken = getLaravelAccessToken();
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  if (activeToken) headers.set('Authorization', `Bearer ${activeToken}`);
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const method = (options.method || 'GET').toUpperCase();
  const effectiveMaxRetries = method === 'GET' || method === 'HEAD' ? maxRetries : 0;
  let attempt = 0;
  let lastError: Error | null = null;

  while (attempt <= effectiveMaxRetries) {
    try {
      const response = await fetch(`${baseUrl}/api/v1${path}`, {
        ...options,
        headers,
      });

      if (response.status === 401 && activeToken) {
        setLaravelAccessToken(null);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('citadel:unauthorized'));
        }
      }

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const validationMessage = body?.errors
          ? Object.values(body.errors).flat().join(' ')
          : body?.message;
        throw new LaravelApiError(
          validationMessage || `API request failed (${response.status}).`,
          response.status,
          body?.errors
        );
      }

      if (response.status === 204) {
        notifyRealtimeMutation(path, options.method);
        return undefined as T;
      }
      const parsed = (await response.json()) as T;
      notifyRealtimeMutation(path, options.method);
      return parsed;
    } catch (err: any) {
      lastError = err;

      // Do not retry client 4xx errors (validation, auth, not found, forbidden)
      if (err instanceof LaravelApiError && err.status >= 400 && err.status < 500) {
        throw err;
      }

      attempt++;
      if (attempt <= effectiveMaxRetries) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 300));
      }
    }
  }

  throw lastError || new Error(`Request to ${path} failed after ${effectiveMaxRetries} retries.`);
};

/**
 * Convenience helper to request and unpack Laravel's standard `{ data: T }` envelope.
 *
 * @template T Inner entity or collection type.
 * @param path Endpoint path under /api/v1.
 * @param options RequestInit options.
 * @returns The unpacked `data` property.
 */
export const requestLaravelData = async <T>(
  path: string,
  options?: RequestInit
): Promise<T> => {
  const response = await requestLaravel<{ data: T }>(path, options);
  return response.data;
};

/**
 * Request raw binary file data (blob) from an authenticated endpoint.
 *
 * @param path Endpoint path under /api/v1.
 * @returns File blob.
 */
export const requestLaravelBlob = async (path: string): Promise<Blob> => {
  const baseUrl = getLaravelApiBaseUrl();
  if (!baseUrl) {
    throw new Error('VITE_API_BASE_URL is not configured.');
  }

  const activeToken = getLaravelAccessToken();
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
  });

  if (response.status === 401 && activeToken) {
    setLaravelAccessToken(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('citadel:unauthorized'));
    }
  }

  if (!response.ok) throw new Error(`Document download failed (${response.status}).`);
  return response.blob();
};

/**
 * Download a file from the Laravel API and trigger browser file-save.
 *
 * @param path Download endpoint path.
 * @param fileName Suggested filename for the downloaded file.
 */
export const downloadLaravelFile = async (path: string, fileName: string): Promise<void> => {
  const objectUrl = URL.createObjectURL(await requestLaravelBlob(path));
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
};
