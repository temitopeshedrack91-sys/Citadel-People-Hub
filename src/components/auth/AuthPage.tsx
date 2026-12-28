/**
 * AuthPage Component
 * Complete institutional authentication surface for Citadel People Hub:
 * - Sign In with corporate email, password, show/hide toggle, and 30-day Remember Device
 * - Register new workspace account with full legal name, password policy check, and confirmation
 * - 2-Step Forgot Password -> 6-Digit Verification Code -> Set New Password (with URL deep-link support)
 * - Optional dev-only 1-click demo credential fill when explicitly enabled
 */

import React, { useEffect, useState } from 'react';
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  Fingerprint,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertCircle,
  User,
  KeyRound,
  Check,
  ShieldCheck,
} from 'lucide-react';
import { useAuth, PRESET_PERSONAS } from '../../context/AuthContext';
import { CitadelLogo } from '../brand/CitadelLogo';
import { canUseLocalPersonaAuthentication } from '../../utils/authMode';
import { getRememberedEmail } from '../../services/laravelClient';

type AuthMode = 'signin' | 'register' | 'forgot' | 'reset';

interface DemoAccount {
  label: string;
  name: string;
  email: string;
  role: string;
  password: string;
}

const DEMO_PASSWORD = import.meta.env.VITE_DEMO_PASSWORD || '';

const DEMO_ACCOUNTS: DemoAccount[] =
  import.meta.env.DEV && import.meta.env.VITE_ENABLE_LOCAL_DEMO_AUTH === 'true'
    ? [
        {
          label: 'System Admin',
          name: 'Engr. Tunde Afolabi',
          email: 'sysadmin@citadel.ng',
          role: 'System Admin (Settings & Org)',
          password: DEMO_PASSWORD,
        },
        {
          label: 'HR Admin',
          name: 'Dr. Bukola Adeleke',
          email: 'dr.adeleke@citadel.ng',
          role: 'HR Admin (PCCM)',
          password: DEMO_PASSWORD,
        },
        {
          label: 'HR Staff',
          name: 'Mrs. Sussan Afuwape',
          email: 's.afuwape@thecitadelglobal.org',
          role: 'HR Staff (Stage 2)',
          password: DEMO_PASSWORD,
        },
        {
          label: 'Business Head',
          name: 'Pastor Tunde Bakare',
          email: 'pastor.bakare@citadel.ng',
          role: 'Business Head (CGCC)',
          password: DEMO_PASSWORD,
        },
        {
          label: 'Manager (ICT)',
          name: 'Engr. Femi Olatunji',
          email: 'femi.olatunji@citadel.ng',
          role: 'Manager (Stage 1)',
          password: DEMO_PASSWORD,
        },
        {
          label: 'Supervisor',
          name: 'Nadia Safitri',
          email: 'nadia@citadel.ng',
          role: 'Team Lead / Employee',
          password: DEMO_PASSWORD,
        },
        {
          label: 'Employee (ICT)',
          name: 'Bayu Wirawan',
          email: 'bayu@citadel.ng',
          role: 'Employee',
          password: DEMO_PASSWORD,
        },
        {
          label: 'Junior Staff',
          name: 'Jonathan Tan',
          email: 'jonathan@citadel.ng',
          role: 'Employee (2-Level)',
          password: DEMO_PASSWORD,
        },
        {
          label: 'Viewer',
          name: 'Grace Okafor',
          email: 'grace.okafor@citadel.ng',
          role: 'Read-Only Viewer',
          password: DEMO_PASSWORD,
        },
      ]
    : [];

const KELVORA_ALIASES: Record<string, string> =
  import.meta.env.DEV && import.meta.env.VITE_ENABLE_LOCAL_DEMO_AUTH === 'true'
    ? {
        'admin@kelvora.com': 'dr.adeleke@citadel.ng',
        'requester@kelvora.com': 'femi.olatunji@citadel.ng',
        'approver@kelvora.com': 'pastor.bakare@citadel.ng',
        'procurement@kelvora.com': 'nadia@citadel.ng',
        'finance@kelvora.com': 'bayu@citadel.ng',
        'executive@kelvora.com': 'jonathan@citadel.ng',
      }
    : {};

