/**
 * Pure domain & RBAC UI helpers extracted for deterministic unit testing
 * and consistent enforcement across Citadel People Hub views.
 */

import { User, Employee, ClaimRequest } from '../types';
import { NavModule } from '../components/layout/Sidebar';
import { canAccessModule, isHrOrAdminUser, isManagerUser, normalizeRole } from './rbac';

export type PayrollTabId =
  | 'runs'
  | 'worksheet'
  | 'structures'
  | 'templates'
  | 'assignments'
  | 'payslips'
  | 'loans'
  | 'deductions'
  | 'excel';

export type PayrollTabKey = PayrollTabId;

export interface PayrollUiPermissions {
  canManagePayroll: boolean;
  canViewAdminTabs: boolean;
  canRequestLoan: boolean;
  canApproveLoan: boolean;
  canMarkPayslipPaid: boolean;
  isViewer: boolean;
  isSelfServiceOnly: boolean;
  allowedTabs: PayrollTabId[];
  defaultTab: PayrollTabId;
}

export function getPayrollUiPermissions(user?: User | null): PayrollUiPermissions {
  const canonical = normalizeRole(user?.role);
  const canManagePayroll = canonical === 'ADMIN' || canonical === 'HR_STAFF';
  const isViewer = canonical === 'VIEWER';

  if (canManagePayroll) {
    return {
      canManagePayroll: true,
      canViewAdminTabs: true,
      canRequestLoan: true,
      canApproveLoan: true,
      canMarkPayslipPaid: true,
      isViewer: false,
      isSelfServiceOnly: false,
      allowedTabs: [
        'runs',
        'worksheet',
        'structures',
        'templates',
        'assignments',
        'payslips',
        'loans',
        'deductions',
        'excel',
      ],
      defaultTab: 'runs',
    };
  }

  return {
    canManagePayroll: false,
    canViewAdminTabs: false,
    canRequestLoan: Boolean(user) && !isViewer,
    canApproveLoan: false,
    canMarkPayslipPaid: false,
    isViewer,
    isSelfServiceOnly: true,
    allowedTabs: ['payslips', 'loans'],
    defaultTab: 'payslips',
  };
}

export interface ClaimActionPermissions {
  canCreateClaim: boolean;
  canManageConfig: boolean;
  canViewAllClaimsTab: boolean;
  canViewAllTab: boolean;
  defaultTab: 'all' | 'my-claims';
  isOwner: boolean;
  canSubmit: boolean;
  canSubmitDraft: boolean;
  canCancel: boolean;
  canApproveOrReject: boolean;
  canPay: boolean;
  canMarkPaid: boolean;
}

export function isClaimOwnedByUser(
  user: User | null | undefined,
  claim: Pick<ClaimRequest, 'employee_id' | 'employee'> | null | undefined
): boolean {
  if (!user || !claim) return false;
  const claimEmpId = String(claim.employee_id ?? claim.employee?.id ?? '').trim();
  const claimStaffId = String(claim.employee?.staff_id ?? claim.employee?.staffId ?? '').trim().toLowerCase();

  const userIds = [user.employeeId, user.id]
    .filter((v): v is string => Boolean(v && String(v).trim()))
    .map((v) => String(v).trim());
  if (claimEmpId && userIds.includes(claimEmpId)) {
    return true;
  }

  const userStaffId = (user.staffId || '').trim().toLowerCase();
  if (userStaffId && claimStaffId && userStaffId === claimStaffId) {
    return true;
  }

  return false;
}

export function getClaimActionPermissions(
  user?: User | null,
  claim?: Pick<ClaimRequest, 'employee_id' | 'employee' | 'status'> | null
): ClaimActionPermissions {
  const canonical = normalizeRole(user?.role);
  const isHr = isHrOrAdminUser(user);
  const isMgr = isManagerUser(user);
  const isViewer = canonical === 'VIEWER';
  const isOwner = isClaimOwnedByUser(user, claim);

  const canCreateClaim = Boolean(user) && !isViewer;
  const canManageConfig = isHr;
  const canViewAllClaimsTab = isHr || isMgr;
  const defaultTab: 'all' | 'my-claims' = canViewAllClaimsTab ? 'all' : 'my-claims';

  const status = String(claim?.status || '').toUpperCase();
  const canSubmit = !isViewer && status === 'INITIATED' && (isOwner || isHr);
  const canCancel =
    !isViewer &&
    (status === 'INITIATED' || status === 'SUBMITTED') &&
    (isOwner || isHr);
  const canApproveOrReject =
    !isViewer &&
    status === 'SUBMITTED' &&
    (isHr || isMgr) &&
    !isOwner;
  const canPay =
    !isViewer &&
    status === 'APPROVED' &&
    isHr &&
    !isOwner;

  return {
    canCreateClaim,
    canManageConfig,
    canViewAllClaimsTab,
    canViewAllTab: canViewAllClaimsTab,
    defaultTab,
    isOwner,
    canSubmit,
    canSubmitDraft: canSubmit,
    canCancel,
    canApproveOrReject,
    canPay,
    canMarkPaid: canPay,
  };
}

