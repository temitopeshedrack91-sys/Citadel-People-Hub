import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalendarIcs,
  filterEligibleManagers,
  getClaimActionPermissions,
  getDefaultLeaveDateRange,
  getPayrollUiPermissions,
  resolveNotificationTargetModule,
  serializeCsv,
} from './hrisAuditHelpers';
import type { Employee, User } from '../types';

const makeUser = (overrides: Partial<User>): User => ({
  id: 'u-1',
  employeeId: 'emp-1',
  staffId: 'CGCC-001',
  name: 'Test Staff',
  email: 'staff@citadel.org',
  role: 'EMPLOYEE',
  entityId: 'cgcc',
  entityName: 'Citadel Global Community Church',
  departmentId: 'dept-1',
  departmentName: 'Operations',
  jobTitle: 'Operations Officer',
  permissions: [],
  ...overrides,
});

test('getPayrollUiPermissions scopes EMPLOYEE and VIEWER strictly to payslips & loans', () => {
  const empPerms = getPayrollUiPermissions(makeUser({ role: 'EMPLOYEE' }));
  assert.equal(empPerms.canManagePayroll, false);
  assert.equal(empPerms.canViewAdminTabs, false);
  assert.equal(empPerms.defaultTab, 'payslips');
  assert.deepEqual(empPerms.allowedTabs, ['payslips', 'loans']);

  const viewerPerms = getPayrollUiPermissions(makeUser({ role: 'VIEWER' }));
  assert.equal(viewerPerms.canManagePayroll, false);
  assert.equal(viewerPerms.isViewer, true);
  assert.equal(viewerPerms.defaultTab, 'payslips');

  const hrPerms = getPayrollUiPermissions(makeUser({ role: 'HR_STAFF' }));
  assert.equal(hrPerms.canManagePayroll, true);
  assert.equal(hrPerms.defaultTab, 'runs');
  assert.ok(hrPerms.allowedTabs.includes('excel'));
});

test('getClaimActionPermissions enforces ownership, blocks self-approval, and restricts VIEWER', () => {
  const employee = makeUser({ id: 'u-10', employeeId: 'emp-10', staffId: 'CGCC-010', role: 'EMPLOYEE' });
  const manager = makeUser({ id: 'u-20', employeeId: 'emp-20', staffId: 'CGCC-020', role: 'DEPARTMENT_HEAD' });
  const hr = makeUser({ id: 'u-30', employeeId: 'emp-30', staffId: 'CGCC-030', role: 'HR_STAFF' });
  const viewer = makeUser({ id: 'u-40', employeeId: 'emp-40', staffId: 'CGCC-040', role: 'VIEWER' });

  const ownSubmitted = { employee_id: 'emp-10', status: 'SUBMITTED' as const };
  const empOnOwn = getClaimActionPermissions(employee, ownSubmitted);
  assert.equal(empOnOwn.defaultTab, 'my-claims');
  assert.equal(empOnOwn.canManageConfig, false);
  assert.equal(empOnOwn.canCancel, true);
  assert.equal(empOnOwn.canApproveOrReject, false);
  assert.equal(empOnOwn.canPay, false);

  // Employee cannot cancel another employee's claim
  const otherSubmitted = { employee_id: 'emp-99', status: 'SUBMITTED' as const };
  assert.equal(getClaimActionPermissions(employee, otherSubmitted).canCancel, false);

  // Manager can approve someone else's submitted claim, NOT their own, and cannot PAY
  const mgrOnOther = getClaimActionPermissions(manager, ownSubmitted);
  assert.equal(mgrOnOther.canApproveOrReject, true);
  assert.equal(mgrOnOther.canPay, false);

  const mgrOwnSubmitted = { employee_id: 'emp-20', status: 'SUBMITTED' as const };
  assert.equal(getClaimActionPermissions(manager, mgrOwnSubmitted).canApproveOrReject, false);

  // HR & Admin can PAY approved claims of others, NEVER their own
  const admin = makeUser({ id: 'u-35', employeeId: 'emp-35', staffId: 'CGCC-035', role: 'ADMIN' });
  const approvedClaim = { employee_id: 'emp-10', status: 'APPROVED' as const };
  assert.equal(getClaimActionPermissions(hr, approvedClaim).canPay, true);
  assert.equal(getClaimActionPermissions(hr, { employee_id: 'emp-30', status: 'APPROVED' as const }).canPay, false);
  assert.equal(getClaimActionPermissions(admin, approvedClaim).canPay, true);
  assert.equal(getClaimActionPermissions(admin, { employee_id: 'emp-35', status: 'APPROVED' as const }).canPay, false);

  // Viewer cannot create or act on any claim
  const viewerPerms = getClaimActionPermissions(viewer, { employee_id: 'emp-40', status: 'INITIATED' as const });
  assert.equal(viewerPerms.canCreateClaim, false);
  assert.equal(viewerPerms.canSubmit, false);
  assert.equal(viewerPerms.canCancel, false);
});

