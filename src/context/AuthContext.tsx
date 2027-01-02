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
 * Authentication Context & Session State Manager
 *
 * Coordinates user session state, Laravel Sanctum Bearer token synchronization,
 * persona switching in local development, and real-time permission derivation
 * across all Citadel entities and departments.
 */

import React, { createContext, useContext, useState, useMemo, useEffect } from 'react';
import { User, UserRole, RolePermissions } from '../types';
import {
  getLaravelAccessToken,
  isLaravelApiConfigured,
  requestLaravel,
  requestLaravelData,
  setLaravelAccessToken,
  setRememberedEmail,
} from '../services/laravelClient';
import { realtimeSync } from '../services/realtimeSync';
import { getRolePermissions, getRolePermissionsForUser, isManagerUser } from '../utils/rbac';
import { canUseLocalPersonaAuthentication, shouldUseLaravelBackend } from '../utils/authMode';

const LOCAL_ACCOUNTS_KEY = 'citadel_local_accounts_v1';
const LOCAL_RESET_CODES_KEY = 'citadel_local_reset_codes_v1';
const LOCAL_SESSION_EXPIRES_KEY = 'citadel_local_session_expires_at';
const LOCAL_ACTIVE_ACCOUNT_KEY = 'citadel_local_active_account';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

interface LocalRegisteredAccount {
  id: string;
  staffId: string;
  name: string;
  email: string;
  password: string;
  role: UserRole;
  createdAt: string;
}

interface LocalResetRecord {
  email: string;
  code: string;
  expiresAt: number;
}

