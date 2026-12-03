import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Fingerprint,
  Building,
  Info,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Upload,
  FileSpreadsheet,
  CalendarDays,
  Loader2,
  Database,
  Download,
  RotateCcw,
  Plus,
  Trash2,
  X,
  Search,
} from 'lucide-react';
import { AttendanceRecord, Employee, HrmSettingRecord, OvertimeRecord, ShiftRecord, Timesheet } from '../../types';
import {
  attendanceRepository,
  employeeRepository,
  hrmSettingRepository,
  overtimeRepository,
  shiftRepository,
  timesheetRepository,
} from '../../services';
import { useLaravelApi } from '../../services/dataService';
import { useAuth } from '../../context/AuthContext';
import {
  normalizeRole,
  filterEmployeesForUser,
  filterAttendanceForUser,
  isHrOrAdminUser,
  isManagerUser,
} from '../../utils/rbac';
import { Badge } from '../common/Badge';
import { CitadelLogo } from '../brand/CitadelLogo';
import { CITADEL_ATTENDANCE_SCHEDULES } from '../../data/mockData';
import {
  attendanceImportService,
  AttendanceImportResult,
  DailyAttendanceSummary,
  UnmatchedDeviceRecord,
  SAMPLE_BIOMETRIC_EXPORT_CSV,
  downloadSampleBiometricCsv,
  parseBiometricExport,
} from '../../features/attendance-import';
import { evaluateAttendancePunch, formatClockTimeLocal } from '../../domain/workbook';
import { classifyDailySummaryStatus } from '../../utils/hrisHelpers';

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatDateLabel(date: string): string {
  const [year, month, day] = date.split('-');
  if (!year || !month || !day) return date;
  return `${day} ${MONTH_LABELS[Number(month) - 1] || month} ${year}`;
}

function formatTimestampLabel(timestamp: string): string {
  return timestamp.replace('T', ' ').slice(0, 16);
}

function unmatchedReasonLabel(reason: UnmatchedDeviceRecord['reason']): string {
  switch (reason) {
    case 'ambiguous_staff_match':
      return 'Ambiguous staff match';
    case 'invalid_device_id_format':
      return 'Invalid device ID format';
    default:
      return 'No matching staff record';
  }
}

const ATTENDANCE_PAGE_SIZE = 25;
const TIMESHEETS_PAGE_SIZE = 25;

function attendanceRecordToSummary(
  log: AttendanceRecord,
  scopedStaff: Employee[]
): DailyAttendanceSummary {
  const empMatch = scopedStaff.find(
    (e) =>
      String(e.id) === String(log.employeeId) ||
      (e.staffId && log.employeeStaffId && e.staffId === log.employeeStaffId)
  );
  const rawClockIn = log.clockInLocal || log.clockInTime;
  const rawClockOut = log.clockOutLocal || log.clockOutTime;
  const isLeave = log.status === 'On Leave' || log.verificationSource === 'Leave_Approval';
  const clockIn = isLeave ? '—' : rawClockIn ? formatClockTimeLocal(rawClockIn) : '—';
  const clockOut = isLeave ? '—' : rawClockOut ? formatClockTimeLocal(rawClockOut) : '—';
  const punchNoteMatch = log.notes?.match(/(\d+)\s+punch/i);
  const parsedPunches = punchNoteMatch ? Number(punchNoteMatch[1]) : null;
  const punchCount =
    isLeave
      ? 0
      : parsedPunches && parsedPunches > 0
      ? parsedPunches
      : rawClockIn
      ? rawClockOut && rawClockOut !== rawClockIn
        ? 2
        : 1
      : 0;

  return {
    id: String(log.id),
    employeeId: String(log.employeeId),
    employeeStaffId: log.employeeStaffId || empMatch?.staffId || '',
    employeeName: log.employeeName || empMatch?.fullName || 'Staff Member',
    entityName: log.entityName || empMatch?.entityName || '',
    departmentName: log.departmentName || empMatch?.departmentName || '',
    date: log.date,
    clockInTime: clockIn,
    clockOutTime: clockOut,
    firstPunchAt: clockIn !== '—' ? `${log.date}T${clockIn}` : '',
    lastPunchAt: clockOut !== '—' ? `${log.date}T${clockOut}` : '',
    punchCount,
    punchDirections: { in: !isLeave && rawClockIn ? 1 : 0, out: !isLeave && rawClockOut ? 1 : 0, unknown: 0 },
    punches: [],
    status: log.status,
    verificationSource: log.verificationSource || null,
  };
}