/**
 * Compute dynamic default leave start & end dates (next business day + 4 weekdays),
 * avoiding hardcoded historical or far-future dates.
 */
export function getDefaultLeaveDateRange(referenceDate: Date = new Date()): {
  startDate: string;
  endDate: string;
  daysRequested: number;
} {
  const start = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  );
  // Move to next weekday at least 1 day ahead
  start.setDate(start.getDate() + 1);
  while (start.getDay() === 0 || start.getDay() === 6) {
    start.setDate(start.getDate() + 1);
  }

  // End date = 5 working days inclusive (add 4 business days)
  const end = new Date(start.getTime());
  let added = 0;
  while (added < 4) {
    end.setDate(end.getDate() + 1);
    if (end.getDay() !== 0 && end.getDay() !== 6) {
      added++;
    }
  }

  const fmt = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const diffDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1);

  return {
    startDate: fmt(start),
    endDate: fmt(end),
    daysRequested: diffDays,
  };
}

const LEADERSHIP_TITLE_KEYWORDS = [
  'head',
  'manager',
  'director',
  'lead',
  'supervisor',
  'pastor',
  'coordinator',
  'chief',
  'vp',
  'executive',
  'hr',
  'pccm',
];

/**
 * Filters directory employees to legitimate supervisory/management approvers,
 * excluding the requesting employee themselves.
 */
export function filterEligibleManagers(
  employees: Employee[],
  actorEmployeeId?: string | null,
  currentStaffId?: string | null,
  directSupervisorId?: string | null
): Employee[] {
  const managerIdsReferenced = new Set(
    employees
      .map((e) => (e.managerId ? String(e.managerId).trim() : ''))
      .filter(Boolean)
  );
  const directSupId = directSupervisorId ? String(directSupervisorId).trim() : '';

  return employees.filter((e) => {
    if (actorEmployeeId && String(e.id) === String(actorEmployeeId)) return false;
    if (currentStaffId && e.staffId && e.staffId.toLowerCase() === currentStaffId.toLowerCase()) {
      return false;
    }
    if (directSupId && String(e.id) === directSupId) return true;
    if (managerIdsReferenced.has(String(e.id))) return true;
    const title = (e.jobTitle || '').toLowerCase();
    return LEADERSHIP_TITLE_KEYWORDS.some((kw) => title.includes(kw));
  });
}

/**
 * Resolves the appropriate navigation module for a notification while respecting
 * the user's RBAC permissions (falling back to 'notifications' if disallowed).
 */
export function resolveNotificationTargetModule(
  user: User | null | undefined,
  category?: string | null
): NavModule {
  const cat = (category || '').trim().toLowerCase();
  let target: NavModule = 'notifications';

  if (cat.includes('leave')) target = 'leave';
  else if (cat.includes('claim')) target = 'claims';
  else if (cat.includes('payroll') || cat.includes('payslip') || cat.includes('loan')) target = 'payroll';
  else if (cat.includes('offboard') || cat.includes('exit') || cat.includes('resign')) target = 'offboarding';
  else if (cat.includes('onboard')) target = 'onboarding';
  else if (cat.includes('performance') || cat.includes('appraisal') || cat.includes('kpi')) target = 'performance';
  else if (cat.includes('document') || cat.includes('policy')) target = 'documents';
  else if (cat.includes('attendance') || cat.includes('timesheet')) target = 'attendance';
  else if (cat.includes('recruit')) target = 'recruitment';

  return canAccessModule(user, target) ? target : 'notifications';
}