function readLocalAccounts(): LocalRegisteredAccount[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_ACCOUNTS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalAccounts(accounts: LocalRegisteredAccount[]): void {
  try {
    localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {}
}

function readLocalResetCodes(): Record<string, LocalResetRecord> {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_RESET_CODES_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalResetCodes(codes: Record<string, LocalResetRecord>): void {
  try {
    localStorage.setItem(LOCAL_RESET_CODES_KEY, JSON.stringify(codes));
  } catch {}
}

function validatePasswordPolicy(password: string, confirmation?: string): void {
  if (password.length < 8) {
    throw new Error('Password must be at least 8 characters long.');
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new Error('Password must include at least one letter and one number.');
  }
  if (confirmation !== undefined && password !== confirmation) {
    throw new Error('Password confirmation does not match.');
  }
}

function persistLocalSessionFlag(remember: boolean, email?: string): void {
  const expiresAt = new Date(
    Date.now() + (remember ? THIRTY_DAYS_MS : TWELVE_HOURS_MS)
  ).toISOString();
  try {
    localStorage.removeItem('citadel_logged_out');
    localStorage.removeItem('citadel_authenticated');
    localStorage.removeItem(LOCAL_SESSION_EXPIRES_KEY);
    localStorage.removeItem(LOCAL_ACTIVE_ACCOUNT_KEY);
    sessionStorage.removeItem('citadel_authenticated');
    sessionStorage.removeItem(LOCAL_SESSION_EXPIRES_KEY);
    sessionStorage.removeItem(LOCAL_ACTIVE_ACCOUNT_KEY);

    const target = remember ? localStorage : sessionStorage;
    target.setItem('citadel_authenticated', 'true');
    target.setItem(LOCAL_SESSION_EXPIRES_KEY, expiresAt);
    if (email) {
      target.setItem(LOCAL_ACTIVE_ACCOUNT_KEY, email.toLowerCase());
    }
    setRememberedEmail(remember && email ? email : null);
  } catch {}
}

function readActiveLocalSession(): { authenticated: boolean; activeEmail: string | null } {
  try {
    if (localStorage.getItem('citadel_logged_out') === 'true') {
      return { authenticated: false, activeEmail: null };
    }
    for (const storage of [sessionStorage, localStorage]) {
      if (storage.getItem('citadel_authenticated') === 'true') {
        const expRaw = storage.getItem(LOCAL_SESSION_EXPIRES_KEY);
        if (expRaw) {
          const expMs = Date.parse(expRaw);
          if (Number.isFinite(expMs) && Date.now() >= expMs) {
            storage.removeItem('citadel_authenticated');
            storage.removeItem(LOCAL_SESSION_EXPIRES_KEY);
            storage.removeItem(LOCAL_ACTIVE_ACCOUNT_KEY);
            continue;
          }
        }
        return {
          authenticated: true,
          activeEmail: storage.getItem(LOCAL_ACTIVE_ACCOUNT_KEY),
        };
      }
    }
  } catch {}
  return { authenticated: false, activeEmail: null };
}

export interface PersonaOption {
  user: User;
  badgeLabel: string;
  description: string;
}

export const PRESET_PERSONAS: PersonaOption[] = import.meta.env.DEV ? [
  // 0. System Admin (Full Platform & Organization Architecture Access)
  {
    user: {
      id: 'emp-admin',
      staffId: 'CGCC-000A',
      name: 'Engr. Tunde Afolabi',
      email: 'sysadmin@citadel.ng',
      role: 'ADMIN',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Enterprise Systems Administrator',
      avatarUrl: '',
      permissions: ['*'],
    },
    badgeLabel: 'System Admin',
    description: 'Full platform administrator with Organization Settings (Entities & Departments), Integrations, and Audit Log governance.',
  },

  // 1. PCCM Super Admin (GEC Member / Primary HR Admin)
  {
    user: {
      id: 'emp-1',
      staffId: 'CGCC-001',
      name: 'Dr. Bukola Adeleke',
      email: 'dr.adeleke@citadel.ng',
      role: 'PCCM_SUPER_ADMIN',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-pccm',
      departmentName: 'People, Culture & Change',
      jobTitle: 'Chief People Officer',
      avatarUrl: '',
      permissions: ['*'],
    },
    badgeLabel: 'PCCM Super Admin',
    description: 'Primary HR Admin & GEC custodian with cross-entity governance across CGCC, CSOG, and Holdings.',
  },

  // 1b. HR Staff / People, Culture & Change Manager (Stage 2 HR Reviewer)
  {
    user: {
      id: 'emp-hr-2',
      staffId: 'CGCC-012',
      name: 'Mrs. Sussan Afuwape',
      email: 's.afuwape@thecitadelglobal.org',
      role: 'HR_STAFF',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-pccm',
      departmentName: 'People, Culture & Change',
      jobTitle: 'People, Culture & Change Manager',
      avatarUrl: '',
      permissions: ['manage_hr', 'approve_leave', 'manage_performance', 'manage_offboarding'],
    },
    badgeLabel: 'HR Staff',
    description: 'People, Culture & Change Manager handling Stage 2 HR leave approvals, KPI setup, onboarding, and bio-data governance.',
  },

  // 2. Head of Technology & Systems (Line Manager / System Admin)
  {
    user: {
      id: 'emp-2',
      staffId: 'CGCC-002',
      name: 'Engr. Femi Olatunji',
      email: 'femi.olatunji@citadel.ng',
      role: 'MANAGER',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Head of Technology',
      avatarUrl: '',
      isSupervisor: true,
      directReportsCount: 3,
      permissions: ['manage_team', 'approve_leave', 'manage_performance', 'manage_offboarding'],
    },
    badgeLabel: 'Manager (ICT)',
    description: 'Head of ICT & Line Manager. Direct report directory, Stage 1 leave approvals, KPI goal-setting & appraisals, and exit endorsement.',
  },

  // 3. Business Head / Department Manager (Group Executive Council / Line Manager)
  {
    user: {
      id: 'emp-0',
      staffId: 'CGCC-000',
      name: 'Pastor Tunde Bakare',
      email: 'pastor.bakare@citadel.ng',
      role: 'BUSINESS_HEAD',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-so',
      departmentName: "S.O.'s Office / Admin",
      jobTitle: 'President & General Overseer',
      avatarUrl: '',
      isSupervisor: true,
      directReportsCount: 2,
      permissions: ['*'],
    },
    badgeLabel: 'Business Head (Manager)',
    description: 'Department & executive manager. Direct report approvals, KPI goal-setting & appraisals, and resignation endorsement.',
  },

  // 4. Lead Product Designer (Kanban Team Lead)
  {
    user: {
      id: 'emp-3',
      staffId: 'CGCC-003',
      name: 'Nadia Safitri',
      email: 'nadia@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Lead Product Designer',
      avatarUrl: '',
      isSupervisor: true,
      directReportsCount: 1,
      permissions: ['self_service', 'approve_leave', 'manage_performance'],
    },
    badgeLabel: 'Supervisor (Design)',
    description: 'UI/UX design lead for Citadel People Hub. Project board collaborator, tasks management, and employee self-service.',
  },

  // 5. Senior Android Engineer (Sprint Engineer)
  {
    user: {
      id: 'emp-4',
      staffId: 'CGCC-004',
      name: 'Bayu Wirawan',
      email: 'bayu@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Senior Android Engineer',
      avatarUrl: '',
      permissions: ['self_service'],
    },
    badgeLabel: 'Senior Android Engineer',
    description: 'Mobile platform engineer. Sprint task tracking, shift check-ins, and leave requests.',
  },

  // 6. QA & Review Lead (Quality Assurance)
  {
    user: {
      id: 'emp-5',
      staffId: 'CGCC-005',
      name: 'Sinta Lubis',
      email: 'sinta@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'QA & Review Lead',
      avatarUrl: '',
      permissions: ['self_service'],
    },
    badgeLabel: 'QA & Review Lead',
    description: 'Quality assurance and review lead. Sprint task verification, bug reporting, and leave management.',
  },

  // 7. Backend & Offline Systems Lead (Architecture)
  {
    user: {
      id: 'emp-6',
      staffId: 'CGCC-006',
      name: 'Jonathan Tan',
      email: 'jonathan@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-ict',
      departmentName: 'ICT',
      jobTitle: 'Backend & Offline Systems Lead',
      avatarUrl: '',
      permissions: ['self_service'],
    },
    badgeLabel: 'Backend Lead',
      description: 'Core platform architect for Laravel API syncing, offline cache, and API resilience.',
  },

  // 8. Data & Growth Analyst (People & Culture Intelligence)
  {
    user: {
      id: 'emp-7',
      staffId: 'CGCC-007',
      name: 'Raka Aditya',
      email: 'raka@citadel.ng',
      role: 'EMPLOYEE',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-pccm',
      departmentName: 'People, Culture & Change',
      jobTitle: 'Data & Growth Analyst',
      avatarUrl: '',
      permissions: ['self_service'],
    },
    badgeLabel: 'Data Analyst',
    description: 'Workforce analytics, headcount telemetry, and employee self-service.',
  },

  // 9. Read-Only Viewer / External Auditor
  {
    user: {
      id: 'emp-8',
      staffId: 'CGCC-008',
      name: 'Grace Okafor',
      email: 'grace.okafor@citadel.ng',
      role: 'VIEWER',
      entityId: 'entity-cgcc',
      entityName: 'Citadel Global Community Church (CGCC)',
      departmentId: 'dept-cgcc-fin',
      departmentName: 'Finance',
      jobTitle: 'Compliance Auditor (Viewer)',
      avatarUrl: '',
      permissions: ['read_only'],
    },
    badgeLabel: 'Read-Only Viewer',
    description: 'Read-only compliance auditor. Public directory, documents, reports, and calendar with zero mutation privileges.',
  },
] : [];

const DEFAULT_PERSONA: PersonaOption = {
  user: {
    id: '',
    staffId: '',
    name: 'Staff Member',
    email: '',
    role: 'EMPLOYEE',
    entityId: '',
    entityName: '',
    departmentId: '',
    departmentName: '',
    jobTitle: 'Employee',
    avatarUrl: '',
    permissions: ['self_service'],
  },
  badgeLabel: 'Employee',
  description: 'Employee self-service account.',
};

const SUPPORTED_ROLES: string[] = [
  'ADMIN',
  'HR_STAFF',
  'MANAGER',
  'EMPLOYEE',
  'VIEWER',
  'PCCM_SUPER_ADMIN',
  'BUSINESS_HEAD',
  'DEPARTMENT_HEAD',
  'SYSTEM_ADMIN',
  'SYSADMIN',
  'SUPER_ADMIN',
  'HR',
  'HR_MANAGER',
  'STAFF',
  'USER',
  'AUDITOR',
  'READONLY',
  'GUEST',
];

function createLaravelPersona(user: {
  id: string;
  userId?: string;
  employeeId?: string | null;
  staffId: string | null;
  name: string;
  email: string;
  phone?: string | null;
  location?: string | null;
  role: UserRole;
  effectiveRole?: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'VIEWER';
  isSupervisor?: boolean;
  directReportsCount?: number;
  managerId?: string | null;
  managerName?: string | null;
  entityId: string | null;
  entityName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  jobTitle: string | null;
  avatarUrl?: string | null;
  isActive?: boolean;
  registrationStatus?: 'active' | 'pending_approval' | 'rejected';
  permissions?: string[];
  customPermissions?: { grant: string[]; revoke: string[] };
}): PersonaOption {
  return {
    user: {
      id: user.id,
      userId: user.userId,
      employeeId: user.employeeId || undefined,
      staffId: user.staffId || '',
      name: user.name,
      email: user.email,
      phone: user.phone || undefined,
      location: user.location || undefined,
      role: user.role,
      effectiveRole: user.effectiveRole,
      isSupervisor: user.isSupervisor,
      directReportsCount: user.directReportsCount,
      managerId: user.managerId || undefined,
      managerName: user.managerName || undefined,
      entityId: user.entityId || '',
      entityName: user.entityName || '',
      departmentId: user.departmentId || '',
      departmentName: user.departmentName || '',
      jobTitle: user.jobTitle || '',
      avatarUrl: user.avatarUrl || '',
      isActive: user.isActive ?? true,
      registrationStatus: user.registrationStatus ?? 'active',
      permissions: Array.isArray(user.permissions) ? user.permissions : [],
      customPermissions: user.customPermissions,
    },
    badgeLabel: user.role.replaceAll('_', ' '),
    description: `Authenticated account: ${user.email}`,
  };
}

function sanitizeProfileUpdates(value: unknown): Partial<Pick<User, 'name' | 'email' | 'phone' | 'location' | 'bio' | 'avatarUrl'>> {
  if (!value || typeof value !== 'object') {
    return {};
  }

  const stored = value as Record<string, unknown>;
  const allowedFields = ['name', 'email', 'phone', 'location', 'bio', 'avatarUrl'] as const;
  return Object.fromEntries(
    allowedFields.flatMap((field) => typeof stored[field] === 'string' ? [[field, stored[field]]] : [])
  ) as Partial<Pick<User, 'name' | 'email' | 'phone' | 'location' | 'bio' | 'avatarUrl'>>;
}

export interface AuthSessionOptions {
  remember?: boolean;
}

export interface RegisterOptions extends AuthSessionOptions {
  passwordConfirmation?: string;
  inviteToken?: string;
}

export interface PasswordResetRequestResult {
  message: string;
  expiresInMinutes: number;
  devResetCode?: string;
}

export interface PasswordResetConfirmPayload {
  email: string;
  token: string;
  password: string;
  passwordConfirmation: string;
}

/**
 * Contract exposing current session identity, permissions, and authentication operations.
 */
interface AuthContextType {
  currentUser: User;
  currentRole: UserRole;
  currentPersona: PersonaOption;
  selectedEntityFilter: string; // 'all' or entityId
  setSelectedEntityFilter: (entityId: string) => void;
  switchPersona: (roleOrId: UserRole | string) => boolean;
  backendEnabled: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string, options?: AuthSessionOptions) => Promise<void>;
  register: (
    email: string,
    password: string,
    name?: string,
    options?: RegisterOptions
  ) => Promise<{ requiresEmailConfirmation: boolean; message?: string }>;
  requestPasswordReset?: (email: string) => Promise<PasswordResetRequestResult>;
  resetPassword?: (payload: PasswordResetConfirmPayload) => Promise<{ message: string }>;
  logout: () => Promise<void>;
  permissions: RolePermissions;
  canViewSensitiveData: boolean;
  canAccessAuditLogs: boolean;
  canManageEntities: boolean;
  canApproveLeave: boolean;
  canManageSettings: boolean;
  isReadOnly: boolean;
  isManager: boolean;
  refreshUser: () => Promise<void>;
  updateProfile: (updates: Partial<Pick<User, 'name' | 'email' | 'phone' | 'location' | 'bio' | 'avatarUrl'>>) => Promise<void>;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * React Provider wrapping the application to manage session tokens,
 * user persona hydration from the Laravel API, and dynamic RBAC evaluation.
 */
export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const backendEnabled = shouldUseLaravelBackend(import.meta.env.PROD, isLaravelApiConfigured());
  const localPersonaAuthenticationEnabled = canUseLocalPersonaAuthentication(
    import.meta.env.DEV,
    backendEnabled,
    import.meta.env.VITE_ENABLE_LOCAL_DEMO_AUTH === 'true'
  );
  const defaultPersona = localPersonaAuthenticationEnabled ? PRESET_PERSONAS[0] || DEFAULT_PERSONA : DEFAULT_PERSONA;
  const [currentPersona, setCurrentPersona] = useState<PersonaOption>(() => {
    const session = readActiveLocalSession();
    if (!backendEnabled && session.authenticated && session.activeEmail) {
      const localMatch = readLocalAccounts().find(
        (acc) => acc.email.toLowerCase() === session.activeEmail?.toLowerCase()
      );
      if (localMatch) {
        return createLaravelPersona({
          id: localMatch.id,
          userId: localMatch.id,
          employeeId: null,
          staffId: localMatch.staffId,
          name: localMatch.name,
          email: localMatch.email,
          role: localMatch.role,
          entityId: 'entity-cgcc',
          entityName: 'Citadel Global Community Church (CGCC)',
          departmentId: null,
          departmentName: 'General Staff',
          jobTitle: 'Staff Member',
        });
      }
      const presetMatch = PRESET_PERSONAS.find(
        (p) => p.user.email.toLowerCase() === session.activeEmail?.toLowerCase()
      );
      if (presetMatch) return presetMatch;
    }

    const basePersona = localPersonaAuthenticationEnabled ? PRESET_PERSONAS[0] || DEFAULT_PERSONA : DEFAULT_PERSONA;
    try {
      const stored = sanitizeProfileUpdates(JSON.parse(localStorage.getItem('citadel_profile_updates') || '{}'));
      if (Object.keys(stored).length > 0) {
        return {
          ...basePersona,
          user: { ...basePersona.user, ...stored },
        };
      }
    } catch {}
    return basePersona;
  });
  const [selectedEntityFilter, setSelectedEntityFilter] = useState<string>('all');
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (backendEnabled) {
      return false;
    }
    const session = readActiveLocalSession();
    if (session.authenticated) {
      return true;
    }
    return false;
  });

  // Laravel is the canonical auth provider when configured. Check Laravel first so
  // page reloads with an active Bearer token rehydrate cleanly from /api/v1/auth/user.
  useEffect(() => {
    let isMounted = true;

    if (backendEnabled) {
      const token = getLaravelAccessToken();
      if (!token) {
        setIsAuthenticated(false);
        return () => { isMounted = false; };
      }

      requestLaravel<{ user: Parameters<typeof createLaravelPersona>[0] }>('/auth/user')
        .then(({ user }) => {
          if (!isMounted) return;
          setCurrentPersona(createLaravelPersona(user));
          setSelectedEntityFilter(user.entityId || 'all');
          setIsAuthenticated(true);
          try {
            localStorage.removeItem('citadel_logged_out');
          } catch {}
        })
        .catch(() => {
          if (!isMounted) return;
          setLaravelAccessToken(null);
          setCurrentPersona(defaultPersona);
          setIsAuthenticated(false);
          try {
            localStorage.removeItem('citadel_authenticated');
            sessionStorage.removeItem('citadel_authenticated');
          } catch {}
        });

      return () => { isMounted = false; };
    }

    const localSession = readActiveLocalSession();
    if (localSession.authenticated) {
      setIsAuthenticated(true);
    }

    return () => { isMounted = false; };
  }, [backendEnabled, defaultPersona, localPersonaAuthenticationEnabled]);

  useEffect(() => {
    if (!backendEnabled) return;
    const handleUnauthorized = () => {
      setIsAuthenticated(false);
      setCurrentPersona(defaultPersona);
    };
    window.addEventListener('citadel:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('citadel:unauthorized', handleUnauthorized);
  }, [backendEnabled, defaultPersona]);

  const switchPersona = (roleOrId: UserRole | string): boolean => {
    if (!localPersonaAuthenticationEnabled) {
      return false;
    }

    // Search first by user ID, then by role
    const found =
      PRESET_PERSONAS.find((p) => p.user.id === roleOrId) ||
      PRESET_PERSONAS.find((p) => p.user.role === roleOrId);
    if (!found) {
      return false;
    }

    setCurrentPersona(found);
    if (found.user.role === 'PCCM_SUPER_ADMIN') {
      setSelectedEntityFilter('all');
    } else if (found.user.entityId) {
      setSelectedEntityFilter(found.user.entityId);
    }
    try {
      localStorage.removeItem('citadel_logged_out');
      localStorage.setItem('citadel_authenticated', 'true');
    } catch {}
    setIsAuthenticated(true);
    return true;
  };

  const register = async (
    email: string,
    password: string,
    name?: string,
    options?: RegisterOptions
  ): Promise<{ requiresEmailConfirmation: boolean; message?: string }> => {
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = (name || '').trim();
    const remember = options?.remember ?? true;
    const passwordConfirmation = options?.passwordConfirmation ?? password;

    if (cleanName.length < 2) {
      throw new Error('Please enter your full legal name (at least 2 characters).');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid corporate email address.');
    }
    validatePasswordPolicy(password, passwordConfirmation);

    if (backendEnabled) {
      const response = await requestLaravel<{
        message?: string;
        pending_approval?: boolean;
        registration_status?: string;
        token?: string;
        expires_at?: string;
        remember?: boolean;
        user?: Parameters<typeof createLaravelPersona>[0];
      }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          email: cleanEmail,
          password,
          password_confirmation: passwordConfirmation,
          invite_token: options?.inviteToken || undefined,
          remember,
          device_name: 'Citadel People Hub Web',
        }),
      });

      if (response.pending_approval || !response.token || !response.user) {
        setLaravelAccessToken(null);
        setIsAuthenticated(false);
        return {
          requiresEmailConfirmation: true,
          message:
            response.message ||
            'Your registration request has been received and is pending HR verification and approval.',
        };
      }

      setLaravelAccessToken(response.token, {
        remember,
        expiresAt: response.expires_at ?? null,
      });
      setRememberedEmail(remember ? cleanEmail : null);
      setCurrentPersona(createLaravelPersona(response.user));
      setSelectedEntityFilter(response.user.entityId || 'all');
      try {
        localStorage.removeItem('citadel_logged_out');
      } catch {}
      setIsAuthenticated(true);
      return {
        requiresEmailConfirmation: false,
        message: response.message || 'Workspace account created successfully.',
      };
    }

    // Offline / local workspace registration fallback
    const existingAccounts = readLocalAccounts();
    const existsInLocal = existingAccounts.some((acc) => acc.email.toLowerCase() === cleanEmail);
    const existsInPresets = PRESET_PERSONAS.some((p) => p.user.email.toLowerCase() === cleanEmail);
    if (existsInLocal || existsInPresets) {
      throw new Error('An account with this work email already exists. Please sign in or reset your password.');
    }

    const newAccount: LocalRegisteredAccount = {
      id: `emp-local-${Date.now()}`,
      staffId: `CGCC-${String(100 + existingAccounts.length + 1).padStart(3, '0')}`,
      name: cleanName,
      email: cleanEmail,
      password,
      role: 'EMPLOYEE',
      createdAt: new Date().toISOString(),
    };
    writeLocalAccounts([newAccount, ...existingAccounts]);

    setCurrentPersona(
      createLaravelPersona({
        id: newAccount.id,
        userId: newAccount.id,
        employeeId: null,
        staffId: newAccount.staffId,
        name: newAccount.name,
        email: newAccount.email,
        role: 'EMPLOYEE',
        entityId: 'entity-cgcc',
        entityName: 'Citadel Global Community Church (CGCC)',
        departmentId: null,
        departmentName: 'General Staff',
        jobTitle: 'Staff Member',
      })
    );
    setSelectedEntityFilter('entity-cgcc');
    persistLocalSessionFlag(remember, cleanEmail);
    setIsAuthenticated(true);
    return {
      requiresEmailConfirmation: false,
      message: 'Workspace account created successfully.',
    };
  };

  const login = async (
    email: string,
    password: string,
    options?: AuthSessionOptions
  ) => {
    const cleanEmail = email.trim().toLowerCase();
    const remember = options?.remember ?? true;

    if (!cleanEmail || !password) {
      throw new Error('Please enter both your work email address and password.');
    }

    if (backendEnabled) {
      const response = await requestLaravel<{
        token: string;
        expires_at?: string;
        remember?: boolean;
        user: Parameters<typeof createLaravelPersona>[0];
      }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: cleanEmail,
          password,
          remember,
          device_name: 'Citadel People Hub Web',
        }),
      });

      const normalizedLoginRole = String(response.user.role || '').trim().toUpperCase();
      if (!SUPPORTED_ROLES.includes(normalizedLoginRole)) {
        throw new Error('Your account has an unsupported role. Contact the system administrator.');
      }

      setLaravelAccessToken(response.token, {
        remember,
        expiresAt: response.expires_at ?? null,
      });
      setRememberedEmail(remember ? cleanEmail : null);
      const persona = createLaravelPersona(response.user);
      setCurrentPersona(persona);
      const isGlobalHrAdmin = ['ADMIN', 'SYSTEM_ADMIN', 'SYSADMIN', 'SUPER_ADMIN', 'HR_STAFF', 'HR', 'HR_MANAGER', 'PCCM_SUPER_ADMIN'].includes(normalizedLoginRole);
      setSelectedEntityFilter(isGlobalHrAdmin ? 'all' : (response.user.entityId || 'all'));
      try {
        localStorage.removeItem('citadel_logged_out');
      } catch {}
      setIsAuthenticated(true);
      return;
    }

    // Check Admin Access Control locally managed users first in demo/offline mode
    try {
      const managedRaw = localStorage.getItem('citadel_access_control_users_v1');
      if (managedRaw) {
        const managedList = JSON.parse(managedRaw) as Array<any>;
        const managedMatch = Array.isArray(managedList)
          ? managedList.find((u) => String(u.email || '').toLowerCase() === cleanEmail)
          : null;
        if (managedMatch) {
          if (managedMatch.isActive === false) {
            throw new Error('Your workspace account is inactive or suspended. Please contact your Administrator.');
          }
          if (managedMatch.password && managedMatch.password !== password) {
            throw new Error('Invalid corporate email or password. Please try again.');
          }
          setCurrentPersona(
            createLaravelPersona({
              id: managedMatch.id,
              userId: managedMatch.userId || managedMatch.id,
              employeeId: managedMatch.employeeId || managedMatch.id,
              staffId: managedMatch.staffId || '',
              name: managedMatch.name,
              email: managedMatch.email,
              role: managedMatch.role,
              entityId: managedMatch.entityId || 'entity-cgcc',
              entityName: managedMatch.entityName || 'Citadel Global Community Church (CGCC)',
              departmentId: managedMatch.departmentId || null,
              departmentName: managedMatch.departmentName || 'General Operations',
              jobTitle: managedMatch.jobTitle || 'Staff Member',
              isActive: managedMatch.isActive ?? true,
              permissions: managedMatch.permissions || [],
              customPermissions: managedMatch.customPermissions,
            })
          );
          setSelectedEntityFilter(managedMatch.entityId || 'all');
          persistLocalSessionFlag(remember, cleanEmail);
          setIsAuthenticated(true);
          return;
        }
      }
    } catch (err) {
      if (err instanceof Error && (err.message.includes('suspended') || err.message.includes('Invalid corporate email'))) {
        throw err;
      }
    }

    // Check locally registered accounts first (works even after password reset)
    const localAccount = readLocalAccounts().find(
      (acc) => acc.email.toLowerCase() === cleanEmail
    );
    if (localAccount) {
      if (localAccount.password !== password) {
        throw new Error('Invalid corporate email or password. Please try again.');
      }
      setCurrentPersona(
        createLaravelPersona({
          id: localAccount.id,
          userId: localAccount.id,
          employeeId: null,
          staffId: localAccount.staffId,
          name: localAccount.name,
          email: localAccount.email,
          role: localAccount.role,
          entityId: 'entity-cgcc',
          entityName: 'Citadel Global Community Church (CGCC)',
          departmentId: null,
          departmentName: 'General Staff',
          jobTitle: 'Staff Member',
        })
      );
      setSelectedEntityFilter('entity-cgcc');
      persistLocalSessionFlag(remember, cleanEmail);
      setIsAuthenticated(true);
      return;
    }

    // Local dev persona sign-in when explicitly enabled
    if (localPersonaAuthenticationEnabled) {
      const preset = PRESET_PERSONAS.find(
        (p) => p.user.email.toLowerCase() === cleanEmail
      );
      if (preset) {
        setCurrentPersona(preset);
        setSelectedEntityFilter(preset.user.role === 'PCCM_SUPER_ADMIN' ? 'all' : preset.user.entityId || 'all');
        persistLocalSessionFlag(remember, cleanEmail);
        setIsAuthenticated(true);
        return;
      }
    }

    throw new Error('Invalid corporate email or password. Please try again.');
  };

  const requestPasswordReset = async (email: string): Promise<PasswordResetRequestResult> => {
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid work email address.');
    }

    if (backendEnabled) {
      const response = await requestLaravel<{
        message: string;
        expires_in_minutes?: number;
        dev_reset_code?: string;
      }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: cleanEmail }),
      });
      return {
        message: response.message,
        expiresInMinutes: response.expires_in_minutes ?? 60,
        devResetCode: response.dev_reset_code,
      };
    }

    // Local / offline password reset code generation
    const localMatch = readLocalAccounts().find((acc) => acc.email.toLowerCase() === cleanEmail);
    const presetMatch = localPersonaAuthenticationEnabled
      ? PRESET_PERSONAS.find((p) => p.user.email.toLowerCase() === cleanEmail)
      : undefined;

    let devResetCode: string | undefined;
    if (localMatch || presetMatch) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const allCodes = readLocalResetCodes();
      allCodes[cleanEmail] = {
        email: cleanEmail,
        code,
        expiresAt: Date.now() + RESET_TTL_MS,
      };
      writeLocalResetCodes(allCodes);
      devResetCode = code;
    }

    return {
      message: 'If an active account exists for this work email, a 6-digit password reset code has been sent.',
      expiresInMinutes: 60,
      devResetCode,
    };
  };

  const resetPassword = async (
    payload: PasswordResetConfirmPayload
  ): Promise<{ message: string }> => {
    const cleanEmail = payload.email.trim().toLowerCase();
    const cleanToken = payload.token.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid work email address.');
    }
    if (cleanToken.length < 6) {
      throw new Error('Please enter the 6-digit verification code sent to your email.');
    }
    validatePasswordPolicy(payload.password, payload.passwordConfirmation);

    if (backendEnabled) {
      const response = await requestLaravel<{ message: string }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          email: cleanEmail,
          token: cleanToken,
          password: payload.password,
          password_confirmation: payload.passwordConfirmation,
        }),
      });
      return { message: response.message };
    }

    // Offline / local verification and password update
    const allCodes = readLocalResetCodes();
    const record = allCodes[cleanEmail];
    if (!record || record.code !== cleanToken || Date.now() > record.expiresAt) {
      throw new Error('This password reset code is invalid or has expired. Please request a new code.');
    }

    const accounts = readLocalAccounts();
    const idx = accounts.findIndex((acc) => acc.email.toLowerCase() === cleanEmail);
    if (idx >= 0) {
      accounts[idx] = { ...accounts[idx], password: payload.password };
      writeLocalAccounts(accounts);
    } else if (localPersonaAuthenticationEnabled) {
      const preset = PRESET_PERSONAS.find((p) => p.user.email.toLowerCase() === cleanEmail);
      if (!preset) {
        throw new Error('This password reset code is invalid or has expired. Please request a new code.');
      }
      writeLocalAccounts([
        {
          id: preset.user.id,
          staffId: preset.user.staffId || 'CGCC-001',
          name: preset.user.name,
          email: cleanEmail,
          password: payload.password,
          role: preset.user.role,
          createdAt: new Date().toISOString(),
        },
        ...accounts,
      ]);
    } else {
      throw new Error('This password reset code is invalid or has expired. Please request a new code.');
    }

    delete allCodes[cleanEmail];
    writeLocalResetCodes(allCodes);

    return {
      message: 'Your password has been updated. You can now sign in with your new password.',
    };
  };

  const logout = async () => {
    try {
      localStorage.setItem('citadel_logged_out', 'true');
      localStorage.removeItem('citadel_authenticated');
      localStorage.removeItem(LOCAL_SESSION_EXPIRES_KEY);
      localStorage.removeItem(LOCAL_ACTIVE_ACCOUNT_KEY);
      sessionStorage.removeItem('citadel_authenticated');
      sessionStorage.removeItem(LOCAL_SESSION_EXPIRES_KEY);
      sessionStorage.removeItem(LOCAL_ACTIVE_ACCOUNT_KEY);
    } catch {}
    if (backendEnabled) {
      try {
        await requestLaravel('/auth/logout', { method: 'POST' });
      } catch {}
      setLaravelAccessToken(null);
    }
    setIsAuthenticated(false);
    setCurrentPersona(defaultPersona);
  };

  const updateProfile = async (updates: Partial<Pick<User, 'name' | 'email' | 'phone' | 'location' | 'bio' | 'avatarUrl'>>) => {
    const safeUpdates = sanitizeProfileUpdates(updates);
    if (backendEnabled) {
      const unsupportedFieldChanged = (
        safeUpdates.name !== undefined && safeUpdates.name !== currentPersona.user.name
      ) || (
        safeUpdates.email !== undefined && safeUpdates.email !== currentPersona.user.email
      ) || safeUpdates.bio !== undefined || (
        safeUpdates.avatarUrl !== undefined && currentPersona.user.role !== 'PCCM_SUPER_ADMIN'
      );
      if (unsupportedFieldChanged) {
        throw new Error('Name, work email, bio, and profile photo changes require an approved HR account workflow.');
      }
      const profile = await requestLaravelData<{ phone: string | null; location: string | null }>('/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          phone: safeUpdates.phone ?? null,
          location: safeUpdates.location ?? null,
        }),
      });
      setCurrentPersona((previous) => ({
        ...previous,
        user: {
          ...previous.user,
          phone: profile.phone || undefined,
          location: profile.location || undefined,
        },
      }));
      return;
    }

    setCurrentPersona((prev) => ({
      ...prev,
      user: { ...prev.user, ...safeUpdates },
    }));
    // Persist to localStorage so updates survive refreshes
    try {
      const stored = JSON.parse(localStorage.getItem('citadel_profile_updates') || '{}');
      const merged = { ...sanitizeProfileUpdates(stored), ...safeUpdates };
      localStorage.setItem('citadel_profile_updates', JSON.stringify(merged));
    } catch {}
  };

  const permissions = useMemo<RolePermissions>(() => {
    return getRolePermissionsForUser(currentPersona.user);
  }, [currentPersona.user]);

  const isManager = useMemo(() => isManagerUser(currentPersona.user), [currentPersona.user]);

  const refreshUser = async () => {
    if (!backendEnabled || !getLaravelAccessToken()) return;
    try {
      const { user } = await requestLaravel<{ user: Parameters<typeof createLaravelPersona>[0] }>('/auth/user');
      setCurrentPersona(createLaravelPersona(user));
    } catch {}
  };

  useEffect(() => {
    if (!backendEnabled || !isAuthenticated) return;
    const unsubEmp = realtimeSync.subscribe('employees', () => {
      void refreshUser();
    });
    const unsubUsers = realtimeSync.subscribe('users', () => {
      void refreshUser();
    });
    return () => {
      unsubEmp();
      unsubUsers();
    };
  }, [backendEnabled, isAuthenticated]);

  useEffect(() => {
    if (backendEnabled) return;
    const handleLocalAccessUpdate = (ev: Event) => {
      const updatedList = (ev as CustomEvent<any[]>).detail;
      if (!Array.isArray(updatedList)) return;
      setCurrentPersona((prev) => {
        const match = updatedList.find(
          (u) =>
            String(u.email || '').toLowerCase() === String(prev.user.email || '').toLowerCase() ||
            String(u.id || '') === String(prev.user.id || '')
        );
        if (!match) return prev;
        return createLaravelPersona({
          ...prev.user,
          id: match.id || prev.user.id,
          userId: match.userId || prev.user.userId,
          employeeId: match.employeeId || prev.user.employeeId || null,
          staffId: match.staffId ?? prev.user.staffId,
          name: match.name ?? prev.user.name,
          email: match.email ?? prev.user.email,
          role: match.role ?? prev.user.role,
          entityId: match.entityId ?? prev.user.entityId,
          entityName: match.entityName ?? prev.user.entityName,
          departmentId: match.departmentId ?? prev.user.departmentId,
          departmentName: match.departmentName ?? prev.user.departmentName,
          jobTitle: match.jobTitle ?? prev.user.jobTitle,
          isActive: match.isActive ?? true,
          permissions: match.permissions ?? prev.user.permissions,
          customPermissions: match.customPermissions,
        });
      });
    };
    window.addEventListener('citadel:access-control-updated', handleLocalAccessUpdate);
    return () => window.removeEventListener('citadel:access-control-updated', handleLocalAccessUpdate);
  }, [backendEnabled]);

  const value = {
    currentUser: currentPersona.user,
    currentRole: currentPersona.user.role,
    currentPersona,
    backendEnabled,
    isAuthenticated,
    login,
    register,
    requestPasswordReset,
    resetPassword,
    logout,
    selectedEntityFilter,
    setSelectedEntityFilter,
    switchPersona,
    permissions,
    canViewSensitiveData: permissions.canViewSensitiveData,
    canAccessAuditLogs: permissions.canViewAuditLogs,
    canManageEntities: permissions.canManageEntitiesAndDepts,
    canApproveLeave: permissions.canApproveLeave || isManager,
    canManageSettings: permissions.canManageSettings,
    isReadOnly: permissions.isReadOnly,
    isManager,
    refreshUser,
    updateProfile,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

/**
 * React hook to consume authentication state, active user profile, and RBAC permissions.
 *
 * @throws {Error} If consumed outside of an `AuthProvider` tree.
 */
export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