export const AttendanceView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();
  const [activeTab, setActiveTab] = useState<'daily_summary' | 'schedules' | 'overtime' | 'timesheets'>('daily_summary');
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [hrmSetting, setHrmSetting] = useState<HrmSettingRecord>({ checkin: '09:00', checkout: '17:00' });
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [shiftName, setShiftName] = useState('');
  const [shiftStartInput, setShiftStartInput] = useState('09:00');
  const [shiftEndInput, setShiftEndInput] = useState('17:00');
  const [shiftGraceIn, setShiftGraceIn] = useState(10);
  const [shiftGraceOut, setShiftGraceOut] = useState(0);
  const [shiftSaving, setShiftSaving] = useState(false);
  const [overtimes, setOvertimes] = useState<OvertimeRecord[]>([]);
  const [otEmployeeId, setOtEmployeeId] = useState('');
  const [otDate, setOtDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [otHours, setOtHours] = useState(2);
  const [otRate, setOtRate] = useState(2500);
  const [otCurrency, setOtCurrency] = useState('NGN');
  const [otNotes, setOtNotes] = useState('');
  const [otSaving, setOtSaving] = useState(false);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [timesheets, setTimesheets] = useState<Timesheet[]>([]);
  const [summaries, setSummaries] = useState<DailyAttendanceSummary[]>([]);
  const [unmatched, setUnmatched] = useState<UnmatchedDeviceRecord[]>([]);
  const [storedPunchCount, setStoredPunchCount] = useState(0);
  const [lastImportedAt, setLastImportedAt] = useState<string | null>(null);
  const [lastFileName, setLastFileName] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<Pick<AttendanceImportResult, 'totalRecords' | 'matchedRecords' | 'unmatchedRecords' | 'duplicateRecords' | 'unmatchedDeviceIds' | 'skippedRows'> | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [dateFilter, setDateFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [attLoading, setAttLoading] = useState(true);
  const [attLoadingMore, setAttLoadingMore] = useState(false);
  const [attError, setAttError] = useState<string | null>(null);
  const [attHasMore, setAttHasMore] = useState(false);
  const [attNextCursor, setAttNextCursor] = useState<number | null>(null);
  const [serverAvailableDates, setServerAvailableDates] = useState<string[]>([]);
  const [tsLoading, setTsLoading] = useState(true);
  const [tsLoadingMore, setTsLoadingMore] = useState(false);
  const [tsError, setTsError] = useState<string | null>(null);
  const [tsHasMore, setTsHasMore] = useState(false);
  const [tsNextCursor, setTsNextCursor] = useState<number | null>(null);
  const [evalUnit, setEvalUnit] = useState('CGCC');
  const [evalClockIn, setEvalClockIn] = useState('09:08');
  const [evalClockOut, setEvalClockOut] = useState('16:05');
  const [evalSource, setEvalSource] = useState('Biometric_ZKTeco');
  const [evalEventDay, setEvalEventDay] = useState(false);
  const [evalEventStart, setEvalEventStart] = useState('10:00');
  const [evalEventEnd, setEvalEventEnd] = useState('18:00');
  const [isTimesheetModalOpen, setIsTimesheetModalOpen] = useState(false);
  const [tsSubmitting, setTsSubmitting] = useState(false);
  const [clockBusy, setClockBusy] = useState(false);
  const [activeSelfSessionId, setActiveSelfSessionId] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const scopedStaffRef = useRef<Employee[]>([]);
  const attEpochRef = useRef(0);
  const tsEpochRef = useRef(0);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const [tsPeriodStart, setTsPeriodStart] = useState(() => {
    const today = new Date();
    const dayOfWeek = today.getDay() || 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - dayOfWeek + 1);
    return monday.toISOString().split('T')[0];
  });
  const [tsPeriodEnd, setTsPeriodEnd] = useState(() => {
    const today = new Date();
    const dayOfWeek = today.getDay() || 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - dayOfWeek + 1);
    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);
    return friday.toISOString().split('T')[0];
  });

  const resolvedTimesheetEmployeeId = useMemo(() => {
    const direct = Number(currentUser.employeeId || currentUser.id);
    if (Number.isFinite(direct) && direct > 0) return direct;
    const matched = employees.find(
      (e) =>
        (currentUser.staffId && e.staffId === currentUser.staffId) ||
        (currentUser.email && e.email.toLowerCase() === currentUser.email.toLowerCase())
    );
    const fromMatched = Number(matched?.id);
    if (Number.isFinite(fromMatched) && fromMatched > 0) return fromMatched;
    const numericSuffix = String(currentUser.employeeId || currentUser.id || '').match(/\d+/)?.[0];
    return numericSuffix ? Number(numericSuffix) : 1;
  }, [currentUser.employeeId, currentUser.id, currentUser.staffId, currentUser.email, employees]);
  const [tsRows, setTsRows] = useState<Array<{ date: string; activityName: string; durationHours: number }>>(() => {
    const today = new Date();
    const dayOfWeek = today.getDay() || 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - dayOfWeek + 1);
    const startStr = monday.toISOString().split('T')[0];
    return [
      {
        date: startStr,
        activityName: 'Core Departmental Operations & Weekly Deliverables',
        durationHours: 8,
      },
    ];
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const shiftEvaluation = useMemo(
    () =>
      evaluateAttendancePunch({
        entityName: evalUnit,
        departmentName: evalUnit,
        date: new Date().toISOString().split('T')[0],
        clockInTime: evalClockIn || null,
        clockOutTime: evalClockOut || null,
        verificationSource: evalSource,
        isEventDay: evalEventDay,
        eventShiftStart: evalEventStart,
        eventShiftEnd: evalEventEnd,
      }),
    [evalUnit, evalClockIn, evalClockOut, evalSource, evalEventDay, evalEventStart, evalEventEnd]
  );

  const isHrOrAdmin = isHrOrAdminUser(currentUser);
  const canImport = isHrOrAdmin;
  const canApproveTimesheets = isHrOrAdmin || isManagerUser(currentUser);

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => setToastMessage(null), 3500);
  };

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadAttendancePage = React.useCallback(
    async (cursor: number | null = null, append = false) => {
      const epoch = ++attEpochRef.current;
      if (append) {
        setAttLoadingMore(true);
      } else {
        setAttLoading(true);
      }
      setAttError(null);

      try {
        const page = attendanceRepository.getRecentLogsPage
          ? await attendanceRepository.getRecentLogsPage({
              limit: ATTENDANCE_PAGE_SIZE,
              cursor,
              date: dateFilter !== 'all' ? dateFilter : undefined,
              search: debouncedSearch || undefined,
            })
          : {
              data: await attendanceRepository.getRecentLogs(60),
              hasMore: false,
              nextCursor: null,
            };

        if (!isMountedRef.current || epoch !== attEpochRef.current) return;

        const scopedRecords = useLaravelApi
          ? page.data
          : filterAttendanceForUser(currentUser, page.data);
        const mapped = scopedRecords.map((log) =>
          attendanceRecordToSummary(log, scopedStaffRef.current)
        );

        let combinedPage = mapped;
        if (!useLaravelApi && !append) {
          const localSnapshot = attendanceImportService.getSnapshot(scopedStaffRef.current);
          if (localSnapshot.punchCount > 0) {
            const term = debouncedSearch.toLowerCase();
            const filteredLocal = localSnapshot.summaries.filter((s) => {
              if (dateFilter !== 'all' && s.date !== dateFilter) return false;
              if (term) {
                return (
                  s.employeeName.toLowerCase().includes(term) ||
                  s.employeeStaffId.toLowerCase().includes(term) ||
                  s.departmentName.toLowerCase().includes(term) ||
                  s.entityName.toLowerCase().includes(term)
                );
              }
              return true;
            });
            const seenKeys = new Set(
              filteredLocal.map((s) => `${s.employeeId}|${s.date}`)
            );
            combinedPage = [
              ...filteredLocal,
              ...mapped.filter((s) => !seenKeys.has(`${s.employeeId}|${s.date}`)),
            ];
            setUnmatched(canImport ? localSnapshot.unmatchedDeviceIds : []);
            setStoredPunchCount(localSnapshot.punchCount);
            setLastImportedAt(localSnapshot.lastImportedAt || null);
            setLastFileName(localSnapshot.lastFileName || null);
          }
        }

        setSummaries((prev) => {
          if (!append) return combinedPage;
          const existingIds = new Set(prev.map((item) => String(item.id)));
          const additions = combinedPage.filter((item) => !existingIds.has(String(item.id)));
          return [...prev, ...additions];
        });
        if (!append) {
          const todayStr = new Date().toISOString().split('T')[0];
          const openSelf = combinedPage.find(
            (row) =>
              row.date === todayStr &&
              (String(row.employeeId) === String(currentUser.employeeId || currentUser.id) ||
                (currentUser.staffId && row.employeeStaffId === currentUser.staffId)) &&
              row.clockInTime !== '—' &&
              row.clockOutTime === '—'
          );
          setActiveSelfSessionId(openSelf ? openSelf.id : null);
        }
        setAttHasMore(Boolean(page.hasMore));
        setAttNextCursor(page.nextCursor ?? null);
        if (page.availableDates) {
          setServerAvailableDates(page.availableDates);
        }
      } catch (error) {
        if (!isMountedRef.current || epoch !== attEpochRef.current) return;
        setAttError(
          error instanceof Error ? error.message : 'Unable to load daily attendance records.'
        );
      } finally {
        if (isMountedRef.current && epoch === attEpochRef.current) {
          setAttLoading(false);
          setAttLoadingMore(false);
        }
      }
    },
    [dateFilter, debouncedSearch, canImport, currentUser]
  );

  const loadTimesheetsPage = React.useCallback(
    async (cursor: number | null = null, append = false, staffOverride?: Employee[]) => {
      const epoch = ++tsEpochRef.current;
      if (append) {
        setTsLoadingMore(true);
      } else {
        setTsLoading(true);
      }
      setTsError(null);

      try {
        const page = timesheetRepository.getTimesheetsPage
          ? await timesheetRepository.getTimesheetsPage({
              limit: TIMESHEETS_PAGE_SIZE,
              cursor,
            })
          : {
              data: await timesheetRepository.getTimesheets(),
              hasMore: false,
              nextCursor: null,
            };

        if (!isMountedRef.current || epoch !== tsEpochRef.current) return;

        const staffScope = staffOverride ?? scopedStaffRef.current;
        const visibleEmpIds = new Set(staffScope.map((e) => String(e.id)));
        const visibleStaffIds = new Set(
          staffScope.map((e) => e.staffId?.toLowerCase()).filter(Boolean)
        );
        const actorRawId = String(currentUser.employeeId || currentUser.id || '');
        const actorNumericId = String(resolvedTimesheetEmployeeId);

        const scopedTimesheets =
          useLaravelApi || isHrOrAdmin
            ? page.data
            : page.data.filter(
                (ts) =>
                  visibleEmpIds.has(String(ts.employeeId)) ||
                  String(ts.employeeId) === actorRawId ||
                  String(ts.employeeId) === actorNumericId ||
                  Boolean(
                    ts.employeeStaffId &&
                      visibleStaffIds.has(ts.employeeStaffId.toLowerCase())
                  ) ||
                  Boolean(
                    currentUser.staffId &&
                      ts.employeeStaffId &&
                      ts.employeeStaffId.toLowerCase() === currentUser.staffId.toLowerCase()
                  )
              );

        setTimesheets((prev) => {
          if (!append) return scopedTimesheets;
          const existingIds = new Set(prev.map((item) => String(item.id)));
          const additions = scopedTimesheets.filter((item) => !existingIds.has(String(item.id)));
          return [...prev, ...additions];
        });
        setTsHasMore(Boolean(page.hasMore));
        setTsNextCursor(page.nextCursor ?? null);
      } catch (error) {
        if (!isMountedRef.current || epoch !== tsEpochRef.current) return;
        setTsError(
          error instanceof Error ? error.message : 'Unable to load weekly timesheets.'
        );
      } finally {
        if (isMountedRef.current && epoch === tsEpochRef.current) {
          setTsLoading(false);
          setTsLoadingMore(false);
        }
      }
    },
    [isHrOrAdmin, currentUser.employeeId, currentUser.id, currentUser.staffId, resolvedTimesheetEmployeeId]
  );

  useEffect(() => {
    let cancelled = false;

    const loadStaffAndStats = async () => {
      try {
        const allStaff = await employeeRepository.getAll();
        if (cancelled || !isMountedRef.current) return;

        const isEmployeeSelfOnly = normalizeRole(currentRole) === 'EMPLOYEE';
        const scopedStaff = isHrOrAdmin
          ? allStaff
          : isEmployeeSelfOnly
          ? allStaff.filter(
              (e) =>
                String(e.id) === String(currentUser.employeeId || currentUser.id) ||
                (currentUser.staffId && e.staffId === currentUser.staffId)
            )
          : filterEmployeesForUser(currentUser, allStaff);

        scopedStaffRef.current = scopedStaff;
        setEmployees(scopedStaff);
        if (!otEmployeeId && scopedStaff.length > 0) {
          const selfMatch = scopedStaff.find(
            (e) =>
              String(e.id) === String(currentUser.employeeId || currentUser.id) ||
              (currentUser.staffId && e.staffId === currentUser.staffId)
          );
          setOtEmployeeId(String((selfMatch || scopedStaff[0]).id));
        }

        const [shiftRes, hrmRes, otRes] = await Promise.allSettled([
          shiftRepository.getAll(),
          hrmSettingRepository.get(),
          overtimeRepository.getAll(),
        ]);
        if (!cancelled && isMountedRef.current) {
          if (shiftRes.status === 'fulfilled') setShifts(Array.isArray(shiftRes.value) ? shiftRes.value : []);
          if (hrmRes.status === 'fulfilled' && hrmRes.value) setHrmSetting(hrmRes.value);
          if (otRes.status === 'fulfilled') setOvertimes(Array.isArray(otRes.value) ? otRes.value : []);
        }

        if (useLaravelApi && canImport && attendanceRepository.getBiometricImportStats) {
          try {
            const stats = await attendanceRepository.getBiometricImportStats();
            if (!cancelled && isMountedRef.current) {
              setStoredPunchCount(stats.punchCount);
              setLastFileName(stats.lastFileName);
              setLastImportedAt(stats.lastImportedAt);
            }
          } catch {
            // Non-critical if biometric stats unavailable
          }
        } else if (!useLaravelApi) {
          const localSnapshot = attendanceImportService.getSnapshot(scopedStaff);
          if (!cancelled && isMountedRef.current && localSnapshot.punchCount > 0) {
            setUnmatched(canImport ? localSnapshot.unmatchedDeviceIds : []);
            setStoredPunchCount(localSnapshot.punchCount);
            setLastImportedAt(localSnapshot.lastImportedAt || null);
            setLastFileName(localSnapshot.lastFileName || null);
          }
        }
      } catch (error) {
        if (!cancelled && isMountedRef.current) {
          setImportError(
            error instanceof Error ? error.message : 'Unable to load staff records.'
          );
        }
      }
    };

    void loadStaffAndStats();
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id, currentUser?.employeeId, currentUser?.staffId, currentUser?.role, currentUser?.entityId, currentUser?.departmentName, isHrOrAdmin, canImport, currentRole]);

  useEffect(() => {
    void loadAttendancePage(null, false);
  }, [loadAttendancePage]);

  useEffect(() => {
    void loadTimesheetsPage(null, false);
  }, [loadTimesheetsPage]);

  const handleImportFile = async (file: File) => {
    if (!canImport || isImporting) return;

    setImportError(null);
    setIsImporting(true);

    try {
      if (employees.length === 0) throw new Error('Employee records must load before attendance punches can be reconciled.');
      if (useLaravelApi) {
        if (!attendanceRepository.importBiometricPunches) {
          throw new Error('The authenticated API does not provide biometric attendance import persistence.');
        }
        const parsed = parseBiometricExport(await file.text());
        if (parsed.punches.length === 0) throw new Error('No valid biometric punch rows were found in this file.');
        const batch = await attendanceRepository.importBiometricPunches(file.name, parsed.punches);
        setImportResult({
          totalRecords: batch.totalRecords,
          matchedRecords: batch.matchedRecords,
          unmatchedRecords: batch.unmatchedRecords,
          duplicateRecords: batch.duplicateRecords,
          unmatchedDeviceIds: batch.unmatchedDeviceIds,
          skippedRows: parsed.skippedRows,
        });
        setUnmatched(batch.unmatchedDeviceIds);
        setStoredPunchCount(batch.storedPunchCount);
        setLastImportedAt(batch.importedAt);
        setLastFileName(batch.fileName);
        if (dateFilter !== 'all') {
          setDateFilter('all');
        } else {
          await loadAttendancePage(null, false);
        }
        showToast(`Processed "${file.name}": ${batch.matchedRecords} punches matched (${batch.duplicateRecords} duplicates skipped).`);
        return;
      }

      const result = await attendanceImportService.importFile(file, employees);
      setImportResult(result);
      setSummaries(result.summaries);
      setUnmatched(result.unmatchedDeviceIds);
      setStoredPunchCount(result.storedPunchCount);
      setLastImportedAt(result.importedAt);
      setLastFileName(result.fileName);
      setDateFilter('all');
      showToast(`Processed "${file.name}": ${result.matchedRecords} punches matched (${result.duplicateRecords} duplicates skipped).`);
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : 'Unable to import the attendance export.'
      );
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleLoadSampleData = () => {
    if (!import.meta.env.DEV) return;
    setIsImporting(true);
    setImportError(null);
    try {
      if (employees.length === 0) throw new Error('Employee records must load before sample punches can be reconciled.');
      const result = attendanceImportService.importContent(
        SAMPLE_BIOMETRIC_EXPORT_CSV,
        'citadel_zkteco_october_export.csv',
        employees
      );
      setImportResult(result);
      setSummaries(result.summaries);
      setUnmatched(result.unmatchedDeviceIds);
      setStoredPunchCount(result.storedPunchCount);
      setLastImportedAt(result.importedAt);
      setLastFileName(result.fileName);
      setDateFilter('all');
      showToast(`Sample biometric export imported: ${result.matchedRecords} punches matched.`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import sample export.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleClearData = () => {
    attendanceImportService.clear();
    setUnmatched([]);
    setStoredPunchCount(0);
    setLastImportedAt(null);
    setLastFileName(null);
    setImportResult(null);
    void loadAttendancePage(null, false);
    showToast('Stored biometric punches cleared.');
  };

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) handleImportFile(file);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) handleImportFile(file);
  };

  const availableDates = useMemo(() => {
    const combined = new Set<string>([
      ...serverAvailableDates,
      ...summaries.map((summary) => summary.date),
    ]);
    return Array.from(combined).filter(Boolean).sort().reverse();
  }, [serverAvailableDates, summaries]);

  const visibleSummaries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summaries.filter((summary) => {
      if (dateFilter !== 'all' && summary.date !== dateFilter) return false;
      if (q) {
        return (
          summary.employeeName.toLowerCase().includes(q) ||
          summary.employeeStaffId.toLowerCase().includes(q) ||
          summary.departmentName.toLowerCase().includes(q) ||
          summary.entityName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [summaries, dateFilter, searchQuery]);

  return (
    <div className="space-y-6 font-sans animate-fade-in text-slate-900">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-20 right-6 z-50 bg-[#0B1F3A] text-white px-4 py-2.5 rounded-xl shadow-lg border border-slate-700 flex items-center gap-2 text-xs font-bold animate-fade-in">
          <CheckCircle2 className="w-4 h-4 text-white" />
          <span>{toastMessage}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Clock className="w-5 h-5 sm:w-6 sm:h-6 text-[#174EA6] shrink-0" />
            <span>Attendance &amp; Biometric Imports</span>
          </h1>
          <p className="text-xs text-slate-500 font-medium mt-0.5">
            Daily attendance summaries generated from biometric device exports, web clock-in, and shift
            schedules across all locations.
          </p>
        </div>

        {normalizeRole(currentRole) !== 'VIEWER' && (
          <div className="flex items-center gap-2 self-start sm:self-auto">
            {activeSelfSessionId ? (
              <button
                type="button"
                data-testid="web-clock-out-btn"
                disabled={clockBusy}
                onClick={async () => {
                  setClockBusy(true);
                  try {
                    await attendanceRepository.recordClockOut(activeSelfSessionId);
                    setActiveSelfSessionId(null);
                    await loadAttendancePage(null, false);
                    showToast('Clocked out successfully.');
                  } catch (err: any) {
                    showToast(err?.message || 'Unable to clock out.');
                  } finally {
                    setClockBusy(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-2 shadow-xs disabled:opacity-60 cursor-pointer"
              >
                {clockBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clock className="w-3.5 h-3.5" />}
                <span>Web Clock Out</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="web-clock-in-btn"
                disabled={clockBusy}
                onClick={async () => {
                  setClockBusy(true);
                  try {
                    const selfEmp = employees.find(
                      (e) =>
                        String(e.id) === String(currentUser.employeeId || currentUser.id) ||
                        (currentUser.staffId && e.staffId === currentUser.staffId)
                    );
                    const created = await attendanceRepository.recordClockIn(
                      String(selfEmp?.id || currentUser.employeeId || currentUser.id),
                      selfEmp?.fullName || currentUser.name,
                      selfEmp?.staffId || currentUser.staffId || String(currentUser.id),
                      selfEmp?.entityName || currentUser.entityName || 'CGCC',
                      selfEmp?.departmentName || currentUser.departmentName || 'General'
                    );
                    if (created?.id) setActiveSelfSessionId(String(created.id));
                    await loadAttendancePage(null, false);
                    showToast('Clocked in successfully.');
                  } catch (err: any) {
                    showToast(err?.message || 'Unable to clock in.');
                  } finally {
                    setClockBusy(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 shadow-xs disabled:opacity-60 cursor-pointer"
              >
                {clockBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clock className="w-3.5 h-3.5" />}
                <span>Web Clock In</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* View Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-3 overflow-x-auto no-scrollbar" role="tablist">
        <button
          role="tab"
          aria-selected={activeTab === 'daily_summary'}
          onClick={() => setActiveTab('daily_summary')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 min-h-[40px] shrink-0 cursor-pointer ${
            activeTab === 'daily_summary'
              ? 'bg-[#174EA6] text-white shadow-xs border border-[#174EA6]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Fingerprint className={`w-4 h-4 ${activeTab === 'daily_summary' ? 'text-white' : 'text-slate-500'}`} />
          <span>Import &amp; Daily Summary</span>
        </button>

        <button
          role="tab"
          aria-selected={activeTab === 'schedules'}
          onClick={() => setActiveTab('schedules')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 min-h-[40px] shrink-0 cursor-pointer ${
            activeTab === 'schedules'
              ? 'bg-[#174EA6] text-white shadow-xs border border-[#174EA6]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Building className={`w-4 h-4 ${activeTab === 'schedules' ? 'text-white' : 'text-slate-500'}`} />
          <span>Shift Schedules &amp; Policies</span>
        </button>

        <button
          role="tab"
          aria-selected={activeTab === 'overtime'}
          onClick={() => setActiveTab('overtime')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 min-h-[40px] shrink-0 cursor-pointer ${
            activeTab === 'overtime'
              ? 'bg-[#174EA6] text-white shadow-xs border border-[#174EA6]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Clock className={`w-4 h-4 ${activeTab === 'overtime' ? 'text-white' : 'text-slate-500'}`} />
          <span>Overtime ({overtimes.length})</span>
        </button>

        <button
          role="tab"
          aria-selected={activeTab === 'timesheets'}
          onClick={() => setActiveTab('timesheets')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 min-h-[40px] shrink-0 cursor-pointer ${
            activeTab === 'timesheets'
              ? 'bg-[#174EA6] text-white shadow-xs border border-[#174EA6]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Clock className={`w-4 h-4 ${activeTab === 'timesheets' ? 'text-white' : 'text-slate-500'}`} />
          <span>Weekly Timesheets</span>
        </button>
      </div>

      {activeTab === 'daily_summary' ? (
        <div className="space-y-5">
          {/* Biometric Import Panel */}
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="p-5 bg-[#0B1F3A] text-white">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/20 flex items-center justify-center shrink-0">
                    <CitadelLogo variant="mark" colorMode="dark" className="h-5" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold tracking-tight text-white">
                      Biometric Attendance Import
                    </h2>
                    <p className="text-[11px] text-slate-300 font-medium mt-0.5 max-w-2xl">
                      Upload the export from the biometric device software. A single upload
                      refreshes the whole daily summary and never duplicates an overlapping
                      record.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-auto">
                  <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-white/15 text-slate-200 border border-white/15">
                    ZKTeco / CSV / TSV / DAT
                  </span>
                </div>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {canImport ? (
                <div
                  onDragOver={(event) => {
                    event.preventDefault();
                    setIsDragOver(true);
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`rounded-xl border-2 border-dashed p-6 text-center transition cursor-pointer ${
                    isDragOver
                      ? 'border-[#174EA6] bg-blue-50/60 scale-[1.01]'
                      : 'border-slate-300 bg-slate-50/70 hover:border-[#174EA6] hover:bg-blue-50/20'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.tsv,.txt,.dat,.log,text/csv,text/tab-separated-values,text/plain"
                    className="sr-only"
                    data-testid="attendance-import-input"
                    onChange={handleFileInputChange}
                  />
                  <FileSpreadsheet className="w-8 h-8 mx-auto text-[#174EA6]" />
                  <p className="text-xs font-black text-slate-900 mt-2.5">
                    Drop the biometric export here or click to browse
                  </p>
                  <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                    CSV, TSV, TXT, DAT or LOG &middot; staff ID / device ID, timestamp and optional punch direction
                  </p>

                  {/* Primary Action Buttons */}
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      id="attendance-import-btn"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isImporting}
                      className="px-4 py-2.5 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white border border-[#174EA6] font-black text-xs transition inline-flex items-center gap-2 shadow-xs active:scale-[0.98] disabled:opacity-60 cursor-pointer"
                    >
                      {isImporting ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Upload className="w-4 h-4 stroke-[2.5]" />
                      )}
                      <span>{isImporting ? 'Importing export...' : 'Choose export file'}</span>
                    </button>

                    {import.meta.env.DEV && <button
                      type="button"
                      onClick={handleLoadSampleData}
                      disabled={isImporting}
                      className="px-3.5 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 font-bold text-xs transition inline-flex items-center gap-2 shadow-2xs active:scale-[0.98] cursor-pointer"
                      title="Load built-in ZKTeco biometric punches for demonstration"
                    >
                      <Fingerprint className="w-4 h-4 text-[#174EA6]" />
                      <span>Load Sample Biometric Data</span>
                    </button>}

                    {import.meta.env.DEV && <button
                      type="button"
                      onClick={downloadSampleBiometricCsv}
                      className="px-3.5 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-semibold text-xs transition inline-flex items-center gap-1.5 shadow-2xs active:scale-[0.98] cursor-pointer"
                      title="Download sample .csv export to test custom file upload"
                    >
                      <Download className="w-3.5 h-3.5 text-slate-500" />
                      <span>Download Sample CSV</span>
                    </button>}

                    {storedPunchCount > 0 && (
                      <button
                        type="button"
                        onClick={handleClearData}
                        className="px-3 py-2.5 rounded-xl text-rose-600 hover:text-rose-800 hover:bg-rose-50 border border-transparent font-semibold text-xs transition inline-flex items-center gap-1.5 cursor-pointer"
                        title="Clear stored punches to test an empty import"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Clear Punches</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex items-start gap-2.5">
                  <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                  <p className="text-xs text-slate-600 font-medium">
                    Attendance exports are imported by People &amp; Culture administrators.
                    The daily summary below is read-only.
                  </p>
                </div>
              )}

              <div className="flex items-start gap-2 text-[11px] text-slate-500 font-medium">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#174EA6]" />
                <p>
                  Current assumptions: 4-digit zero-padded device IDs, local device
                  timestamps, and optional punch direction. Adjust the parser and matcher
                  modules when the real export format is confirmed.
                </p>
              </div>

              {importError && (
                <div className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {importResult && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="rounded-xl border border-slate-200 bg-white p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                          Records read
                        </span>
                        <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400" />
                      </div>
                      <p className="text-lg font-black text-slate-900 mt-1">
                        {importResult.totalRecords}
                      </p>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700">
                          Matched
                        </span>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      </div>
                      <p className="text-lg font-black text-emerald-800 mt-1">
                        {importResult.matchedRecords}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                          Duplicates skipped
                        </span>
                        <Database className="w-3.5 h-3.5 text-slate-400" />
                      </div>
                      <p className="text-lg font-black text-slate-900 mt-1">
                        {importResult.duplicateRecords}
                      </p>
                    </div>
                    <div
                      className={`rounded-xl border p-3 ${
                        importResult.unmatchedDeviceIds.length > 0
                          ? 'border-amber-300 bg-amber-50/70'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                          Unmatched IDs
                        </span>
                        <AlertTriangle
                          className={`w-3.5 h-3.5 ${
                            importResult.unmatchedDeviceIds.length > 0
                              ? 'text-amber-600'
                              : 'text-slate-400'
                          }`}
                        />
                      </div>
                      <p className="text-lg font-black text-slate-900 mt-1">
                        {importResult.unmatchedDeviceIds.length}
                      </p>
                    </div>
                  </div>

                  {importResult.skippedRows.length > 0 && (
                    <div className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs">
                      <div className="flex items-center gap-2 font-bold">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          {importResult.skippedRows.length} row
                          {importResult.skippedRows.length === 1 ? '' : 's'} could not be read
                        </span>
                      </div>
                      <ul className="mt-1.5 space-y-1 pl-6 list-disc text-[11px] font-medium">
                        {importResult.skippedRows.slice(0, 4).map((row) => (
                          <li key={`${row.line}-${row.reason}`}>
                            Line {row.line}: {row.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-slate-400" />
                  {storedPunchCount} stored punch{storedPunchCount === 1 ? '' : 'es'}
                </span>
                {lastFileName && <span>Last file: {lastFileName}</span>}
                {lastImportedAt && (
                  <span>Last import: {new Date(lastImportedAt).toLocaleString()}</span>
                )}
              </div>
            </div>
          </div>

          {/* Daily Summary Table */}
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
              <div>
                <h3 className="text-xs font-black text-slate-700 uppercase tracking-wider flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-[#174EA6]" />
                  <span>Daily Attendance Summary</span>
                </h3>
                <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                  First punch of each date is the clock-in; last punch is the clock-out.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search staff, ID, or department..."
                    aria-label="Search attendance logs"
                    data-testid="attendance-search-input"
                    className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#174EA6] w-52 sm:w-60"
                  />
                </div>
                <label htmlFor="attendance-date-filter" className="text-[11px] font-bold text-slate-500">
                  Date
                </label>
                <select
                  id="attendance-date-filter"
                  value={dateFilter}
                  onChange={(event) => setDateFilter(event.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 focus:outline-none focus:border-[#174EA6] cursor-pointer"
                >
                  <option value="all">All dates</option>
                  {availableDates.map((date) => (
                    <option key={date} value={date}>
                      {formatDateLabel(date)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {attError && (
              <div
                data-testid="attendance-load-error"
                className="m-4 p-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-center justify-between gap-3"
              >
                <span className="flex items-center gap-2 font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>{attError}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void loadAttendancePage(attNextCursor && visibleSummaries.length > 0 ? attNextCursor : null, attNextCursor !== null && visibleSummaries.length > 0)}
                  className="px-3 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100 cursor-pointer shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {attLoading && visibleSummaries.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#174EA6]" />
                <span>Loading daily attendance records...</span>
              </div>
            ) : visibleSummaries.length === 0 ? (
              <div className="p-8 text-center">
                <Fingerprint className="w-8 h-8 mx-auto text-slate-300" />
                <p className="text-xs font-bold text-slate-700 mt-2">
                  No daily attendance records yet
                </p>
                <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                  {canImport
                    ? 'Upload a biometric export to generate the first summary.'
                    : 'Biometric attendance imports will appear here once uploaded.'}
                </p>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto custom-scrollbar">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50/90 border-b border-slate-200/80 text-slate-500 font-black uppercase tracking-wider text-[11px]">
                      <tr>
                        <th className="py-3.5 px-4 whitespace-nowrap">Staff Member</th>
                        <th className="py-3.5 px-4 whitespace-nowrap">Date</th>
                        <th className="py-3.5 px-4 whitespace-nowrap">Clock In</th>
                        <th className="py-3.5 px-4 whitespace-nowrap">Clock Out</th>
                        <th className="py-3.5 px-4 whitespace-nowrap">Punches</th>
                        <th className="py-3.5 px-4 whitespace-nowrap">Status</th>
                        <th className="py-3.5 px-4 whitespace-nowrap">Entity &amp; Department</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleSummaries.map((summary) => (
                        <tr key={summary.id} className="hover:bg-slate-50/80 transition">
                          <td className="py-3 px-4">
                            <p className="font-bold text-slate-900">{summary.employeeName}</p>
                            <span className="text-[11px] text-slate-500 font-mono font-medium">
                              {summary.employeeStaffId}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-semibold text-slate-800 whitespace-nowrap">
                            {formatDateLabel(summary.date)}
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-emerald-700 whitespace-nowrap">
                            {summary.clockInTime}
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-slate-800 whitespace-nowrap">
                            {summary.clockOutTime}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <Badge variant={summary.punchCount > 1 ? 'success' : 'warning'}>
                              {summary.punchCount} punch{summary.punchCount === 1 ? '' : 'es'}
                            </Badge>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {(() => {
                              const statusMeta = classifyDailySummaryStatus(summary);
                              const badgeClasses =
                                statusMeta.badgeTone === 'emerald'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : statusMeta.badgeTone === 'amber'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : statusMeta.badgeTone === 'rose'
                                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                                  : statusMeta.badgeTone === 'blue'
                                  ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                                  : 'bg-slate-100 text-slate-700 border-slate-200';
                              return (
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${badgeClasses}`}
                                  title={`Shift ${statusMeta.evaluation.effectiveShiftStart}–${statusMeta.evaluation.effectiveShiftEnd} (Grace cutoff ${statusMeta.evaluation.graceCutoffTime})`}
                                >
                                  {statusMeta.label}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="py-3 px-4">
                            <p className="text-slate-800 font-semibold">{summary.entityName || '—'}</p>
                            <p className="text-[11px] text-slate-500 font-medium">
                              {summary.departmentName || '—'}
                            </p>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[11px] text-slate-500 font-medium tabular-nums">
                    Showing {visibleSummaries.length} loaded attendance record{visibleSummaries.length === 1 ? '' : 's'}
                  </span>
                  {attHasMore && attNextCursor !== null && (
                    <button
                      type="button"
                      disabled={attLoadingMore}
                      onClick={() => void loadAttendancePage(attNextCursor, true)}
                      data-testid="attendance-load-more-btn"
                      className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                    >
                      {attLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {attLoadingMore ? 'Loading...' : 'Load Older Attendance Records'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Unmatched Device IDs (HR / Admin Only) */}
          {canImport && unmatched.length > 0 && (
            <div className="bg-white rounded-2xl border border-amber-200 shadow-[0_2px_10px_rgba(15,23,42,0.03)] overflow-hidden">
              <div className="p-4 border-b border-amber-100 bg-amber-50/70 flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-black text-amber-950 uppercase tracking-wider flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700" />
                    <span>Flagged Device IDs</span>
                  </h3>
                  <p className="text-[11px] text-amber-900/80 font-medium mt-0.5">
                    These punches were kept but not counted in the daily summary until a
                    staff record is mapped.
                  </p>
                </div>
                <span className="text-[11px] font-black px-2.5 py-1 rounded-lg bg-amber-200 text-amber-950 border border-amber-300">
                  {unmatched.length} ID{unmatched.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left text-xs">
                  <thead className="bg-amber-50/40 border-b border-amber-100 text-amber-900 font-black uppercase tracking-wider text-[11px]">
                    <tr>
                      <th className="py-3 px-4 whitespace-nowrap">Device ID</th>
                      <th className="py-3 px-4 whitespace-nowrap">Reason</th>
                      <th className="py-3 px-4 whitespace-nowrap">Punches</th>
                      <th className="py-3 px-4 whitespace-nowrap">First Seen</th>
                      <th className="py-3 px-4 whitespace-nowrap">Last Seen</th>
                      <th className="py-3 px-4 whitespace-nowrap">Candidate Staff IDs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100/70">
                    {unmatched.map((record) => (
                      <tr key={`${record.deviceId}-${record.reason}`} className="hover:bg-amber-50/40 transition">
                        <td className="py-3 px-4 font-mono font-black text-amber-950 whitespace-nowrap">
                          {record.deviceId || '(blank)'}
                        </td>
                        <td className="py-3 px-4 font-semibold text-amber-900 whitespace-nowrap">
                          {unmatchedReasonLabel(record.reason)}
                        </td>
                        <td className="py-3 px-4 font-bold text-slate-800 whitespace-nowrap">
                          {record.occurrences}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                          {formatTimestampLabel(record.firstTimestamp)}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                          {formatTimestampLabel(record.lastTimestamp)}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600">
                          {record.candidateStaffIds.length > 0
                            ? record.candidateStaffIds.join(', ')
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : activeTab === 'schedules' ? (
        /* Sheet 7: Shift Schedules & Grace Period Policies */
        <div className="space-y-4">
          {/* Live Work Shifts & HRM Defaults (Ported from SalePro) */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                  Configured Work Shifts ({shifts.length})
                </h3>
                <p className="text-[11px] text-slate-600">
                  Assign shifts to employees to control late check-in cutoffs and grace minutes. Default org shift: {hrmSetting.checkin} – {hrmSetting.checkout}.
                </p>
              </div>
              {isHrOrAdmin && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs">
                    <span className="text-slate-500 font-semibold">Default In/Out:</span>
                    <input
                      type="time"
                      value={hrmSetting.checkin}
                      onChange={(e) => setHrmSetting((prev) => ({ ...prev, checkin: e.target.value }))}
                      className="border border-slate-200 rounded px-1.5 py-0.5 bg-white text-xs"
                    />
                    <input
                      type="time"
                      value={hrmSetting.checkout}
                      onChange={(e) => setHrmSetting((prev) => ({ ...prev, checkout: e.target.value }))}
                      className="border border-slate-200 rounded px-1.5 py-0.5 bg-white text-xs"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const saved = await hrmSettingRepository.save(hrmSetting);
                          setHrmSetting(saved);
                          showToast(`Saved default attendance window (${saved.checkin}–${saved.checkout}).`);
                        } catch (e: any) {
                          showToast(e?.message || 'Unable to save HRM settings.');
                        }
                      }}
                      className="px-2 py-1 rounded bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Save Default
                    </button>
                  </div>
                  <button
                    type="button"
                    data-testid="add-shift-btn"
                    onClick={() => {
                      setEditingShiftId(null);
                      setShiftName('');
                      setShiftStartInput(hrmSetting.checkin || '09:00');
                      setShiftEndInput(hrmSetting.checkout || '17:00');
                      setShiftGraceIn(10);
                      setShiftGraceOut(0);
                      setShiftModalOpen(true);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Shift</span>
                  </button>
                </div>
              )}
            </div>

            {shifts.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="py-2.5 px-3">Shift Name</th>
                      <th className="py-2.5 px-3">Start – End</th>
                      <th className="py-2.5 px-3">Hours</th>
                      <th className="py-2.5 px-3">Grace In / Out</th>
                      <th className="py-2.5 px-3">Assigned Staff</th>
                      {isHrOrAdmin && <th className="py-2.5 px-3 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shifts.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-bold text-slate-900">{s.name}</td>
                        <td className="py-2.5 px-3 font-mono">{s.startTime} – {s.endTime}</td>
                        <td className="py-2.5 px-3 font-mono">{s.totalHours}h</td>
                        <td className="py-2.5 px-3">{s.graceIn}m / {s.graceOut}m</td>
                        <td className="py-2.5 px-3">{s.employeesCount ?? 0}</td>
                        {isHrOrAdmin && (
                          <td className="py-2.5 px-3 text-right space-x-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingShiftId(s.id);
                                setShiftName(s.name);
                                setShiftStartInput(s.startTime);
                                setShiftEndInput(s.endTime);
                                setShiftGraceIn(s.graceIn);
                                setShiftGraceOut(s.graceOut);
                                setShiftModalOpen(true);
                              }}
                              className="text-[#174EA6] font-semibold hover:underline cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await shiftRepository.delete(s.id);
                                  setShifts((prev) => prev.filter((item) => item.id !== s.id));
                                  showToast(`Deactivated shift "${s.name}".`);
                                } catch (e: any) {
                                  showToast(e?.message || 'Unable to delete shift.');
                                }
                              }}
                              className="text-rose-600 font-semibold hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Institutional Grace Period Highlight Card */}
          <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl flex items-start gap-3">
            <Info className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-xs font-black text-amber-950 uppercase tracking-wider">
                Citadel 10-Minute Punctuality Grace Period Policy (Sheet 7 Mandate)
              </h3>
              <p className="text-xs text-amber-900 mt-0.5 leading-relaxed font-medium">
                All entities operate with an institutional <span className="font-black text-amber-950">10-minute grace period</span>. Employees clocking in after the threshold (e.g. 9:10 AM for regular shifts or 7:10 AM for Facilities) are flagged as <span className="font-bold text-amber-950">Late</span>. Biometric verification via ZKTeco SilkBio readers is mandatory upon entry and exit across all entities.
              </p>
            </div>
          </div>

          {/* Master Schedules Table */}
          <div className="bg-white rounded-xl border border-slate-300 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                  Institutional Reference Schedules Matrix
                </h3>
                <p className="text-[11px] text-slate-600">Standard operating shifts, early shifts, and special schedules from Workbook Sheet 7 (for custom shifts use Configured Work Shifts above)</p>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 bg-[#0B1F3A] text-white border border-slate-700 rounded-lg">
                5 Active Schedules
              </span>
            </div>

            {/* Desktop: horizontal table */}
            <div className="hidden lg:block overflow-x-auto custom-scrollbar">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B1F3A] text-white uppercase tracking-wider text-xs font-bold">
                  <tr>
                    <th className="py-3.5 px-4 whitespace-nowrap">Entity / Operational Unit</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Shift Timings</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Hours / Day</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Biometric Capture</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Grace Window</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Late Threshold</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Operational &amp; Event Rules</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {CITADEL_ATTENDANCE_SCHEDULES.map((sched) => (
                    <tr key={sched.id} className="hover:bg-slate-50 transition">
                      <td className="py-3.5 px-4 font-black text-black">
                        <div className="flex items-center gap-2">
                          <Building className="w-4 h-4 text-[#174EA6]" />
                          <span>{sched.entityOrUnit}</span>
                        </div>
                        <span className="text-[10px] text-slate-500 font-semibold block ml-6">
                          Category: {sched.category}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`font-black px-2 py-0.5 rounded text-xs ${
                          sched.shiftStart === '7:00 AM'
                            ? 'bg-amber-100 text-amber-900 border border-amber-300'
                            : 'bg-slate-100 text-black'
                        }`}>
                          {sched.shiftStart} – {sched.shiftEnd}
                        </span>
                        {sched.shiftStart === '7:00 AM' && (
                          <span className="text-[10px] text-amber-800 font-bold block mt-0.5">
                            Early Operational Shift
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-black">
                        {sched.hoursPerDay} Hours
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>YES (Mandatory)</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-bold text-black">
                        {sched.gracePeriodMinutes} Minutes
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="font-mono font-black text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                          After {sched.lateThreshold}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-800 text-[11px] leading-relaxed max-w-xs">
                        {sched.specialRules}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile: stacked cards */}
            <div className="lg:hidden divide-y divide-slate-200 space-y-2">
              {CITADEL_ATTENDANCE_SCHEDULES.map((sched) => (
                <div key={sched.id} className="p-3 space-y-2 hover:bg-slate-50/60 rounded-lg transition border border-transparent hover:border-slate-200">
                  <div className="flex items-center gap-2 text-xs font-black text-black">
                    <Building className="w-3.5 h-3.5 text-[#174EA6]" />
                    <span>{sched.entityOrUnit}</span>
                  </div>
                  <div className="text-[10px] text-slate-500 font-semibold">
                    Category: {sched.category}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-xs">
                    <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                      <span className="block text-[10px] text-slate-500 font-semibold mb-0.5">
                        Shift Timings
                      </span>
                      <span className={`font-black block ${
                        sched.shiftStart === '7:00 AM'
                          ? 'text-amber-900'
                          : 'text-black'
                      }`}>
                        {sched.shiftStart} – {sched.shiftEnd}
                      </span>
                      {sched.shiftStart === '7:00 AM' && (
                        <span className="text-[10px] text-amber-800 font-bold mt-0.5">
                          Early Operational Shift
                        </span>
                      )}
                    </div>
                    <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200 flex flex-col justify-between">
                      <span className="block text-[10px] text-slate-500 font-semibold">
                        Hours / Day
                      </span>
                      <span className="font-black text-black">
                        {sched.hoursPerDay} Hours
                      </span>
                    </div>
                    <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200 flex flex-col justify-between">
                      <span className="block text-[10px] text-slate-500 font-semibold">
                        Biometric Capture
                      </span>
                      <span className="inline-flex items-center gap-1 font-black text-emerald-800">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>YES (Mandatory)</span>
                      </span>
                    </div>
                    <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200 flex flex-col justify-between">
                      <span className="block text-[10px] text-slate-500 font-semibold">
                        Grace Window
                      </span>
                      <span className="font-black text-black">
                        {sched.gracePeriodMinutes} Minutes
                      </span>
                    </div>
                    <div className="px-2 py-1 rounded bg-slate-50 border border-slate-200">
                      <span className="block text-[10px] text-slate-500 font-semibold">
                        Late Threshold
                      </span>
                      <span className="font-mono font-black text-rose-700 block">
                        After {sched.lateThreshold}
                      </span>
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded bg-slate-50 border border-slate-200">
                    <span className="block text-[10px] text-slate-500 font-semibold mb-1">
                      Operational &amp; Event Rules
                    </span>
                    <span className="text-[11px] text-slate-800 leading-relaxed">
                      {sched.specialRules}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Interactive Sheet 8 Shift & Grace-Period Rule Evaluator */}
            <div
              data-testid="attendance-rule-evaluator"
              className="mt-6 pt-5 border-t border-slate-200 space-y-4"
            >
              <div>
                <h4 className="text-sm font-bold text-slate-900">
                  Live Shift &amp; 10-Minute Grace-Period Calculator (Workbook Sheet 8)
                </h4>
                <p className="text-xs text-slate-600 mt-0.5">
                  Evaluate clock-in/clock-out punches against each entity or unit schedule, biometric requirement, and CSOG event-day overrides.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Entity / Operational Unit</label>
                  <select
                    value={evalUnit}
                    onChange={(e) => setEvalUnit(e.target.value)}
                    data-testid="eval-unit-select"
                    className="w-full p-2 rounded-lg border border-slate-200 bg-white font-medium text-slate-900"
                  >
                    <option value="CGCC">CGCC (9:00 AM – 4:00 PM)</option>
                    <option value="Facilities">Facilities (7:00 AM – 4:00 PM)</option>
                    <option value="Citadel Workstation">Citadel Workstation (9:00 AM – 4:00 PM)</option>
                    <option value="Asabi Aladire">Asabi Aladire (9:00 AM – 4:00 PM)</option>
                    <option value="Citadel School of Government">Citadel School of Government (Event-Day Eligible)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Clock-In Time</label>
                  <input
                    type="time"
                    value={evalClockIn}
                    onChange={(e) => setEvalClockIn(e.target.value)}
                    data-testid="eval-clock-in"
                    className="w-full p-2 rounded-lg border border-slate-200 bg-white font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Clock-Out Time</label>
                  <input
                    type="time"
                    value={evalClockOut}
                    onChange={(e) => setEvalClockOut(e.target.value)}
                    data-testid="eval-clock-out"
                    className="w-full p-2 rounded-lg border border-slate-200 bg-white font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Verification Source</label>
                  <select
                    value={evalSource}
                    onChange={(e) => setEvalSource(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-200 bg-white font-medium text-slate-900"
                  >
                    <option value="Biometric_ZKTeco">Biometric Terminal (Compliant)</option>
                    <option value="Web_SelfService">Web Self-Service (Flags Non-Biometric)</option>
                  </select>
                </div>
              </div>

              {evalUnit === 'Citadel School of Government' && (
                <div className="flex flex-wrap items-center gap-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs">
                  <label className="inline-flex items-center gap-2 font-semibold text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={evalEventDay}
                      onChange={(e) => setEvalEventDay(e.target.checked)}
                      data-testid="eval-csog-event-toggle"
                    />
                    <span>CSOG Special Event Day Schedule Override</span>
                  </label>
                  {evalEventDay && (
                    <div className="flex items-center gap-2">
                      <input
                        type="time"
                        value={evalEventStart}
                        onChange={(e) => setEvalEventStart(e.target.value)}
                        className="px-2 py-1 rounded border border-amber-300 bg-white font-mono"
                      />
                      <span>to</span>
                      <input
                        type="time"
                        value={evalEventEnd}
                        onChange={(e) => setEvalEventEnd(e.target.value)}
                        className="px-2 py-1 rounded border border-amber-300 bg-white font-mono"
                      />
                    </div>
                  )}
                </div>
              )}

              <div
                data-testid="attendance-eval-result"
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-4">
                  <div>
                    <span className="block text-[10px] uppercase font-bold text-slate-500">Status</span>
                    <span
                      className={`font-bold text-sm ${
                        shiftEvaluation.status === 'Present'
                          ? 'text-emerald-700'
                          : shiftEvaluation.status === 'Late'
                            ? 'text-rose-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {shiftEvaluation.status}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase font-bold text-slate-500">Active Shift</span>
                    <span className="font-mono font-bold text-slate-900">
                      {shiftEvaluation.effectiveShiftStart} – {shiftEvaluation.effectiveShiftEnd}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase font-bold text-slate-500">Grace Cutoff (+10m)</span>
                    <span className="font-mono font-bold text-slate-900">{shiftEvaluation.graceCutoffTime}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase font-bold text-slate-500">Late / Early / OT</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {shiftEvaluation.lateMinutes}m late · {shiftEvaluation.earlyDepartureMinutes}m early · {shiftEvaluation.overtimeMinutes}m OT
                    </span>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-lg font-semibold ${
                    shiftEvaluation.biometricCompliant
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {shiftEvaluation.biometricCompliant ? 'Biometric Verified' : 'Biometric Policy Warning'}
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : activeTab === 'overtime' ? (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Overtime Tracking &amp; Payroll Accrual</h3>
                <p className="text-xs text-slate-500">
                  Log overtime hours and hourly rates. Approved overtime automatically accrues into monthly payroll runs.
                </p>
              </div>
              <span className="text-xs font-bold px-3 py-1.5 bg-slate-100 text-slate-800 rounded-xl">
                {overtimes.length} Record{overtimes.length === 1 ? '' : 's'}
              </span>
            </div>

            {normalizeRole(currentRole) !== 'VIEWER' && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!otEmployeeId) return;
                  setOtSaving(true);
                  try {
                    const created = await overtimeRepository.create({
                      employeeId: otEmployeeId,
                      date: otDate,
                      hours: Number(otHours),
                      rate: Number(otRate),
                      currency: otCurrency,
                      notes: otNotes.trim() || undefined,
                    });
                    setOvertimes((prev) => [created, ...prev]);
                    setOtNotes('');
                    showToast(`Logged ${created.hours}h overtime (${created.currency || otCurrency} ${created.amount.toLocaleString()}).`);
                  } catch (err: any) {
                    showToast(err?.message || 'Unable to log overtime.');
                  } finally {
                    setOtSaving(false);
                  }
                }}
                className="grid grid-cols-1 sm:grid-cols-6 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs items-end"
              >
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Employee *</label>
                  <select
                    required
                    value={otEmployeeId}
                    onChange={(e) => setOtEmployeeId(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                  >
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.fullName} ({emp.staffId})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={otDate}
                    onChange={(e) => setOtDate(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Hours *</label>
                  <input
                    type="number"
                    step="0.25"
                    min="0.25"
                    max="24"
                    required
                    value={otHours}
                    onChange={(e) => setOtHours(Number(e.target.value))}
                    className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Rate ({otCurrency}/hr) *</label>
                  <div className="flex gap-1">
                    <select
                      aria-label="Overtime Currency"
                      value={otCurrency}
                      onChange={(e) => setOtCurrency(e.target.value)}
                      className="p-2 rounded-lg border border-slate-300 bg-white font-semibold"
                    >
                      <option value="NGN">NGN</option>
                      <option value="USD">USD</option>
                      <option value="GBP">GBP</option>
                      <option value="EUR">EUR</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={otRate}
                      onChange={(e) => setOtRate(Number(e.target.value))}
                      className="w-full p-2 rounded-lg border border-slate-300 bg-white"
                    />
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-bold text-slate-600 mb-1">
                    Total: {otCurrency} {(Number(otHours || 0) * Number(otRate || 0)).toLocaleString()}
                  </div>
                  <button
                    type="submit"
                    disabled={otSaving}
                    data-testid="submit-overtime-btn"
                    className="w-full px-3 py-2 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-bold cursor-pointer disabled:opacity-50"
                  >
                    {otSaving ? 'Saving...' : 'Log Overtime'}
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[10px] font-bold">
                  <tr>
                    <th className="py-2.5 px-3">Employee</th>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Hours</th>
                    <th className="py-2.5 px-3">Rate</th>
                    <th className="py-2.5 px-3">Amount</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overtimes.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        No overtime records logged yet.
                      </td>
                    </tr>
                  ) : (
                    overtimes.map((ot) => {
                      const isSelf = String(ot.employeeId) === String(currentUser.employeeId || currentUser.id);
                      const canReview = ot.status === 'pending' && canApproveTimesheets && !isSelf;
                      return (
                        <tr key={ot.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 font-semibold text-slate-900">{ot.employeeName || ot.employeeStaffId}</td>
                          <td className="py-2.5 px-3 font-mono">{ot.date}</td>
                          <td className="py-2.5 px-3 font-mono">{ot.hours}h</td>
                          <td className="py-2.5 px-3 font-mono">₦{Number(ot.rate).toLocaleString()}</td>
                          <td className="py-2.5 px-3 font-bold text-slate-900">₦{Number(ot.amount).toLocaleString()}</td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                ot.status === 'approved'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : ot.status === 'rejected'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {ot.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right space-x-2">
                            {canReview && (
                              <>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const updated = await overtimeRepository.update(ot.id, { status: 'approved' });
                                      setOvertimes((prev) => prev.map((x) => (x.id === ot.id ? updated : x)));
                                      showToast('Overtime approved.');
                                    } catch (err: any) {
                                      showToast(err?.message || 'Unable to approve overtime.');
                                    }
                                  }}
                                  className="text-emerald-700 font-semibold hover:underline cursor-pointer"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const updated = await overtimeRepository.update(ot.id, { status: 'rejected' });
                                      setOvertimes((prev) => prev.map((x) => (x.id === ot.id ? updated : x)));
                                      showToast('Overtime rejected.');
                                    } catch (err: any) {
                                      showToast(err?.message || 'Unable to reject overtime.');
                                    }
                                  }}
                                  className="text-rose-600 font-semibold hover:underline cursor-pointer"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {(isHrOrAdmin || (isSelf && ot.status === 'pending')) && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await overtimeRepository.delete(ot.id);
                                    setOvertimes((prev) => prev.filter((x) => x.id !== ot.id));
                                    showToast('Overtime record deleted.');
                                  } catch (err: any) {
                                    showToast(err?.message || 'Unable to delete overtime.');
                                  }
                                }}
                                className="text-slate-500 hover:text-rose-600 font-semibold hover:underline cursor-pointer"
                              >
                                Delete
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#174EA6]" />
                <span>Weekly Employee Timesheets</span>
              </h3>
              <p className="text-xs text-slate-500 font-medium mt-0.5">
                Track project activities, weekly work hours, and supervisory approval logs.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold px-3 py-1.5 bg-slate-100 text-slate-800 rounded-xl">
                {timesheets.length} Timesheets Logged
              </span>
              {currentRole !== 'VIEWER' && (
                <button
                  type="button"
                  data-testid="open-timesheet-modal-btn"
                  onClick={() => setIsTimesheetModalOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Submit Weekly Timesheet</span>
                </button>
              )}
            </div>
          </div>

          {tsError && (
            <div
              data-testid="timesheets-load-error"
              className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-center justify-between gap-3"
            >
              <span className="flex items-center gap-2 font-medium">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{tsError}</span>
              </span>
              <button
                type="button"
                onClick={() => void loadTimesheetsPage(null, false)}
                className="px-3 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100 cursor-pointer shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          <div className="space-y-3">
            {tsLoading && timesheets.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-xs flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#174EA6]" />
                <span>Loading weekly timesheets...</span>
              </div>
            ) : timesheets.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-xs">
                No timesheets recorded yet. Weekly timesheets submitted by staff will appear here for review.
              </div>
            ) : (
              timesheets.map((ts) => {
                const actorId = String(currentUser.employeeId || currentUser.id || '');
                const isOwnTimesheet =
                  (actorId && String(ts.employeeId) === actorId) ||
                  String(ts.employeeId) === String(resolvedTimesheetEmployeeId) ||
                  Boolean(currentUser.staffId && ts.employeeStaffId === currentUser.staffId);
                return (
                <div key={ts.id} className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 text-sm">{ts.employeeName || `Employee #${ts.employeeId}`}</span>
                        {ts.employeeStaffId && (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                            {ts.employeeStaffId}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Period: <span className="font-medium text-slate-700">{ts.periodStart} to {ts.periodEnd}</span> • Total Hours: <span className="font-bold text-slate-900">{ts.totalHours} hrs</span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={ts.status === 'APPROVED' ? 'success' : ts.status === 'SUBMITTED' ? 'info' : ts.status === 'REJECTED' ? 'danger' : 'warning'}>
                        {ts.status}
                      </Badge>
                      {isOwnTimesheet && ts.status === 'DRAFT' && currentRole !== 'VIEWER' && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await timesheetRepository.submitTimesheet(ts.id);
                              showToast(`Timesheet #${ts.id} submitted for review.`);
                              await loadTimesheetsPage(null, false);
                            } catch (e: any) {
                              showToast(e.message || 'Submission failed');
                            }
                          }}
                          className="px-2.5 py-1 text-xs font-bold rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white transition cursor-pointer ml-2"
                        >
                          Submit
                        </button>
                      )}
                      {canApproveTimesheets && !isOwnTimesheet && ts.status === 'SUBMITTED' && (
                        <div className="flex items-center gap-1.5 ml-2">
                          <button
                            onClick={async () => {
                              try {
                                await timesheetRepository.approveTimesheet(ts.id);
                                showToast(`Timesheet #${ts.id} approved successfully.`);
                                await loadTimesheetsPage(null, false);
                              } catch (e: any) {
                                showToast(e.message || 'Approval failed');
                              }
                            }}
                            className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            onClick={async () => {
                              try {
                                await timesheetRepository.rejectTimesheet(ts.id, 'Hours require revision');
                                showToast(`Timesheet #${ts.id} rejected.`);
                                await loadTimesheetsPage(null, false);
                              } catch (e: any) {
                                showToast(e.message || 'Rejection failed');
                              }
                            }}
                            className="px-2.5 py-1 text-xs font-bold rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {ts.items && ts.items.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="text-slate-400 font-semibold border-b border-slate-100">
                            <th className="pb-2">Date</th>
                            <th className="pb-2">Activity</th>
                            <th className="pb-2 text-right">Hours</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50 text-slate-700">
                          {ts.items.map((item, idx) => (
                            <tr key={idx} className="hover:bg-slate-50/50">
                              <td className="py-2 font-mono text-[11px]">{item.date}</td>
                              <td className="py-2 font-medium text-slate-800">{item.activityName}</td>
                              <td className="py-2 text-right font-mono font-bold text-slate-900">{item.durationHours}h</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
                );
              })
            )}

            {tsHasMore && tsNextCursor !== null && (
              <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex items-center justify-between gap-3 shadow-xs">
                <span className="text-[11px] text-slate-500 font-medium tabular-nums">
                  Showing {timesheets.length} loaded timesheet{timesheets.length === 1 ? '' : 's'}
                </span>
                <button
                  type="button"
                  disabled={tsLoadingMore}
                  onClick={() => void loadTimesheetsPage(tsNextCursor, true)}
                  data-testid="timesheets-load-more-btn"
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                >
                  {tsLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {tsLoadingMore ? 'Loading...' : 'Load More Timesheets'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {isTimesheetModalOpen && currentRole !== 'VIEWER' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in"
          data-testid="weekly-timesheet-modal"
        >
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-[#0B1F3A] text-white px-5 py-4 flex items-center justify-between border-b border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-blue-300" />
                  <span>Weekly Timesheet Activity Log</span>
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Itemize daily project activities and work hours for supervisory review.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsTimesheetModalOpen(false)}
                className="text-slate-300 hover:text-white p-1 rounded-lg hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Week Start Date</label>
                  <input
                    type="date"
                    value={tsPeriodStart}
                    onChange={(e) => setTsPeriodStart(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Week End Date</label>
                  <input
                    type="date"
                    value={tsPeriodEnd}
                    min={tsPeriodStart}
                    onChange={(e) => setTsPeriodEnd(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-mono text-slate-900"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Daily Activity Breakdown</span>
                  <button
                    type="button"
                    data-testid="add-timesheet-row-btn"
                    onClick={() =>
                      setTsRows((prev) => [
                        ...prev,
                        {
                          date: tsPeriodStart,
                          activityName: '',
                          durationHours: 8,
                        },
                      ])
                    }
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Activity Row</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {tsRows.map((row, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 items-center"
                    >
                      <div className="sm:col-span-3">
                        <input
                          type="date"
                          value={row.date}
                          min={tsPeriodStart}
                          max={tsPeriodEnd}
                          onChange={(e) =>
                            setTsRows((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, date: e.target.value } : item))
                            )
                          }
                          className="w-full p-2 rounded-lg border border-slate-200 bg-white font-mono text-[11px]"
                        />
                      </div>
                      <div className="sm:col-span-6">
                        <input
                          type="text"
                          placeholder="Describe project deliverable or operational task..."
                          value={row.activityName}
                          onChange={(e) =>
                            setTsRows((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, activityName: e.target.value } : item
                              )
                            )
                          }
                          className="w-full p-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <input
                          type="number"
                          min={0.5}
                          max={24}
                          step={0.5}
                          value={row.durationHours}
                          onChange={(e) =>
                            setTsRows((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, durationHours: Math.max(0.5, Number(e.target.value) || 0.5) }
                                  : item
                              )
                            )
                          }
                          className="w-full p-2 rounded-lg border border-slate-200 bg-white font-mono font-bold text-right"
                        />
                      </div>
                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={tsRows.length <= 1}
                          onClick={() => setTsRows((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30 cursor-pointer"
                          title="Remove row"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-between">
                <span className="font-bold text-slate-600">Total Weekly Logged Hours</span>
                <span className="text-sm font-black font-mono text-[#0B1F3A]">
                  {tsRows.reduce((sum, r) => sum + (Number(r.durationHours) || 0), 0)} hrs
                </span>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsTimesheetModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={tsSubmitting}
                onClick={async () => {
                  const validItems = tsRows
                    .map((r) => ({
                      date: r.date || tsPeriodStart,
                      activityName: r.activityName.trim(),
                      durationHours: Number(r.durationHours) || 0,
                    }))
                    .filter((r) => r.activityName.length > 0 && r.durationHours > 0);
                  if (validItems.length === 0) {
                    showToast('Please enter at least one valid activity description and duration.');
                    return;
                  }
                  setTsSubmitting(true);
                  try {
                    await timesheetRepository.saveDraftTimesheet({
                      employeeId: resolvedTimesheetEmployeeId,
                      periodStart: tsPeriodStart,
                      periodEnd: tsPeriodEnd,
                      items: validItems,
                    });
                    await loadTimesheetsPage(null, false);
                    if (!isMountedRef.current) return;
                    setIsTimesheetModalOpen(false);
                    showToast(`Saved draft timesheet (${tsPeriodStart} to ${tsPeriodEnd}).`);
                  } catch (e: any) {
                    if (isMountedRef.current) {
                      showToast(e?.message || 'Unable to save draft timesheet.');
                    }
                  } finally {
                    if (isMountedRef.current) {
                      setTsSubmitting(false);
                    }
                  }
                }}
                className="px-4 py-2 rounded-xl border border-[#174EA6] bg-white hover:bg-blue-50 text-[#174EA6] text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Save as Draft
              </button>
              <button
                type="button"
                data-testid="submit-timesheet-approval-btn"
                disabled={tsSubmitting}
                onClick={async () => {
                  const validItems = tsRows
                    .map((r) => ({
                      date: r.date || tsPeriodStart,
                      activityName: r.activityName.trim(),
                      durationHours: Number(r.durationHours) || 0,
                    }))
                    .filter((r) => r.activityName.length > 0 && r.durationHours > 0);
                  if (validItems.length === 0) {
                    showToast('Please enter at least one valid activity description and duration.');
                    return;
                  }
                  setTsSubmitting(true);
                  try {
                    const created = await timesheetRepository.saveDraftTimesheet({
                      employeeId: resolvedTimesheetEmployeeId,
                      periodStart: tsPeriodStart,
                      periodEnd: tsPeriodEnd,
                      items: validItems,
                    });
                    await timesheetRepository.submitTimesheet(created.id);
                    await loadTimesheetsPage(null, false);
                    if (!isMountedRef.current) return;
                    setIsTimesheetModalOpen(false);
                    showToast(`Submitted weekly timesheet (${tsPeriodStart} to ${tsPeriodEnd}) for approval.`);
                  } catch (e: any) {
                    if (isMountedRef.current) {
                      showToast(e?.message || 'Unable to submit weekly timesheet.');
                    }
                  } finally {
                    if (isMountedRef.current) {
                      setTsSubmitting(false);
                    }
                  }
                }}
                className="px-4 py-2 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Submit for Approval
              </button>
            </div>
          </div>
        </div>
      )}

      {shiftModalOpen && isHrOrAdmin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Shift"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-[#0B1F3A] text-white p-4 flex items-center justify-between">
              <h3 className="text-sm font-bold">{editingShiftId ? 'Update Work Shift' : 'Create Work Shift'}</h3>
              <button
                type="button"
                onClick={() => setShiftModalOpen(false)}
                className="text-slate-300 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setShiftSaving(true);
                try {
                  if (editingShiftId) {
                    const updated = await shiftRepository.update(editingShiftId, {
                      name: shiftName.trim(),
                      startTime: shiftStartInput,
                      endTime: shiftEndInput,
                      graceIn: Number(shiftGraceIn),
                      graceOut: Number(shiftGraceOut),
                    });
                    setShifts((prev) => prev.map((s) => (s.id === editingShiftId ? updated : s)));
                    showToast(`Updated shift "${updated.name}".`);
                  } else {
                    const created = await shiftRepository.create({
                      name: shiftName.trim(),
                      startTime: shiftStartInput,
                      endTime: shiftEndInput,
                      graceIn: Number(shiftGraceIn),
                      graceOut: Number(shiftGraceOut),
                    });
                    setShifts((prev) => [...prev, created]);
                    showToast(`Created shift "${created.name}".`);
                  }
                  setShiftModalOpen(false);
                } catch (err: any) {
                  showToast(err?.message || 'Unable to save shift.');
                } finally {
                  setShiftSaving(false);
                }
              }}
              className="p-4 space-y-3 text-xs"
            >
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Shift Name *</label>
                <input
                  type="text"
                  required
                  value={shiftName}
                  onChange={(e) => setShiftName(e.target.value)}
                  placeholder="e.g. Morning Broadcast Shift"
                  className="w-full p-2 rounded-lg border border-slate-300"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Start Time *</label>
                  <input
                    type="time"
                    required
                    value={shiftStartInput}
                    onChange={(e) => setShiftStartInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">End Time *</label>
                  <input
                    type="time"
                    required
                    value={shiftEndInput}
                    onChange={(e) => setShiftEndInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Grace In (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={shiftGraceIn}
                    onChange={(e) => setShiftGraceIn(Number(e.target.value))}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Grace Out (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={shiftGraceOut}
                    onChange={(e) => setShiftGraceOut(Number(e.target.value))}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShiftModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={shiftSaving}
                  className="px-4 py-2 rounded-lg bg-[#174EA6] text-white font-semibold disabled:opacity-50"
                >
                  {shiftSaving ? 'Saving...' : 'Save Shift'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
