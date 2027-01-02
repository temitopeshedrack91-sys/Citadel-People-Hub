<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\AttendanceRecord;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\Holiday;
use App\Models\HrmSetting;
use App\Models\LeaveRequest;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Manages daily staff attendance, web clock-in/out, and biometric punch imports.
 *
 * Biometric imports parse raw physical device clocking logs, resolve device IDs
 * against employee biometric identifiers, summarize daily first/last punches
 * into attendance records, and enforce idempotent imports on device_id + timestamp.
 */
class AttendanceController extends Controller
{
    /**
     * Retrieve paginated biometric device punches within authorized scope.
     *
     * GET /api/v1/attendance/biometric-punches
     *
     * Query params:
     * - per_page: integer (1-1000, default 1000).
     * - page: integer (page number).
     */
    public function biometricPunches(Request $request): JsonResponse
    {
        $this->authorizeBiometricImport($request);
        $filters = $request->validate([
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:1000'],
            'page' => ['sometimes', 'integer', 'min:1'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:1000'],
            'cursor' => ['sometimes', 'integer', 'min:1'],
        ]);
        $query = DB::table('biometric_attendance_punches');
        $role = strtoupper($request->user()->role);
        if ($role === 'BUSINESS_HEAD') {
            $entityMatches = Entity::matchingEntityIds($request->user()->entity_id);
            $query->whereIn('scope_entity_id', $entityMatches !== [] ? $entityMatches : ['']);
        } elseif ($role === 'DEPARTMENT_HEAD') {
            $query->where('scope_department_id', $request->user()->department_id ?? 0);
        }

        $punchCount = (clone $query)->count();
        $latest = (clone $query)->orderByDesc('imported_at')->first(['file_name', 'imported_at']);

        // Cursor-based mode (preferred for high-volume exports & stats reads)
        if ($request->has('cursor') || $request->has('limit')) {
            $limit = (int) ($filters['limit'] ?? $filters['per_page'] ?? 100);
            $cursorQuery = (clone $query);
            if (isset($filters['cursor'])) {
                $cursorId = (int) $filters['cursor'];
                $cursorRow = DB::table('biometric_attendance_punches')
                    ->where('id', $cursorId)
                    ->first(['id', 'punch_date', 'local_timestamp']);
                if ($cursorRow !== null) {
                    $cursorDate = (string) $cursorRow->punch_date;
                    $cursorTs = (string) $cursorRow->local_timestamp;
                    $cursorQuery->where(function ($sub) use ($cursorDate, $cursorTs, $cursorId) {
                        $sub->where('punch_date', '<', $cursorDate)
                            ->orWhere(function ($tie) use ($cursorDate, $cursorTs, $cursorId) {
                                $tie->where('punch_date', '=', $cursorDate)
                                    ->where(function ($tsTie) use ($cursorTs, $cursorId) {
                                        $tsTie->where('local_timestamp', '<', $cursorTs)
                                            ->orWhere(function ($idTie) use ($cursorTs, $cursorId) {
                                                $idTie->where('local_timestamp', '=', $cursorTs)
                                                    ->where('id', '<', $cursorId);
                                            });
                                    });
                            });
                    });
                } else {
                    $cursorQuery->where('id', '<', $cursorId);
                }
            }

            $rows = $cursorQuery
                ->orderByDesc('punch_date')
                ->orderByDesc('local_timestamp')
                ->orderByDesc('id')
                ->limit($limit + 1)
                ->get();

            $hasMore = $rows->count() > $limit;
            $slice = $hasMore ? $rows->slice(0, $limit)->values() : $rows;
            $nextCursor = $hasMore && $slice->isNotEmpty() ? (int) $slice->last()->id : null;

            return response()->json([
                'data' => [
                    'punches' => $slice->map(fn (object $punch): array => [
                        'id' => $punch->id,
                        'deviceId' => $punch->device_id,
                        'timestamp' => $punch->local_timestamp,
                        'date' => $punch->punch_date,
                        'time' => $punch->punch_time,
                        'direction' => $punch->direction,
                        'rawDirection' => $punch->raw_direction,
                        'sourceLine' => $punch->source_line,
                    ]),
                    'punchCount' => $punchCount,
                    'lastFileName' => $latest?->file_name,
                    'lastImportedAt' => $latest?->imported_at,
                ],
                'meta' => [
                    'limit' => $limit,
                    'has_more' => $hasMore,
                    'next_cursor' => $nextCursor,
                ],
            ]);
        }

        $page = (clone $query)
            ->orderByDesc('punch_date')
            ->orderByDesc('local_timestamp')
            ->orderByDesc('id')
            ->paginate($filters['per_page'] ?? 1000);

        return response()->json(['data' => [
            'punches' => collect($page->items())->map(fn (object $punch): array => [
                'deviceId' => $punch->device_id,
                'timestamp' => $punch->local_timestamp,
                'date' => $punch->punch_date,
                'time' => $punch->punch_time,
                'direction' => $punch->direction,
                'rawDirection' => $punch->raw_direction,
                'sourceLine' => $punch->source_line,
            ]),
            'pagination' => [
                'currentPage' => $page->currentPage(),
                'lastPage' => $page->lastPage(),
            ],
            'punchCount' => $punchCount,
            'lastFileName' => $latest?->file_name,
            'lastImportedAt' => $latest?->imported_at,
        ]]);
    }

    /**
     * Import raw biometric clock-in/out punches from physical device export files.
     *
     * POST /api/v1/attendance/biometric-imports
     *
     * Ingestion behavior:
     * 1. Matches punches against active employee biometric_device_id.
     * 2. Idempotent: Skips duplicate punches on (device_id, local_timestamp).
     * 3. Calculates daily first punch as clock-in and last punch as clock-out.
     * 4. Reports any unmatched device IDs without dropping records.
     *
     * Request body:
     * - fileName: Source export filename (required, max 255).
     * - punches: Array of punch objects (1-2000 per batch).
     *   - deviceId: Numeric/zero-padded biometric device ID.
     *   - timestamp: ISO datetime string YYYY-MM-DDTHH:mm:ss.
     *   - direction: 'in' | 'out' | 'unknown'.
     *
     * Response:
     * - data: Summary statistics (matchedRecords, unmatchedRecords, duplicateRecords, storedPunchCount).
     */
    public function importBiometricPunches(Request $request): JsonResponse
    {
        $this->authorizeBiometricImport($request);
        $data = $request->validate([
            'fileName' => ['required', 'string', 'max:255'],
            'punches' => ['required', 'array', 'min:1', 'max:2000'],
            'punches.*.deviceId' => ['required', 'string', 'max:100'],
            'punches.*.timestamp' => ['required', 'date_format:Y-m-d\\TH:i:s'],
            'punches.*.direction' => ['required', 'in:in,out,unknown'],
            'punches.*.rawDirection' => ['nullable', 'string', 'max:80'],
            'punches.*.sourceLine' => ['nullable', 'integer', 'min:1'],
        ]);

        $visibleEmployees = RoleAuthorization::visibleEmployees($request->user())
            ->with(['entity:id,name', 'department:id,name', 'shift'])
            ->get([
                'id', 'staff_id', 'full_name', 'biometric_device_id', 'entity_id', 'department_id', 'status', 'shift_id',
            ]);
        $batchId = (string) Str::uuid();
        $importedAt = now();
        $matchedRecords = 0;
        $duplicateRecords = 0;
        $unmatchedByDevice = [];
        $touchedEmployeeDates = [];

        $storedPunchCount = DB::transaction(function () use (
            $request,
            $data,
            $visibleEmployees,
            $batchId,
            $importedAt,
            &$matchedRecords,
            &$duplicateRecords,
            &$unmatchedByDevice,
            &$touchedEmployeeDates,
        ): int {
            $stored = 0;
            $lockedEmployeeIds = [];
            foreach ($data['punches'] as $punch) {
                $deviceId = trim(str_replace("\u{00A0}", ' ', $punch['deviceId']));
                $timestamp = $punch['timestamp'];
                $punchDate = substr($timestamp, 0, 10);
                $match = $this->matchBiometricDevice($deviceId, $visibleEmployees);
                if ($match['employee']) {
                    $matchedRecords++;
                    $matchedEmployeeId = (int) $match['employee']->id;
                    if (! isset($lockedEmployeeIds[$matchedEmployeeId])) {
                        Employee::query()->lockForUpdate()->findOrFail($matchedEmployeeId);
                        $lockedEmployeeIds[$matchedEmployeeId] = true;
                    }
                    $identity = 'staff:'.trim($match['employee']->staff_id).'|'.$timestamp;
                    if (! in_array((string) $match['employee']->status, ['Inactive', 'Resigned', 'Terminated', 'Offboarded', 'Suspended', 'Retired'], true)) {
                        $touchedEmployeeDates[$match['employee']->id.'|'.$punchDate] = [
                            'employee' => $match['employee'],
                            'date' => $punchDate,
                            'deviceId' => $deviceId,
                        ];
                    }
                } else {
                    $identity = 'device:'.$deviceId.'|'.$timestamp;
                    $this->recordUnmatchedDevice($unmatchedByDevice, $deviceId, $timestamp, $punch['sourceLine'] ?? null, $match['candidateStaffIds']);
                }

                $inserted = DB::table('biometric_attendance_punches')->insertOrIgnore([
                    'employee_id' => $match['employee']?->id,
                    'employee_staff_id' => $match['employee']?->staff_id,
                    'scope_entity_id' => $match['employee']?->entity_id ?? $request->user()->entity_id,
                    'scope_department_id' => $match['employee']?->department_id ?? $request->user()->department_id,
                    'device_id' => $deviceId,
                    'local_timestamp' => $timestamp,
                    'punch_date' => $punchDate,
                    'punch_time' => substr($timestamp, 11, 8),
                    'direction' => $punch['direction'],
                    'raw_direction' => $punch['rawDirection'] ?? null,
                    'source_line' => $punch['sourceLine'] ?? null,
                    'import_batch_id' => $batchId,
                    'file_name' => $data['fileName'],
                    'imported_by_user_id' => $request->user()->id,
                    'imported_at' => $importedAt,
                    'punch_identity_hash' => hash('sha256', $identity),
                    'created_at' => $importedAt,
                    'updated_at' => $importedAt,
                ]);

                if ($inserted === 1) {
                    $stored++;
                } else {
                    $duplicateRecords++;
                }
            }

            // Keep paginated daily attendance_records synchronized with imported biometric punches
            foreach ($touchedEmployeeDates as $entry) {
                /** @var Employee $emp */
                $emp = $entry['employee'];
                $punchDate = $entry['date'];

                $hasLeaveCoverage = LeaveRequest::query()
                    ->where('employee_id', $emp->id)
                    ->where('status', 'Approved')
                    ->whereDate('start_date', '<=', $punchDate)
                    ->whereDate('end_date', '>=', $punchDate)
                    ->exists()
                    || AttendanceRecord::query()
                        ->where('employee_id', $emp->id)
                        ->whereDate('date', $punchDate)
                        ->where('status', 'On Leave')
                        ->exists();

                if ($hasLeaveCoverage) {
                    continue;
                }

                $agg = DB::table('biometric_attendance_punches')
                    ->where('employee_id', $emp->id)
                    ->where('punch_date', $punchDate)
                    ->selectRaw('MIN(local_timestamp) as first_ts, MAX(local_timestamp) as last_ts, COUNT(*) as punch_total')
                    ->first();

                if ($agg === null || $agg->first_ts === null) {
                    continue;
                }

                $clockIn = \Illuminate\Support\Carbon::createFromFormat('Y-m-d\TH:i:s', (string) $agg->first_ts);
                $clockOut = ((string) $agg->last_ts !== (string) $agg->first_ts)
                    ? \Illuminate\Support\Carbon::createFromFormat('Y-m-d\TH:i:s', (string) $agg->last_ts)
                    : null;
                $durationHours = $clockOut !== null
                    ? round($clockIn->diffInSeconds($clockOut) / 3600, 2)
                    : null;

                $deptName = $emp->department?->name ?? '';
                $entityName = $emp->entity?->name ?? '';
                [$shiftStart, $graceIn] = $this->resolveShiftSchedule($emp, $deptName);
                [$shiftHour, $shiftMinute] = array_map('intval', explode(':', substr($shiftStart, 0, 5)));
                $graceCutoff = $clockIn->copy()->setTime($shiftHour, $shiftMinute, 0)->addMinutes($graceIn);
                $status = $clockIn->gt($graceCutoff) ? 'Late' : 'Present';

                $existingRecord = AttendanceRecord::query()
                    ->where('employee_id', $emp->id)
                    ->whereDate('date', $punchDate)
                    ->where('status', '!=', 'On Leave')
                    ->lockForUpdate()
                    ->first();

                $attributes = [
                    'employee_staff_id' => $emp->staff_id,
                    'employee_name' => $emp->full_name,
                    'entity_name' => $entityName,
                    'department_name' => $deptName,
                    'date' => $punchDate,
                    'clock_in_time' => $clockIn,
                    'clock_out_time' => $clockOut,
                    'duration_hours' => $durationHours,
                    'status' => $status,
                    'verification_source' => 'Biometric_ZKTeco',
                    'device_id' => $entry['deviceId'],
                    'notes' => "Biometric sync ({$agg->punch_total} punch" . (((int) $agg->punch_total) === 1 ? '' : 'es') . ')',
                ];

                if ($existingRecord !== null) {
                    $existingRecord->update($attributes);
                } else {
                    AttendanceRecord::create(array_merge(['employee_id' => $emp->id], $attributes));
                }
            }

            AuditLogger::record(
                $request,
                'Attendance & Biometrics',
                'Imported biometric punches',
                $batchId,
                $data['fileName'],
                null,
                "Stored {$stored}; duplicates {$duplicateRecords}; unmatched ".array_sum(array_column($unmatchedByDevice, 'occurrences')),
            );

            return $stored;
        });

        return response()->json(['data' => [
            'batchId' => $batchId,
            'fileName' => $data['fileName'],
            'importedAt' => $importedAt->toISOString(),
            'totalRecords' => count($data['punches']),
            'matchedRecords' => $matchedRecords,
            'unmatchedRecords' => count($data['punches']) - $matchedRecords,
            'duplicateRecords' => $duplicateRecords,
            'storedPunchCount' => $this->scopedBiometricPunchCount($request),
            'unmatchedDeviceIds' => array_values($unmatchedByDevice),
            'insertedInBatch' => $storedPunchCount,
        ]], 201);
    }

    /**
     * List daily attendance records, optionally filtered by date.
     *
     * GET /api/v1/attendance
     * Query params:
     * - date: YYYY-MM-DD (optional date filter).
     * - limit: integer (1-200, default 50).
     */
    public function index(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'limit' => ['sometimes', 'integer', 'min:1', 'max:200'],
            'cursor' => ['sometimes', 'integer', 'min:1'],
            'date' => ['sometimes', 'nullable', 'date_format:Y-m-d'],
            'search' => ['sometimes', 'nullable', 'string', 'max:120'],
        ]);
        $limit = (int) ($filters['limit'] ?? 50);