test('getDefaultLeaveDateRange computes next weekday and 5 working days dynamically', () => {
  // Friday 2026-06-05 -> next weekday is Monday 2026-06-08, +4 business days = Friday 2026-06-12
  const res = getDefaultLeaveDateRange(new Date(2026, 5, 5));
  assert.equal(res.startDate, '2026-06-08');
  assert.equal(res.endDate, '2026-06-12');
});

test('filterEligibleManagers excludes self and junior peers while keeping supervisors and managers', () => {
  const employees = [
    { id: '1', staffId: 'S1', fullName: 'Self User', jobTitle: 'Operations Officer' },
    { id: '2', staffId: 'S2', fullName: 'Junior Peer', jobTitle: 'Admin Assistant' },
    { id: '3', staffId: 'S3', fullName: 'Dept Lead', jobTitle: 'Department Head', managerId: '4' },
    { id: '4', staffId: 'S4', fullName: 'Direct Boss', jobTitle: 'Coordinator' },
  ] as Employee[];

  const eligible = filterEligibleManagers(employees, '1', 'S1', '4');
  assert.deepEqual(
    eligible.map((e) => e.id).sort(),
    ['3', '4']
  );
});

test('buildCalendarIcs encodes actual event dates, end times, and DTSTAMP', () => {
  const ics = buildCalendarIcs([
    {
      id: 'evt-1',
      title: 'Staff Town Hall',
      date: '2026-08-14',
      time: '09:30 AM - 11:00 AM',
      entity: 'CGCC',
      description: 'Quarterly review',
    },
    {
      id: 'evt-1b',
      title: 'Quick Sync',
      date: '2026-08-14',
      time: '14:00',
      entity: 'CGCC',
    },
    {
      id: 'evt-2',
      title: 'Public Holiday',
      date: '2026-10-01',
      entity: 'All Entities',
    },
  ]);

  assert.match(ics, /DTSTAMP:\d{8}T\d{6}Z/);
  assert.match(ics, /DTSTART:20260814T093000/);
  assert.match(ics, /DTEND:20260814T110000/);
  assert.match(ics, /DTSTART:20260814T140000/);
  assert.match(ics, /DTEND:20260814T150000/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261001/);
  assert.match(ics, /DTEND;VALUE=DATE:20261002/);
});

test('resolveNotificationTargetModule prevents routing VIEWER to disallowed modules', () => {
  const viewer = makeUser({ role: 'VIEWER' });
  const employee = makeUser({ role: 'EMPLOYEE' });
  assert.equal(resolveNotificationTargetModule(viewer, 'Leave'), 'notifications');
  assert.equal(resolveNotificationTargetModule(employee, 'Leave'), 'leave');
  assert.equal(resolveNotificationTargetModule(employee, 'Claims'), 'claims');
  assert.equal(resolveNotificationTargetModule(employee, 'Recruitment'), 'notifications');
});

test('serializeCsv escapes quotes, commas, and newlines per RFC 4180', () => {
  const csv = serializeCsv(['Name', 'Notes'], [['Jane, Doe', 'Line 1 "quoted"\nLine 2']]);
  assert.equal(csv, 'Name,Notes\r\n"Jane, Doe","Line 1 ""quoted""\nLine 2"');
});
