/**
 * Attendance & Hardware Integration Types
 * Citadel People Hub
 */

export type AttendanceStatus =
  | 'Present'
  | 'Late'
  | 'On Leave'
  | 'Absent'
  | 'Half-Day'
  | 'Excused';

export type VerificationSource =
  | 'Biometric_ZKTeco'
  | 'Card_RFID'
  | 'Mobile_GPS'
  | 'Mobile_App'
  | 'Web_SelfService'
  | 'Manual_PCCM';

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeStaffId: string;
  employeeName: string;
  entityName: string;
  departmentName: string;
  date: string;
  clockInTime?: string;
  clockOutTime?: string;
  clockInLocal?: string | null;
  clockOutLocal?: string | null;
  durationHours?: number;
  status: AttendanceStatus;
  verificationSource: VerificationSource | 'Leave_Approval';
  deviceId?: string;
  notes?: string;
}

export interface AttendanceDeviceConfig {
  deviceId: string;
  deviceName: string;
  location: string;
  entity: string;
  model: string; // e.g., 'ZKTeco SilkBio-101TC'
  ipAddress: string;
  port: number;
  lastHeartbeat: string;
  status: 'Online' | 'Offline' | 'Syncing' | 'Pending_Setup';
}

export interface CitadelAttendanceSchedule {
  id: string;
  entityOrUnit: string;
  category: 'Entity' | 'Operational Unit';
  shiftStart: string;
  shiftEnd: string;
  hoursPerDay: number;
  biometricRequired: boolean;
  gracePeriodMinutes: number;
  lateThreshold: string;
  specialRules?: string;
}

export interface ShiftRecord {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  graceIn: number;
  graceOut: number;
  totalHours: number;
  isActive: boolean;
  employeesCount?: number;
}

export interface OvertimeRecord {
  id: string;
  employeeId: string;
  employeeStaffId?: string;
  employeeName?: string;
  departmentName?: string;
  date: string;
  hours: number;
  rate: number;
  amount: number;
  currency?: string;
  status: 'pending' | 'approved' | 'rejected';
  notes?: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
}

export interface HrmSettingRecord {
  checkin: string;
  checkout: string;
}