        $query = AttendanceRecord::query();
        $this->applyScope($query, $request->user());

        $term = trim((string) ($filters['search'] ?? ''));
        if ($term !== '') {
            $escaped = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], mb_strtolower($term));
            $like = "%{$escaped}%";
            $query->where(function ($sub) use ($like) {
                $sub->whereRaw('LOWER(employee_name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(employee_staff_id) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(department_name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(entity_name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(status) LIKE ?', [$like]);
            });
        }

        $availableDates = (clone $query)
            ->select('date')
            ->distinct()
            ->orderByDesc('date')
            ->limit(60)
            ->pluck('date')
            ->map(fn ($d) => $d instanceof \DateTimeInterface ? $d->format('Y-m-d') : substr((string) $d, 0, 10))
            ->filter()
            ->unique()
            ->values()
            ->all();

        if (! empty($filters['date'])) {
            $query->whereDate('date', $filters['date']);
        }

        if (isset($filters['cursor'])) {
            $cursorId = (int) $filters['cursor'];
            $cursorRecord = AttendanceRecord::query()->select(['id', 'date'])->find($cursorId);
            if ($cursorRecord !== null && $cursorRecord->date !== null) {
                $cursorDate = $cursorRecord->date->format('Y-m-d');
                $query->where(function ($sub) use ($cursorDate, $cursorId) {
                    $sub->whereDate('date', '<', $cursorDate)
                        ->orWhere(function ($tie) use ($cursorDate, $cursorId) {
                            $tie->whereDate('date', '=', $cursorDate)
                                ->where('id', '<', $cursorId);
                        });
                });
            } else {
                $query->where('id', '<', $cursorId);
            }
        }

        $rows = $query->orderByDesc('date')->orderByDesc('id')->limit($limit + 1)->get();
        $hasMore = $rows->count() > $limit;
        $slice = $hasMore ? $rows->slice(0, $limit)->values() : $rows;
        $nextCursor = $hasMore && $slice->isNotEmpty() ? (int) $slice->last()->id : null;

        return response()->json([
            'data' => $slice->map(fn (AttendanceRecord $record) => $this->present($record)),
            'meta' => [
                'limit' => $limit,
                'has_more' => $hasMore,
                'next_cursor' => $nextCursor,
                'available_dates' => $availableDates,
            ],
        ]);
    }

    /**
     * Compute real-time attendance headcounts for the current working day.
     *
     * GET /api/v1/attendance/today-summary
     *
     * Response:
     * - total: Total clocking records recorded today.
     * - present: Headcount present or late.
     * - late: Headcount flagged as arriving past shift schedule.
     * - absent: Expected active staff minus attendees.
     */
    public function todaySummary(Request $request): JsonResponse
    {
        $todayStr = today()->format('Y-m-d');
        $query = AttendanceRecord::query()->whereDate('date', $todayStr);
        $this->applyScope($query, $request->user());
        $rows = $query->get();

        $activeEmployeeIds = RoleAuthorization::visibleEmployees($request->user())
            ->whereIn('status', ['Active', 'Confirmed', 'Probation'])
            ->pluck('id')
            ->map(fn ($id) => (int) $id)
            ->all();

        $onLeaveEmployeeIds = $activeEmployeeIds === []
            ? []
            : LeaveRequest::query()
                ->whereIn('employee_id', $activeEmployeeIds)
                ->where('status', 'Approved')
                ->whereDate('start_date', '<=', $todayStr)
                ->whereDate('end_date', '>=', $todayStr)
                ->pluck('employee_id')
                ->map(fn ($id) => (int) $id)
                ->unique()
                ->values()
                ->all();

        $onLeaveRecordIds = $rows->where('status', 'On Leave')->pluck('employee_id')->map(fn ($id) => (int) $id)->all();
        $allOnLeaveIds = array_values(array_unique(array_merge($onLeaveEmployeeIds, $onLeaveRecordIds)));
        $isApprovedHoliday = Holiday::isApprovedHoliday($todayStr);

        $attendedOrLeaveIds = array_values(array_unique(array_merge(
            $rows->pluck('employee_id')->map(fn ($id) => (int) $id)->all(),
            $allOnLeaveIds
        )));

        $expectedWorkingCount = count(array_diff($activeEmployeeIds, $attendedOrLeaveIds));

        return response()->json([
            'total' => $rows->count(),
            'present' => $rows->whereIn('status', ['Present', 'Late'])->count(),
            'late' => $rows->where('status', 'Late')->count(),
            'onLeave' => count($allOnLeaveIds),
            'absent' => $isApprovedHoliday ? 0 : max(0, $expectedWorkingCount),
            'isHoliday' => $isApprovedHoliday,
        ]);
    }

    /**
     * Self-service or supervisor web clock-in.
     *
     * POST /api/v1/attendance/clock-in
     */
    public function clockIn(Request $request): JsonResponse
    {
        $user = $request->user();
        if ($user && ! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $hadEmployee = RoleAuthorization::resolveEmployee($user) !== null;
            $selfEmp = RoleAuthorization::resolveEmployee($user)
                ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);

            if ($selfEmp !== null) {
                $selfEmp->loadMissing(['entity', 'department']);
                $reqEmpId = $request->input('employeeId');
                $shouldAutoResolveId = empty($reqEmpId)
                    || (! Employee::query()->whereKey($reqEmpId)->exists()
                        && ((string) $reqEmpId === (string) $user->id || ! $hadEmployee));

                $overrides = [];
                if ($shouldAutoResolveId) {
                    $overrides['employeeId'] = $selfEmp->id;
                }
                if (! $request->filled('employeeName')) {
                    $overrides['employeeName'] = $selfEmp->full_name;
                }
                if (! $request->filled('staffId')) {
                    $overrides['staffId'] = $selfEmp->staff_id;
                }
                if (! $request->filled('entity')) {
                    $overrides['entity'] = $selfEmp->entity?->name ?? 'Citadel Global Community Church (CGCC)';
                }
                if (! $request->filled('department')) {
                    $overrides['department'] = $selfEmp->department?->name ?? 'General Operations';
                }
                if ($overrides !== []) {
                    $request->merge($overrides);
                }
            }
        }

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
            'employeeName' => ['required', 'string', 'max:180'],
            'staffId' => ['required', 'string', 'max:50'],
            'entity' => ['required', 'string', 'max:180'],
            'department' => ['required', 'string', 'max:180'],
        ]);
        $record = DB::transaction(function () use ($request, $data) {
            $employee = Employee::query()->lockForUpdate()->findOrFail($data['employeeId']);
            $this->ensureCanClock($request, $employee);
            abort_if($employee->staff_id !== $data['staffId'], 422, 'Employee identity mismatch.');
            abort_if($employee->status === 'Inactive', 422, 'Inactive employees cannot record attendance.');
            $todayStr = today()->format('Y-m-d');
            abort_if(
                LeaveRequest::query()
                    ->where('employee_id', $employee->id)
                    ->where('status', 'Approved')
                    ->whereDate('start_date', '<=', $todayStr)
                    ->whereDate('end_date', '>=', $todayStr)
                    ->exists(),
                409,
                'Cannot clock in while on approved leave.'
            );
            abort_if(
                AttendanceRecord::query()
                    ->where('employee_id', $employee->id)
                    ->whereDate('date', today())
                    ->whereNull('clock_out_time')
                    ->exists(),
                409,
                'Clock out of the active attendance record before starting another session.'
            );

            $clockInTime = now();
            $deptName = (string) ($employee->department()->value('name') ?? '');
            [$shiftStart, $graceIn] = $this->resolveShiftSchedule($employee, $deptName);
            $shiftLabel = substr($shiftStart, 0, 5);
            [$shiftHour, $shiftMinute] = array_map('intval', explode(':', $shiftLabel));
            $graceCutoff = $clockInTime->copy()->setTime($shiftHour, $shiftMinute, 0)->addMinutes($graceIn);
            $isLate = $clockInTime->gt($graceCutoff);
            $minutesLate = $isLate ? (int) $graceCutoff->diffInMinutes($clockInTime) : 0;
            $status = $isLate ? 'Late' : 'Present';
            $notes = $isLate
                ? "Clocked in {$minutesLate} min past {$shiftLabel} + {$graceIn}-min grace cutoff."
                : "Within {$shiftLabel} + {$graceIn}-min grace window.";

            $record = AttendanceRecord::create([
                'employee_id' => $employee->id,
                'employee_staff_id' => $employee->staff_id,
                'employee_name' => $employee->full_name,
                'entity_name' => $employee->entity()->value('name') ?? '',
                'department_name' => $employee->department()->value('name') ?? '',
                'date' => today(),
                'clock_in_time' => $clockInTime,
                'status' => $status,
                'verification_source' => 'Web_SelfService',
                'notes' => $notes,
            ]);
            AuditLogger::record($request, 'Attendance & Biometrics', 'Clocked in', $record->id, $record->employee_name, null, $status);
            RealtimeEventService::publish('attendance_records', 'INSERT', $record->id, ['employeeId' => $employee->id], (int) $request->user()->id);

            return $record;
        });

        return response()->json(['data' => $this->present($record)], 201);
    }

    /**
     * Complete an active attendance record with clock-out time and duration.
     *
     * POST /api/v1/attendance/{attendanceRecord}/clock-out
     */
    public function clockOut(Request $request, AttendanceRecord $attendanceRecord): JsonResponse
    {
        $record = DB::transaction(function () use ($request, $attendanceRecord) {
            $record = AttendanceRecord::query()->lockForUpdate()->findOrFail($attendanceRecord->id);
            $employee = Employee::query()->findOrFail($record->employee_id);
            $this->ensureCanClock($request, $employee);
            abort_if($record->clock_out_time, 409, 'Attendance record is already closed.');
            abort_if(! $record->clock_in_time, 409, 'Attendance record has no clock-in time.');

            $out = now();
            $hours = round($record->clock_in_time->diffInSeconds($out) / 3600, 2);
            $record->update(['clock_out_time' => $out, 'duration_hours' => $hours]);
            AuditLogger::record($request, 'Attendance & Biometrics', 'Clocked out', $record->id, $record->employee_name, 'Clocked in', 'Clocked out');
            RealtimeEventService::publish('attendance_records', 'UPDATE', $record->id, ['employeeId' => $employee->id], (int) $request->user()->id);

            return $record;
        });

        return response()->json(['data' => $this->present($record)]);
    }

    private function applyScope($query, $user): void
    {
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'You are not authorized to access attendance records.');

        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return;
        }

        if (RoleAuthorization::isSupervisor($user)) {
            $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
            $query->whereIn('employee_id', $allowedIds === [] ? [-1] : $allowedIds);

            return;
        }

        $selfEmployee = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        if ($selfEmployee === null) {
            $query->whereRaw('1 = 0');

            return;
        }

        $query->where('employee_id', (int) $selfEmployee->id);
    }

    private function ensureCanClock(Request $request, Employee $employee): void
    {
        $user = $request->user();
        $canManageWithinScope = RoleAuthorization::canManageEmployee($user, $employee);
        $resolvedSelf = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        $canClockForSelf = RoleAuthorization::canonical($user->role) !== 'VIEWER'
            && (
                ($resolvedSelf !== null && (int) $resolvedSelf->id === (int) $employee->id)
                || ($user->staff_id !== null && $user->staff_id === $employee->staff_id)
            );
        abort_unless($canManageWithinScope || $canClockForSelf, 403, 'You are not authorized to record attendance for this employee.');
    }

    private function authorizeBiometricImport(Request $request): void
    {
        abort_unless(RoleAuthorization::canManageEmployeeRecords($request->user()), 403, 'Only authorized HR staff may access biometric imports.');
    }

    private function scopedBiometricPunchCount(Request $request): int
    {
        $query = DB::table('biometric_attendance_punches');
        $role = strtoupper($request->user()->role);
        if ($role === 'BUSINESS_HEAD') {
            $entityMatches = Entity::matchingEntityIds($request->user()->entity_id);
            $query->whereIn('scope_entity_id', $entityMatches !== [] ? $entityMatches : ['']);
        } elseif ($role === 'DEPARTMENT_HEAD') {
            $query->where('scope_department_id', $request->user()->department_id ?? 0);
        }

        return $query->count();
    }

    /** @return array{employee: ?Employee, candidateStaffIds: array<int, string>} */
    private function matchBiometricDevice(string $deviceId, $employees): array
    {
        $explicit = $employees->filter(fn (Employee $employee) => $employee->biometric_device_id !== null
            && trim(str_replace("\u{00A0}", ' ', $employee->biometric_device_id)) === $deviceId);
        if ($explicit->count() === 1) {
            return ['employee' => $explicit->first(), 'candidateStaffIds' => []];
        }
        if ($explicit->count() > 1) {
            return ['employee' => null, 'candidateStaffIds' => $explicit->pluck('staff_id')->all()];
        }

        $exact = $employees->filter(fn (Employee $employee) => trim($employee->staff_id) === $deviceId);
        if ($exact->count() === 1) {
            return ['employee' => $exact->first(), 'candidateStaffIds' => []];
        }

        $normalized = strtoupper(preg_replace('/[-_\/\s]/', '', $deviceId) ?? '');
        if (strlen($normalized) >= 3 && preg_match('/[A-Z]/', $normalized)) {
            $codeMatches = $employees->filter(fn (Employee $employee) => strtoupper(preg_replace('/[-_\/\s]/', '', trim($employee->staff_id)) ?? '') === $normalized
            );
            if ($codeMatches->count() === 1) {
                return ['employee' => $codeMatches->first(), 'candidateStaffIds' => []];
            }
        }

        if (preg_match('/^\d{4}$/', $deviceId)) {
            $candidates = $employees->filter(function (Employee $employee) use ($deviceId): bool {
                if (! preg_match('/^[A-Za-z][A-Za-z0-9]*[\/-](\d+)$/', trim($employee->staff_id), $match)) {
                    return false;
                }

                return str_pad($match[1], 4, '0', STR_PAD_LEFT) === $deviceId;
            });
            if ($candidates->count() === 1) {
                return ['employee' => $candidates->first(), 'candidateStaffIds' => []];
            }

            return ['employee' => null, 'candidateStaffIds' => $candidates->pluck('staff_id')->all()];
        }

        return ['employee' => null, 'candidateStaffIds' => []];
    }

    private function recordUnmatchedDevice(array &$records, string $deviceId, string $timestamp, ?int $sourceLine, array $candidates): void
    {
        $reason = $candidates ? 'ambiguous_staff_match' : (preg_match('/^\d{4}$/', $deviceId) ? 'no_staff_record' : 'invalid_device_id_format');
        if (! isset($records[$deviceId])) {
            $records[$deviceId] = [
                'deviceId' => $deviceId,
                'reason' => $reason,
                'occurrences' => 0,
                'firstTimestamp' => $timestamp,
                'lastTimestamp' => $timestamp,
                'sourceLines' => [],
                'candidateStaffIds' => $candidates,
            ];
        }
        $records[$deviceId]['occurrences']++;
        $records[$deviceId]['firstTimestamp'] = min($records[$deviceId]['firstTimestamp'], $timestamp);
        $records[$deviceId]['lastTimestamp'] = max($records[$deviceId]['lastTimestamp'], $timestamp);
        if ($sourceLine !== null) {
            $records[$deviceId]['sourceLines'][] = $sourceLine;
        }
    }

    /** @return array{0: string, 1: int} */
    private function resolveShiftSchedule(Employee $employee, string $deptName): array
    {
        $employee->loadMissing('shift');
        if ($employee->shift !== null && $employee->shift->is_active) {
            return [substr((string) $employee->shift->start_time, 0, 5), (int) $employee->shift->grace_in];
        }

        // Facilities and Maintenance operate an early 07:00 schedule unless explicitly assigned another Shift
        $deptLower = strtolower($deptName);
        if (str_contains($deptLower, 'facilit') || str_contains($deptLower, 'maintenance')) {
            return ['07:00', 10];
        }

        $hrmSetting = HrmSetting::query()->latest('id')->first();
        if ($hrmSetting !== null && ! empty($hrmSetting->checkin)) {
            return [substr((string) $hrmSetting->checkin, 0, 5), 10];
        }

        return ['09:00', 10];
    }

    private function present(AttendanceRecord $record): array
    {
        $tz = config('app.timezone', 'Africa/Lagos');

        return [
            'id' => $record->id,
            'employeeId' => $record->employee_id,
            'employeeStaffId' => $record->employee_staff_id,
            'employeeName' => $record->employee_name,
            'entityName' => $record->entity_name,
            'departmentName' => $record->department_name,
            'date' => $record->date->format('Y-m-d'),
            'clockInTime' => $record->clock_in_time?->toISOString(),
            'clockOutTime' => $record->clock_out_time?->toISOString(),
            'clockInLocal' => $record->clock_in_time?->copy()->timezone($tz)->format('H:i'),
            'clockOutLocal' => $record->clock_out_time?->copy()->timezone($tz)->format('H:i'),
            'durationHours' => $record->duration_hours,
            'status' => $record->status,
            'verificationSource' => $record->verification_source,
            'deviceId' => $record->device_id,
            'notes' => $record->notes,
        ];
    }
}
