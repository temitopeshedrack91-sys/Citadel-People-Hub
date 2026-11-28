import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGlobalSearchResults,
  getNextSearchActiveIndex,
} from './globalSearch';
import { Employee, User } from '../types';
import { TrellisTask } from '../components/trellis/types';

const makeEmployee = (overrides: Partial<Employee>): Employee => ({
  id: 'emp-1',
  staffId: 'CGCC-001',
  fullName: 'Dr. Bukola Adeleke',
  firstName: 'Bukola',
  lastName: 'Adeleke',
  dateOfBirth: '1985-04-10',
  gender: 'Female',
  email: 'dr.adeleke@citadel.ng',
  phone: '+234800000001',
  address: 'Lagos, Nigeria',
  emergencyContact: { name: 'Contact', relationship: 'Spouse', phone: '+234800000002' },
  nextOfKin: { name: 'Kin', relationship: 'Spouse', phone: '+234800000002', address: 'Lagos' },
  entityId: 'ent-cgcc',
  entityName: 'Citadel Global Community Church',
  departmentId: 'dept-pccm',
  departmentName: 'People & Culture',
  jobTitle: 'Chief People Officer',
  gradeLevel: 'Exec',
  employmentType: 'Full-Time',
  employmentDate: '2021-01-10',
  contractStatus: 'Permanent',
  yearsOfService: 5,
  qualifications: [],
  certifications: [],
  bankPayroll: {
    bankName: 'GTBank',
    accountNumber: '0000000000',
    accountName: 'Dr. Bukola Adeleke',
    salaryGrade: 'Exec',
    currency: 'NGN',
  },
  pensionHmo: {
    pfaName: 'Stanbic IBTC',
    rsaPin: 'PEN100001',
    hmoProvider: 'AXA Mansard',
    hmoPlan: 'Gold',
    hmoIdNumber: 'HMO-01',
  },
  status: 'Active',
  ...overrides,
});

const sampleEmployees: Employee[] = [
  makeEmployee({
    id: 'emp-1',
    staffId: 'CGCC-001',
    fullName: 'Dr. Bukola Adeleke',
    email: 'dr.adeleke@citadel.ng',
    departmentName: 'People & Culture',
    jobTitle: 'Chief People Officer',
  }),
  makeEmployee({
    id: 'emp-2',
    staffId: 'CGCC-004',
    fullName: 'Bayu Wirawan',
    firstName: 'Bayu',
    lastName: 'Wirawan',
    email: 'bayu@citadel.ng',
    departmentId: 'dept-tech',
    departmentName: 'Technology & Media',
    jobTitle: 'Senior Android Engineer',
  }),
];

const sampleTasks: TrellisTask[] = [
  {
    id: 'PAS-218',
    title: 'Let users skip the location permission step',
    description: 'Allow users to select campus zone manually during onboarding.',
    status: 'In review',
    priority: 'High',
    labels: ['Feature', 'Onboarding'],
    dueDate: 'Tue, Oct 20',
    assigneeId: 'user-nadia',
    assignerId: 'user-bayu',
    assignmentStatus: 'accepted',
    hours: 8,
    checklist: [],
    comments: [],
    createdAt: '2025-10-01T00:00:00Z',
  },
  {
    id: 'PAS-223',
    title: 'Push copy for 10.10 promo week',
    description: 'Draft notification copy for campaign launch.',
    status: 'To do',
    priority: 'Urgent',
    labels: ['Marketing', 'Content'],
    dueDate: 'Thu, Oct 22',
    assigneeId: 'user-nadia',
    assignerId: 'user-sinta',
    assignmentStatus: 'pending',
    hours: 4,
    checklist: [],
    comments: [],
    createdAt: '2025-10-02T00:00:00Z',
  },
];

const adminUser: User = {
  id: 'u-admin',
  staffId: 'CGCC-001',
  name: 'Dr. Bukola Adeleke',
  email: 'dr.adeleke@citadel.ng',
  role: 'ADMIN',
  entityId: 'ent-cgcc',
  entityName: 'Citadel Global Community Church',
  departmentId: 'dept-pccm',
  departmentName: 'People & Culture',
  jobTitle: 'Chief People Officer',
  permissions: [],
};

const employeeUser: User = {
  id: 'u-emp',
  employeeId: 'emp-2',
  staffId: 'CGCC-004',
  name: 'Bayu Wirawan',
  email: 'bayu@citadel.ng',
  role: 'EMPLOYEE',
  entityId: 'ent-cgcc',
  entityName: 'Citadel Global Community Church',
  departmentId: 'dept-tech',
  departmentName: 'Technology & Media',
  jobTitle: 'Senior Android Engineer',
  permissions: [],
};

test('buildGlobalSearchResults finds HR modules by name and keyword', () => {
  const res = buildGlobalSearchResults({
    query: 'payroll',
    user: adminUser,
    employees: sampleEmployees,
    tasks: sampleTasks,
  });

  assert.ok(res.modules.length >= 1);
  assert.equal(res.modules[0].moduleId, 'payroll');
});

test('buildGlobalSearchResults respects RBAC module restrictions for regular employees', () => {
  const res = buildGlobalSearchResults({
    query: 'audit',
    user: employeeUser,
    employees: sampleEmployees,
    tasks: sampleTasks,
  });

  // Regular employees cannot access audit-logs
  assert.equal(
    res.modules.some((m) => m.moduleId === 'audit-logs'),
    false
  );
});

test('buildGlobalSearchResults matches employee names and staff IDs', () => {
  const byName = buildGlobalSearchResults({
    query: 'Bukola',
    user: adminUser,
    employees: sampleEmployees,
    tasks: sampleTasks,
  });
  assert.equal(byName.employees.length, 1);
  assert.equal(byName.employees[0].fullName, 'Dr. Bukola Adeleke');

  const byStaffId = buildGlobalSearchResults({
    query: 'CGCC-004',
    user: adminUser,
    employees: sampleEmployees,
    tasks: sampleTasks,
  });
  assert.equal(byStaffId.employees.length, 1);
  assert.equal(byStaffId.employees[0].fullName, 'Bayu Wirawan');
});

test('buildGlobalSearchResults matches project tasks by ID, title, or label', () => {
  const byId = buildGlobalSearchResults({
    query: 'PAS-218',
    user: adminUser,
    employees: sampleEmployees,
    tasks: sampleTasks,
  });
  assert.equal(byId.tasks.length, 1);
  assert.equal(byId.tasks[0].taskId, 'PAS-218');

  const byTitle = buildGlobalSearchResults({
    query: 'location permission',
    user: adminUser,
    employees: sampleEmployees,
    tasks: sampleTasks,
  });
  assert.equal(byTitle.tasks.length, 1);
  assert.equal(byTitle.tasks[0].taskId, 'PAS-218');
});

test('getNextSearchActiveIndex wraps around properly on up/down navigation', () => {
  assert.equal(getNextSearchActiveIndex(-1, 0, 'down'), -1);
  assert.equal(getNextSearchActiveIndex(0, 4, 'down'), 1);
  assert.equal(getNextSearchActiveIndex(3, 4, 'down'), 0);
  assert.equal(getNextSearchActiveIndex(0, 4, 'up'), 3);
  assert.equal(getNextSearchActiveIndex(2, 4, 'up'), 1);
});