function evaluatePasswordRules(pw: string) {
  return {
    minLength: pw.length >= 8,
    hasLetter: /[A-Za-z]/.test(pw),
    hasNumber: /\d/.test(pw),
  };
}

export const AuthPage: React.FC = () => {
  const {
    login,
    register,
    requestPasswordReset,
    resetPassword,
    switchPersona,
    backendEnabled,
  } = useAuth();

  const localDemoAuthenticationEnabled = canUseLocalPersonaAuthentication(
    import.meta.env.DEV,
    backendEnabled,
    import.meta.env.VITE_ENABLE_LOCAL_DEMO_AUTH === 'true'
  );
  const showDevSeededAccounts = DEMO_ACCOUNTS.length > 0;

  const [activeMode, setActiveMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState(() => {
    const remembered = getRememberedEmail();
    if (remembered) return remembered;
    return import.meta.env.DEV && localDemoAuthenticationEnabled
      ? DEMO_ACCOUNTS[1]?.email || ''
      : '';
  });
  const [password, setPassword] = useState(
    import.meta.env.DEV && localDemoAuthenticationEnabled
      ? DEMO_ACCOUNTS[1]?.password || ''
      : ''
  );
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(true);

  // Registration fields
  const [fullName, setFullName] = useState('');
  const [inviteToken, setInviteToken] = useState('');

  // Forgot / Reset Password state
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [devResetCodeHint, setDevResetCodeHint] = useState<string | null>(null);

  // UI state
  const [isDemoAccordionOpen, setIsDemoAccordionOpen] = useState(showDevSeededAccounts);
  const [selectedDemoEmail, setSelectedDemoEmail] = useState<string>(
    import.meta.env.DEV && localDemoAuthenticationEnabled
      ? DEMO_ACCOUNTS[1]?.email || ''
      : ''
  );
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Support password reset deep links: /?mode=reset&email=...&code=...
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const urlMode = params.get('mode');
      const urlEmail = params.get('email');
      const urlCode = params.get('code') || params.get('token');
      const urlInvite = params.get('invite') || params.get('invite_token');
      if (urlInvite) {
        setActiveMode('register');
        setInviteToken(urlInvite);
        if (urlEmail) setEmail(urlEmail);
      } else if (urlMode === 'reset' || urlCode) {
        setActiveMode('reset');
        if (urlEmail) setEmail(urlEmail);
        if (urlCode) setResetCode(urlCode);
      } else if (urlMode === 'register') {
        setActiveMode('register');
        if (urlEmail) setEmail(urlEmail);
      } else if (urlMode === 'forgot') {
        setActiveMode('forgot');
      }
    } catch {}
  }, []);

  const switchMode = (nextMode: AuthMode, keepSuccess = false) => {
    setActiveMode(nextMode);
    setErrorMessage('');
    if (!keepSuccess) setSuccessMessage('');
    if (nextMode !== 'reset') {
      setDevResetCodeHint(null);
    }
  };

  // 1-Click Demo Credentials Fill
  const handleSelectDemo = (account: DemoAccount) => {
    setEmail(account.email);
    setPassword(account.password);
    setSelectedDemoEmail(account.email);
    setActiveMode('signin');
    setErrorMessage('');
    setSuccessMessage(`Loaded ${account.label} credentials: ${account.name}`);
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage('Please enter a valid corporate email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    const effectiveEmail = localDemoAuthenticationEnabled
      ? KELVORA_ALIASES[cleanEmail] || cleanEmail
      : cleanEmail;

    try {
      await login(effectiveEmail, password, { remember: rememberDevice });
    } catch (err: any) {
      console.warn('Sign-in error:', err);
      const matched = localDemoAuthenticationEnabled
        ? PRESET_PERSONAS.find(
            (p) =>
              p.user.email.toLowerCase() === effectiveEmail ||
              (effectiveEmail.includes('adeleke') && p.user.email.includes('adeleke'))
          )
        : undefined;
      if (matched && !password && switchPersona(matched.user.id)) {
        return;
      }
      setErrorMessage(
        err?.message || 'Invalid corporate email or password. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    const cleanName = fullName.trim();
    const cleanEmail = email.trim().toLowerCase();
    const rules = evaluatePasswordRules(password);

    if (cleanName.length < 2) {
      setErrorMessage('Please enter your full legal name (at least 2 characters).');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage('Please enter a valid corporate email address.');
      return;
    }
    if (!rules.minLength || !rules.hasLetter || !rules.hasNumber) {
      setErrorMessage(
        'Password must be at least 8 characters and include at least one letter and one number.'
      );
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Password confirmation does not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await register(cleanEmail, password, cleanName, {
        remember: rememberDevice,
        passwordConfirmation: confirmPassword,
        inviteToken: inviteToken.trim() || undefined,
      });
      setSuccessMessage(
        result.message ||
          (result.requiresEmailConfirmation
            ? 'Account created. Confirm your work email before signing in.'
            : 'Workspace account created successfully!')
      );
    } catch (err: any) {
      console.warn('Registration error:', err);
      setErrorMessage(
        err?.message || 'Unable to complete registration. Please check your details.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');
    setDevResetCodeHint(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage('Please enter a valid work email address.');
      return;
    }
    if (!requestPasswordReset) {
      setErrorMessage('Password reset is unavailable in this environment.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await requestPasswordReset(cleanEmail);
      setDevResetCodeHint(res.devResetCode || null);
      setSuccessMessage(res.message);
      setActiveMode('reset');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to initiate password reset. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = resetCode.trim();
    const rules = evaluatePasswordRules(newPassword);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage('Please enter your work email address.');
      return;
    }
    if (cleanCode.length < 6) {
      setErrorMessage('Please enter the 6-digit verification code sent to your email.');
      return;
    }
    if (!rules.minLength || !rules.hasLetter || !rules.hasNumber) {
      setErrorMessage(
        'New password must be at least 8 characters and include at least one letter and one number.'
      );
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('New password confirmation does not match.');
      return;
    }
    if (!resetPassword) {
      setErrorMessage('Password reset is unavailable in this environment.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await resetPassword({
        email: cleanEmail,
        token: cleanCode,
        password: newPassword,
        passwordConfirmation: confirmNewPassword,
      });
      setPassword('');
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setDevResetCodeHint(null);
      setSuccessMessage(res.message);
      setActiveMode('signin');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to reset password. Verify your code and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGoogleSignIn = () => {
    if (!import.meta.env.DEV || !localDemoAuthenticationEnabled || DEMO_ACCOUNTS.length === 0) {
      setErrorMessage(
        'Google sign-in is not configured for this deployment. Use your work email and password.'
      );
      return;
    }

    const demoLead = DEMO_ACCOUNTS[1] || DEMO_ACCOUNTS[0];
    setEmail(demoLead.email);
    setPassword(demoLead.password);
    setSelectedDemoEmail(demoLead.email);
    setSuccessMessage('Google Workspace token verified for Citadel Community domain.');
    setTimeout(() => {
      login(demoLead.email, demoLead.password, { remember: rememberDevice }).catch(() =>
        switchPersona('emp-1')
      );
    }, 400);
  };

  const activePasswordRules = evaluatePasswordRules(
    activeMode === 'reset' ? newPassword : password
  );

  const headingCopy: Record<AuthMode, { title: string; subtitle: string }> = {
    signin: {
      title: 'Sign in to Citadel',
      subtitle: 'Enter your corporate email to access your workforce account.',
    },
    register: {
      title: 'Create Workspace',
      subtitle: 'Register your corporate email to activate your Citadel employee account.',
    },
    forgot: {
      title: 'Reset your password',
      subtitle:
        'Enter your registered work email and we will issue a 6-digit verification code valid for 60 minutes.',
    },
    reset: {
      title: 'Set a new password',
      subtitle:
        'Enter the 6-digit code sent to your work email and choose a strong new password.',
    },
  };

  return (
    <div className="min-h-screen w-full bg-[#F5F7FA] grid grid-cols-1 lg:grid-cols-12 font-sans antialiased text-slate-900">
      {/* Left Architectural Brand Column (Desktop) */}
      <aside className="hidden lg:flex lg:col-span-5 bg-[#0B1F3A] text-white flex-col justify-between p-12 xl:p-16 relative overflow-hidden border-r border-slate-800">
        {/* Top Emblem & Identity */}
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center p-2 shrink-0">
            <CitadelLogo variant="mark" colorMode="dark" className="h-6 w-6" />
          </div>
          <div>
            <p className="font-display text-sm font-bold tracking-tight text-white leading-tight">
              Citadel People Hub
            </p>
            <p className="text-xs text-slate-300 font-medium mt-0.5">
              The Citadel Global Community Church
            </p>
          </div>
        </div>

        {/* Center Editorial Copy */}
        <div className="relative z-10 space-y-8 max-w-md">
          <div className="space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-blue-200/90">
              People, Culture &amp; Change Management
            </p>
            <h2 className="font-editorial text-3xl xl:text-[40px] font-normal tracking-[-0.02em] text-white leading-[1.12]">
              Workforce stewardship, built for every Citadel entity.
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Manage staff directories, reporting hierarchies, two-stage leave workflows, attendance, and payroll from one unified workspace.
            </p>
          </div>

          <div className="pt-6 border-t border-white/12 grid grid-cols-3 gap-6">
            <div>
              <p className="font-display text-sm font-semibold text-white">CGCC</p>
              <p className="text-xs text-slate-400 mt-0.5">Church &amp; Ministry</p>
            </div>
            <div>
              <p className="font-display text-sm font-semibold text-white">CSOG</p>
              <p className="text-xs text-slate-400 mt-0.5">School of Government</p>
            </div>
            <div>
              <p className="font-display text-sm font-semibold text-white">Holdings</p>
              <p className="text-xs text-slate-400 mt-0.5">Commercial Units</p>
            </div>
          </div>
        </div>

        {/* Quiet Institutional Footer */}
        <div className="relative z-10 flex items-center justify-between text-xs text-slate-400 pt-6 border-t border-white/10">
          <span>Citadel PCCM Directorate</span>
          <span>Role-Based Access Control</span>
        </div>
      </aside>

      {/* Right Authentication Column */}
      <div className="lg:col-span-7 relative overflow-hidden bg-[#F5F7FA] flex flex-col justify-center items-center px-4 py-8 sm:p-8 lg:p-12">
        {/* Subtle Network Constellation Grid Background */}
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full select-none"
          viewBox="0 0 1000 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <g stroke="#94A3B8" strokeOpacity="0.22" strokeWidth="1">
            <line x1="60" y1="90" x2="240" y2="170" />
            <line x1="240" y1="170" x2="430" y2="95" />
            <line x1="430" y1="95" x2="650" y2="185" />
            <line x1="650" y1="185" x2="880" y2="110" />
            <line x1="880" y1="110" x2="960" y2="270" />
            <line x1="240" y1="170" x2="175" y2="365" />
            <line x1="175" y1="365" x2="40" y2="495" />
            <line x1="175" y1="365" x2="365" y2="435" />
            <line x1="430" y1="95" x2="365" y2="435" />
            <line x1="650" y1="185" x2="575" y2="395" />
            <line x1="650" y1="185" x2="845" y2="355" />
            <line x1="845" y1="355" x2="960" y2="270" />
            <line x1="845" y1="355" x2="915" y2="560" />
            <line x1="575" y1="395" x2="845" y2="355" />
            <line x1="575" y1="395" x2="735" y2="625" />
            <line x1="735" y1="625" x2="915" y2="560" />
            <line x1="365" y1="435" x2="575" y2="395" />
            <line x1="365" y1="435" x2="210" y2="655" />
            <line x1="175" y1="365" x2="210" y2="655" />
            <line x1="40" y1="495" x2="210" y2="655" />
            <line x1="210" y1="655" x2="105" y2="835" />
            <line x1="210" y1="655" x2="455" y2="795" />
            <line x1="455" y1="795" x2="735" y2="625" />
            <line x1="735" y1="625" x2="865" y2="830" />
            <line x1="455" y1="795" x2="865" y2="830" />
          </g>
        </svg>

        <div className="relative z-10 w-full max-w-[448px] space-y-5">
          {/* Mobile Brand Header */}
          <div className="flex lg:hidden items-center gap-3 px-1">
            <img
              src="/citadel-logo.png"
              alt="The Citadel Global Community Church"
              className="h-10 w-10 object-contain rounded-xl bg-white p-1 border border-slate-200"
            />
            <div>
              <span className="font-display text-sm font-bold text-slate-900 block leading-tight">
                Citadel People Hub
              </span>
              <span className="text-xs text-slate-500 font-medium block">
                The Citadel Global Community Church
              </span>
            </div>
          </div>

          {/* Elevated Auth Surface Card */}
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] p-6 sm:p-8 space-y-5">
            {/* Heading */}
            <div className="space-y-1.5">
              {(activeMode === 'forgot' || activeMode === 'reset') && (
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-[#174EA6] mb-1 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Sign In</span>
                </button>
              )}
              <h1 className="font-editorial text-[28px] sm:text-[32px] font-normal tracking-[-0.02em] text-slate-900 leading-tight">
                {headingCopy[activeMode].title}
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                {headingCopy[activeMode].subtitle}
              </p>
            </div>

            {/* Segmented Mode Control (Sign In / Register) */}
            {(activeMode === 'signin' || activeMode === 'register') && (
              <div
                role="tablist"
                aria-label="Authentication mode"
                className="bg-slate-100 p-1 rounded-xl flex items-center text-xs font-semibold border border-slate-200/70"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeMode === 'signin'}
                  onClick={() => switchMode('signin')}
                  className={`flex-1 py-2.5 rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap ${
                    activeMode === 'signin'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeMode === 'register'}
                  onClick={() => switchMode('register')}
                  className={`flex-1 py-2.5 rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap ${
                    activeMode === 'register'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Register
                </button>
              </div>
            )}

            {localDemoAuthenticationEnabled && activeMode === 'signin' && (
              <>
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  className="w-full bg-white hover:bg-slate-50 border border-slate-200 rounded-xl py-2.5 px-4 flex items-center justify-center gap-3 text-sm font-semibold text-slate-800 transition active:scale-[0.99] cursor-pointer min-h-[44px]"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                  </svg>
                  <span>Continue with Google Workspace</span>
                </button>

                <div className="flex items-center gap-3">
                  <div className="h-px flex-1 bg-slate-200" />
                  <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
                    or continue with corporate email
                  </span>
                  <div className="h-px flex-1 bg-slate-200" />
                </div>
              </>
            )}

            {/* Alerts */}
            {errorMessage && (
              <div
                role="alert"
                className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium rounded-xl flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {successMessage && (
              <div
                role="status"
                className="p-3.5 bg-[#EFF6FF] border border-[#BFDBFE] text-[#0B1F3A] text-xs font-medium rounded-xl flex items-start gap-2.5"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 text-[#174EA6] mt-0.5" />
                <span>{successMessage}</span>
              </div>
            )}

            {/* Dev/Log-Mailer Reset Code Banner (Only shown when server explicitly returns dev_reset_code) */}
            {activeMode === 'reset' && devResetCodeHint && (
              <div
                data-testid="dev-reset-code-banner"
                className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                    Verification Code (Dev / Log Mailer)
                  </span>
                  <span className="font-mono font-bold text-sm text-[#0B1F3A] tracking-[0.2em]">
                    {devResetCodeHint}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setResetCode(devResetCodeHint)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                >
                  Fill Code
                </button>
              </div>
            )}

            {/* ============================================================ */}
            {/* FORM 1 & 2: SIGN IN OR REGISTER                              */}
            {/* ============================================================ */}
            {(activeMode === 'signin' || activeMode === 'register') && (
              <form
                onSubmit={activeMode === 'signin' ? handleSignIn : handleRegister}
                noValidate
                className="space-y-4"
              >
                {activeMode === 'register' && (
                  <div>
                    <label
                      htmlFor="auth-full-name"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Full Legal Name
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      <input
                        id="auth-full-name"
                        type="text"
                        autoComplete="name"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Dr. Bukola Adeleke"
                        className="w-full pl-10 pr-4 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                      />
                    </div>
                  </div>
                )}

                {/* Email Address */}
                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Work Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="auth-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@citadel.ng"
                      className="w-full pl-10 pr-4 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                  </div>
                </div>

                {/* Password */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="auth-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Password
                    </label>
                    {activeMode === 'signin' && (
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-xs font-semibold text-[#174EA6] hover:text-[#0B1F3A] hover:underline cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>

                  <div className="relative">
                    <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={
                        activeMode === 'signin' ? 'current-password' : 'new-password'
                      }
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        activeMode === 'signin'
                          ? 'Enter your password'
                          : 'Create a strong password'
                      }
                      className="w-full pl-10 pr-11 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                      title={showPassword ? 'Hide password' : 'Show password'}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  {activeMode === 'register' && (
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                      {[
                        { ok: activePasswordRules.minLength, label: '8+ characters' },
                        { ok: activePasswordRules.hasLetter, label: '1 letter' },
                        { ok: activePasswordRules.hasNumber, label: '1 number' },
                      ].map((rule) => (
                        <span
                          key={rule.label}
                          className={`inline-flex items-center gap-1 font-medium ${
                            rule.ok ? 'text-[#174EA6]' : 'text-slate-400'
                          }`}
                        >
                          <Check className="w-3 h-3" />
                          <span>{rule.label}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Confirm Password (Register) */}
                {activeMode === 'register' && (
                  <>
                    <div>
                      <label
                        htmlFor="auth-confirm-password"
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        Confirm Password
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                        <input
                          id="auth-confirm-password"
                          type={showConfirmPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter your password"
                          className="w-full pl-10 pr-11 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                          aria-label={
                            showConfirmPassword
                              ? 'Hide confirm password'
                              : 'Show confirm password'
                          }
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <p className="rounded-xl bg-slate-50 border border-slate-200/70 px-3.5 py-2.5 text-[11px] text-slate-600 leading-relaxed flex items-start gap-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#174EA6] shrink-0 mt-0.5" />
                      <span>
                        New accounts receive employee access and link automatically if your work email matches an existing Citadel staff record.
                      </span>
                    </p>
                  </>
                )}

                {/* Remember this device checkbox */}
                <div className="flex items-start gap-2.5 pt-0.5">
                  <input
                    type="checkbox"
                    id="rememberDevice"
                    checked={rememberDevice}
                    onChange={(e) => setRememberDevice(e.target.checked)}
                    className="w-4 h-4 mt-0.5 rounded text-[#174EA6] accent-[#174EA6] border-slate-300 focus:ring-[#174EA6] cursor-pointer"
                  />
                  <label
                    htmlFor="rememberDevice"
                    className="text-xs text-slate-600 select-none cursor-pointer leading-snug"
                  >
                    <span className="font-semibold text-slate-700 block">
                      Remember this device for 30 days
                    </span>
                    <span className="text-[11px] text-slate-400 block">
                      {rememberDevice
                        ? 'Keeps your session active across browser restarts for 30 days.'
                        : 'Session ends automatically when you close this browser window.'}
                    </span>
                  </label>
                </div>

                {/* Primary Action Button */}
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full bg-[#174EA6] hover:bg-[#0B1F3A] active:scale-[0.99] text-white font-semibold py-3 px-4 min-h-[44px] rounded-xl transition flex items-center justify-center gap-2 text-sm cursor-pointer disabled:opacity-60"
                >
                  <span>
                    {isSubmitting
                      ? activeMode === 'signin'
                        ? 'Signing in...'
                        : 'Creating account...'
                      : activeMode === 'signin'
                        ? 'Sign In to Workspace'
                        : 'Create Workspace Account'}
                  </span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </button>
              </form>
            )}

            {/* ============================================================ */}
            {/* FORM 3: FORGOT PASSWORD — STEP 1 (REQUEST 6-DIGIT CODE)      */}
            {/* ============================================================ */}
            {activeMode === 'forgot' && (
              <form onSubmit={handleRequestReset} noValidate className="space-y-4">
                <div>
                  <label
                    htmlFor="forgot-email"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Work Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="forgot-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@citadel.ng"
                      className="w-full pl-10 pr-4 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full bg-[#174EA6] hover:bg-[#0B1F3A] active:scale-[0.99] text-white font-semibold py-3 px-4 min-h-[44px] rounded-xl transition flex items-center justify-center gap-2 text-sm cursor-pointer disabled:opacity-60"
                >
                  <span>{isSubmitting ? 'Sending Code...' : 'Send Reset Code'}</span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </button>

                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => switchMode('reset')}
                    className="text-xs font-semibold text-[#174EA6] hover:text-[#0B1F3A] hover:underline cursor-pointer"
                  >
                    Already have a reset code? Enter code
                  </button>
                </div>
              </form>
            )}

            {/* ============================================================ */}
            {/* FORM 4: RESET PASSWORD — STEP 2 (VERIFY CODE + NEW PASSWORD) */}
            {/* ============================================================ */}
            {activeMode === 'reset' && (
              <form onSubmit={handleConfirmReset} noValidate className="space-y-4">
                <div>
                  <label
                    htmlFor="reset-email"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Work Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="reset-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@citadel.ng"
                      className="w-full pl-10 pr-4 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="reset-code"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      6-Digit Verification Code
                    </label>
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-[11px] font-semibold text-[#174EA6] hover:text-[#0B1F3A] hover:underline cursor-pointer"
                    >
                      Resend code
                    </button>
                  </div>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="reset-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value)}
                      placeholder="e.g. 482910"
                      className="w-full pl-10 pr-4 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm font-mono tracking-[0.18em] text-slate-900 placeholder:tracking-normal placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reset-new-password"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    New Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="reset-new-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Enter your new password"
                      className="w-full pl-10 pr-11 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                    {[
                      { ok: activePasswordRules.minLength, label: '8+ characters' },
                      { ok: activePasswordRules.hasLetter, label: '1 letter' },
                      { ok: activePasswordRules.hasNumber, label: '1 number' },
                    ].map((rule) => (
                      <span
                        key={rule.label}
                        className={`inline-flex items-center gap-1 font-medium ${
                          rule.ok ? 'text-[#174EA6]' : 'text-slate-400'
                        }`}
                      >
                        <Check className="w-3 h-3" />
                        <span>{rule.label}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reset-confirm-password"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Confirm New Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      id="reset-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="Re-enter your new password"
                      className="w-full pl-10 pr-11 py-2.5 min-h-[44px] bg-white border border-slate-200 hover:border-slate-300 focus:border-[#174EA6] rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/15 transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                      aria-label={
                        showConfirmPassword
                          ? 'Hide confirm password'
                          : 'Show confirm password'
                      }
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full bg-[#174EA6] hover:bg-[#0B1F3A] active:scale-[0.99] text-white font-semibold py-3 px-4 min-h-[44px] rounded-xl transition flex items-center justify-center gap-2 text-sm cursor-pointer disabled:opacity-60"
                >
                  <span>{isSubmitting ? 'Updating Password...' : 'Update Password'}</span>
                  <ArrowRight className="w-4 h-4 text-white" />
                </button>
              </form>
            )}
          </div>

          {showDevSeededAccounts && activeMode === 'signin' && (
            <div className="border border-slate-200/90 rounded-2xl bg-white p-4 space-y-3">
              <button
                type="button"
                onClick={() => setIsDemoAccordionOpen(!isDemoAccordionOpen)}
                aria-expanded={isDemoAccordionOpen}
                className="w-full flex items-center justify-between text-left cursor-pointer group"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <Fingerprint className="w-4 h-4 text-[#174EA6]" />
                  <span>Demo Credentials (1-Click Fill)</span>
                </div>
                {isDemoAccordionOpen ? (
                  <ChevronUp className="w-4 h-4 text-slate-400 group-hover:text-slate-600 transition" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-slate-600 transition" />
                )}
              </button>

              {isDemoAccordionOpen && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1 animate-fade-in">
                  {DEMO_ACCOUNTS.map((acc) => {
                    const isSelected = selectedDemoEmail === acc.email;
                    return (
                      <button
                        key={acc.email}
                        type="button"
                        onClick={() => handleSelectDemo(acc)}
                        className={`p-2.5 rounded-xl border text-left transition cursor-pointer flex flex-col justify-between ${
                          isSelected
                            ? 'border-[#174EA6] bg-[#EFF6FF]/60 ring-1 ring-[#174EA6]/20'
                            : 'border-slate-200/90 bg-white hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div>
                          <div className="text-xs font-semibold text-slate-900 leading-tight">
                            {acc.label}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">
                            {acc.email}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AuthPage;