export interface CalendarExportEvent {
  id: string;
  title: string;
  date: string;
  time?: string;
  entity?: string;
  description?: string;
}

function escapeIcsText(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function parseEventDateYmd(dateStr: string): { year: number; month: number; day: number } | null {
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec((dateStr || '').trim());
  if (isoMatch) {
    return {
      year: Number(isoMatch[1]),
      month: Number(isoMatch[2]),
      day: Number(isoMatch[3]),
    };
  }
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return null;
  return {
    year: parsed.getFullYear(),
    month: parsed.getMonth() + 1,
    day: parsed.getDate(),
  };
}

function parseClockToken(token: string, fallbackMeridiem?: string): { hours: number; minutes: number; meridiem: string } | null {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(token.trim());
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  const meridiem = (m[3] || fallbackMeridiem || '').toUpperCase();
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes, meridiem };
}

function parseTimeRangeHm(timeStr?: string): {
  start: { hours: number; minutes: number };
  end: { hours: number; minutes: number } | null;
} | null {
  if (!timeStr || !timeStr.trim()) return null;
  const rangeParts = timeStr.split(/\s*(?:-|–|—|\bto\b)\s*/i).filter(Boolean);
  const startMatch = /(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i.exec(rangeParts[0] || timeStr);
  if (!startMatch) return null;
  const start = parseClockToken(startMatch[1]);
  if (!start) return null;

  let end: { hours: number; minutes: number } | null = null;
  if (rangeParts.length >= 2) {
    const endMatch = /(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i.exec(rangeParts[1]);
    if (endMatch) {
      const parsedEnd = parseClockToken(endMatch[1], start.meridiem || undefined);
      if (parsedEnd) {
        const startMins = start.hours * 60 + start.minutes;
        const endMins = parsedEnd.hours * 60 + parsedEnd.minutes;
        if (endMins > startMins) {
          end = { hours: parsedEnd.hours, minutes: parsedEnd.minutes };
        }
      }
    }
  }

  return { start: { hours: start.hours, minutes: start.minutes }, end };
}

/**
 * Generates an RFC 5545 compliant .ics calendar string using each event's real date
 * (all-day VALUE=DATE when no clock time is provided, or timed DTSTART/DTEND when parsed).
 */
export function buildCalendarIcs(events: CalendarExportEvent[]): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const dtstamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Citadel People Hub//PCCM Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];

  for (const evt of events) {
    const ymd = parseEventDateYmd(evt.date);
    if (!ymd) continue;
    const dateCompact = `${ymd.year}${pad2(ymd.month)}${pad2(ymd.day)}`;
    const range = parseTimeRangeHm(evt.time);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${evt.id}@citadel-hub.org`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`SUMMARY:${escapeIcsText(evt.title)}`);

    if (range) {
      const { start, end } = range;
      const startStamp = `${dateCompact}T${pad2(start.hours)}${pad2(start.minutes)}00`;
      const endDate = end
        ? new Date(ymd.year, ymd.month - 1, ymd.day, end.hours, end.minutes, 0)
        : new Date(ymd.year, ymd.month - 1, ymd.day, start.hours + 1, start.minutes, 0);
      const endStamp = `${endDate.getFullYear()}${pad2(endDate.getMonth() + 1)}${pad2(endDate.getDate())}T${pad2(endDate.getHours())}${pad2(endDate.getMinutes())}00`;
      lines.push(`DTSTART:${startStamp}`);
      lines.push(`DTEND:${endStamp}`);
    } else {
      const nextDay = new Date(ymd.year, ymd.month - 1, ymd.day + 1);
      const nextCompact = `${nextDay.getFullYear()}${pad2(nextDay.getMonth() + 1)}${pad2(nextDay.getDate())}`;
      lines.push(`DTSTART;VALUE=DATE:${dateCompact}`);
      lines.push(`DTEND;VALUE=DATE:${nextCompact}`);
    }

    lines.push(`LOCATION:${escapeIcsText(evt.entity || 'Citadel Global Community Church')}`);
    lines.push(`DESCRIPTION:${escapeIcsText(evt.description || 'Citadel People Hub Event')}`);
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function serializeCsv(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  const escapeCell = (value: string | number | boolean | null | undefined): string => {
    const raw = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(raw)) {
      return `"${raw.replace(/"/g, '""')}"`;
    }
    return raw;
  };
  return [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\r\n');
}
