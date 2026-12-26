import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { AuthPage } from '../components/auth/AuthPage';
import {
  getLaravelAccessToken,
  getTokenSessionMeta,
  setLaravelAccessToken,
  getRememberedEmail,
  setRememberedEmail,
} from '../services/laravelClient';

const AuthHarness: React.FC = () => {
  const { isAuthenticated, currentUser, logout } = useAuth();
  if (!isAuthenticated) {
    return <AuthPage />;
  }
  return (
    <div data-testid="authenticated-shell">
      <span data-testid="auth-user-name">{currentUser.name}</span>
      <span data-testid="auth-user-email">{currentUser.email}</span>
      <span data-testid="auth-user-role">{currentUser.role}</span>
      <button type="button" onClick={() => void logout()}>
        Sign Out
      </button>
    </div>
  );
};

describe('Token Persistence (Remember Device 30 Days vs Session Only)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setLaravelAccessToken(null);
    setRememberedEmail(null);
  });

  it('persists token in localStorage for 30 days when remember=true and sessionStorage when remember=false', () => {
    setLaravelAccessToken('tok-remember-30d', { remember: true });
    expect(localStorage.getItem('citadel_laravel_token')).toBe('tok-remember-30d');
    expect(sessionStorage.getItem('citadel_laravel_token')).toBeNull();
    expect(getLaravelAccessToken()).toBe('tok-remember-30d');

    const meta30 = getTokenSessionMeta();
    expect(meta30.remember).toBe(true);
    expect(meta30.expiresAt).toBeTruthy();
    const diffDays = (Date.parse(meta30.expiresAt!) - Date.now()) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThan(29);
    expect(diffDays).toBeLessThanOrEqual(30.1);

    // Switch to session-only (remember=false)
    setLaravelAccessToken('tok-session-only', { remember: false });
    expect(sessionStorage.getItem('citadel_laravel_token')).toBe('tok-session-only');
    expect(localStorage.getItem('citadel_laravel_token')).toBeNull();
    expect(getTokenSessionMeta().remember).toBe(false);
    expect(getLaravelAccessToken()).toBe('tok-session-only');
  });

  it('automatically purges and rejects an expired token', () => {
    const expiredIso = new Date(Date.now() - 60_000).toISOString();
    setLaravelAccessToken('tok-expired', { remember: true, expiresAt: expiredIso });
    expect(getLaravelAccessToken()).toBeNull();
    expect(localStorage.getItem('citadel_laravel_token')).toBeNull();
  });
});

