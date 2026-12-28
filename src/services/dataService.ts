/**
 * Data Service Singleton Instances
 * Citadel People Hub
 *
 * Connected to the authenticated Laravel API, with local mock fallback for
 * isolated UI development.
 */

import {
  LaravelAttendanceRepository,
  LaravelAuditRepository,
  LaravelDocumentRepository,
  LaravelEmployeeRepository,
  LaravelLeaveRepository,
  LaravelNotificationRepository,
  LaravelOffboardingRepository,
  LaravelOrganizationRepository,
  LaravelTalentRepository,
  LaravelPayrollRepository,
  LaravelClassificationRepository,
  LaravelTimesheetRepository,
  LaravelPerformanceRepository,
  LaravelRecruitmentPipelineRepository,
  LaravelTrainingRepository,
  LaravelReportRepository,
  LaravelClaimRepository,
  LaravelShiftRepository,
  LaravelOvertimeRepository,
  LaravelHolidayRepository,
  LaravelHrmSettingRepository,
  LaravelAccessControlRepository,
} from './laravelAdapter';
import { isLaravelApiConfigured } from './laravelClient';
import { shouldUseLaravelBackend } from '../utils/authMode';
import {
  IAttendanceRepository,
  IAuditRepository,
  IEmployeeRepository,
  IHolidayRepository,
  IHrmSettingRepository,
  IAccessControlRepository,
  ILeaveRepository,
  IOffboardingRepository,
  IOvertimeRepository,
  IShiftRepository,
  ITalentRepository,
} from './interfaces';
import {
  MockAttendanceRepository,
  MockAuditRepository,
  MockDocumentRepository,
  MockEmployeeRepository,
  MockLeaveRepository,
  MockNotificationRepository,
  MockOffboardingRepository,
  MockOrganizationRepository,
  MockPayrollRepository,
  MockTalentRepository,
  MockClassificationRepository,
  MockTimesheetRepository,
  MockPerformanceRepository,
  MockRecruitmentPipelineRepository,
  MockTrainingRepository,
  MockReportRepository,
  MockClaimRepository,
  MockShiftRepository,
  MockOvertimeRepository,
  MockHolidayRepository,
  MockHrmSettingRepository,
  MockAccessControlRepository,
} from './mockRepository';

export const useLaravelApi = import.meta.env.MODE === 'test'
  ? false
  : shouldUseLaravelBackend(import.meta.env.PROD, isLaravelApiConfigured());

export const employeeRepository: IEmployeeRepository = useLaravelApi
  ? new LaravelEmployeeRepository()
  : new MockEmployeeRepository();

export const organizationRepository = useLaravelApi
  ? new LaravelOrganizationRepository()
  : new MockOrganizationRepository();

export const leaveRepository: ILeaveRepository = useLaravelApi
  ? new LaravelLeaveRepository()
  : new MockLeaveRepository();

export const attendanceRepository: IAttendanceRepository = useLaravelApi
  ? new LaravelAttendanceRepository()
  : new MockAttendanceRepository();

export const auditRepository: IAuditRepository = useLaravelApi
  ? new LaravelAuditRepository()
  : new MockAuditRepository();

export const documentRepository = useLaravelApi
  ? new LaravelDocumentRepository()
  : new MockDocumentRepository();

export const notificationRepository = useLaravelApi
  ? new LaravelNotificationRepository()
  : new MockNotificationRepository();

export const talentRepository: ITalentRepository = useLaravelApi
  ? new LaravelTalentRepository()
  : new MockTalentRepository();

export const payrollRepository = useLaravelApi
  ? new LaravelPayrollRepository()
  : new MockPayrollRepository();

export const classificationRepository = useLaravelApi
  ? new LaravelClassificationRepository()
  : new MockClassificationRepository();

export const timesheetRepository = useLaravelApi
  ? new LaravelTimesheetRepository()
  : new MockTimesheetRepository();

export const performanceRepository = useLaravelApi
  ? new LaravelPerformanceRepository()
  : new MockPerformanceRepository();

export const recruitmentPipelineRepository = useLaravelApi
  ? new LaravelRecruitmentPipelineRepository()
  : new MockRecruitmentPipelineRepository();

export const trainingRepository = useLaravelApi
  ? new LaravelTrainingRepository()
  : new MockTrainingRepository();

export const reportRepository = useLaravelApi
  ? new LaravelReportRepository()
  : new MockReportRepository();

export const claimRepository = useLaravelApi
  ? new LaravelClaimRepository()
  : new MockClaimRepository();

export const offboardingRepository: IOffboardingRepository = useLaravelApi
  ? new LaravelOffboardingRepository()
  : new MockOffboardingRepository();

export const shiftRepository: IShiftRepository = useLaravelApi
  ? new LaravelShiftRepository()
  : new MockShiftRepository();

export const overtimeRepository: IOvertimeRepository = useLaravelApi
  ? new LaravelOvertimeRepository()
  : new MockOvertimeRepository();

export const holidayRepository: IHolidayRepository = useLaravelApi
  ? new LaravelHolidayRepository()
  : new MockHolidayRepository();

export const hrmSettingRepository: IHrmSettingRepository = useLaravelApi
  ? new LaravelHrmSettingRepository()
  : new MockHrmSettingRepository();

export const accessControlRepository: IAccessControlRepository = useLaravelApi
  ? new LaravelAccessControlRepository()
  : new MockAccessControlRepository();