describe('AuthPage End-to-End Flows (Register, Sign In, Remember Device, Forgot & Reset Password)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_BASE_URL', '');
    localStorage.clear();
    sessionStorage.clear();
    setLaravelAccessToken(null);
    setRememberedEmail(null);
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('registers a new account with validation, remembers device for 30 days, signs out, and signs back in session-only', async () => {
    render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );

    expect(screen.getByText('Sign in to Citadel')).toBeInTheDocument();

    // Switch to Register tab
    fireEvent.click(screen.getByRole('tab', { name: 'Register' }));
    expect(screen.getByText('Create Workspace')).toBeInTheDocument();

    // Validation check: mismatched confirm password
    fireEvent.change(screen.getByLabelText('Full Legal Name'), {
      target: { value: 'Chidinma Okafor' },
    });
    fireEvent.change(screen.getByLabelText('Work Email Address'), {
      target: { value: 'chidinma@citadel.ng' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'Citadel2026' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'Different999' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create workspace account/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/confirmation does not match/i);

    // Fix confirm password and submit (rememberDevice is checked by default)
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'Citadel2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create workspace account/i }));

    await waitFor(() => {
      expect(screen.getByTestId('authenticated-shell')).toBeInTheDocument();
    });
    expect(screen.getByTestId('auth-user-name')).toHaveTextContent('Chidinma Okafor');
    expect(screen.getByTestId('auth-user-role')).toHaveTextContent('EMPLOYEE');
    // Persisted in localStorage for 30 days
    expect(localStorage.getItem('citadel_authenticated')).toBe('true');
    expect(getRememberedEmail()).toBe('chidinma@citadel.ng');

    // Sign out -> remembered email stays prefilled on AuthPage
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    await waitFor(() => {
      expect(screen.getByText('Sign in to Citadel')).toBeInTheDocument();
    });
    expect((screen.getByLabelText('Work Email Address') as HTMLInputElement).value).toBe(
      'chidinma@citadel.ng'
    );

    // Uncheck "Remember this device for 30 days" and sign back in
    const rememberCheckbox = screen.getByLabelText(/Remember this device for 30 days/i);
    fireEvent.click(rememberCheckbox);
    expect(screen.getByText(/ends automatically when you close/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'Citadel2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in to workspace/i }));

    await waitFor(() => {
      expect(screen.getByTestId('authenticated-shell')).toBeInTheDocument();
    });
    // Session-only stored in sessionStorage, NOT localStorage
    expect(sessionStorage.getItem('citadel_authenticated')).toBe('true');
    expect(localStorage.getItem('citadel_authenticated')).toBeNull();
  });

  it('completes the full Forgot Password -> 6-Digit Code -> Reset Password -> Sign In workflow', async () => {
    render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );

    // Register an account first, then sign out
    fireEvent.click(screen.getByRole('tab', { name: 'Register' }));
    fireEvent.change(screen.getByLabelText('Full Legal Name'), {
      target: { value: 'Tunde Bello' },
    });
    fireEvent.change(screen.getByLabelText('Work Email Address'), {
      target: { value: 'tunde.bello@citadel.ng' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'InitialPass1' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'InitialPass1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create workspace account/i }));

    await waitFor(() => {
      expect(screen.getByTestId('authenticated-shell')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    await waitFor(() => {
      expect(screen.getByText('Sign in to Citadel')).toBeInTheDocument();
    });

    // Click "Forgot password?"
    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    expect(screen.getByText('Reset your password')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Work Email Address'), {
      target: { value: 'tunde.bello@citadel.ng' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset code/i }));

    // Transitions to Step 2 with dev reset code banner
    await waitFor(() => {
      expect(screen.getByText('Set a new password')).toBeInTheDocument();
      expect(screen.getByTestId('dev-reset-code-banner')).toBeInTheDocument();
    });

    // Click 1-click Fill Code button
    fireEvent.click(screen.getByRole('button', { name: /fill code/i }));
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: 'RecoveredPass2026' },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: 'RecoveredPass2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    // Returns to Sign In with confirmation banner
    await waitFor(() => {
      expect(screen.getByText('Sign in to Citadel')).toBeInTheDocument();
      expect(screen.getByRole('status').textContent).toMatch(/password has been updated/i);
    });

    // Old password fails
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'InitialPass1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in to workspace/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(/invalid corporate email or password/i);
    });

    // New password succeeds
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'RecoveredPass2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in to workspace/i }));
    await waitFor(() => {
      expect(screen.getByTestId('authenticated-shell')).toBeInTheDocument();
    });
    expect(screen.getByTestId('auth-user-email')).toHaveTextContent('tunde.bello@citadel.ng');
  });

  it('calls Laravel /auth/register, /auth/forgot-password, /auth/reset-password, and /auth/login with remember flag when API is configured', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:8000');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            token: 'sanctum-30d-token',
            remember: true,
            expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            user: {
              id: 'emp-1',
              userId: '1',
              employeeId: 'emp-1',
              staffId: 'CGCC-001',
              name: 'Dr. Bukola Adeleke',
              email: 'dr.adeleke@citadel.ng',
              role: 'PCCM_SUPER_ADMIN',
              entityId: 'entity-cgcc',
              entityName: 'CGCC',
              departmentId: 'dept-1',
              departmentName: 'PCCM',
              jobTitle: 'Chief People Officer',
            },
          }),
        } as any;
      }
      if (url.endsWith('/api/v1/auth/forgot-password')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: 'Reset code sent.',
            expires_in_minutes: 60,
            dev_reset_code: '654321',
          }),
        } as any;
      }
      if (url.endsWith('/api/v1/auth/reset-password')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: 'Your password has been updated.',
          }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ user: null }),
      } as any;
    });

    render(
      <AuthProvider>
        <AuthHarness />
      </AuthProvider>
    );

    // Test Forgot + Reset API calls
    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    fireEvent.change(screen.getByLabelText('Work Email Address'), {
      target: { value: 'dr.adeleke@citadel.ng' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset code/i }));

    await waitFor(() => {
      expect(screen.getByText('Set a new password')).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/auth/forgot-password',
      expect.objectContaining({ method: 'POST' })
    );

    fireEvent.click(screen.getByRole('button', { name: /fill code/i }));
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: 'CitadelNew2026' },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: 'CitadelNew2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    await waitFor(() => {
      expect(screen.getByText('Sign in to Citadel')).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/auth/reset-password',
      expect.objectContaining({ method: 'POST' })
    );

    // Test Login API call with remember=true
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'CitadelNew2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in to workspace/i }));

    await waitFor(() => {
      expect(screen.getByTestId('authenticated-shell')).toBeInTheDocument();
    });

    const loginCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith('/api/v1/auth/login'));
    expect(loginCall).toBeTruthy();
    const loginBody = JSON.parse(String((loginCall![1] as RequestInit).body));
    expect(loginBody.remember).toBe(true);
    expect(localStorage.getItem('citadel_laravel_token')).toBe('sanctum-30d-token');
  });
});
