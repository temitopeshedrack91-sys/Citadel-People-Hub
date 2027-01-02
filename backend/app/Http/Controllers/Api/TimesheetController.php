<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\Timesheet;
use App\Models\TimesheetActionLog;
use App\Models\TimesheetItem;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Manages weekly/monthly employee timesheets, activity logs, and approval workflows.
 * Replicates the Timesheet workflow state machine of OrangeHRM Time Plugin.
 */
class TimesheetController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $filters = $request->validate([
            'limit' => ['sometimes', 'integer', 'min:1', 'max:200'],
            'cursor' => ['sometimes', 'integer', 'min:1'],
            'employeeId' => ['sometimes', 'integer', 'min:1'],
            'status' => ['sometimes', 'string', 'max:30'],
        ]);
        $limit = (int) ($filters['limit'] ?? 200);

        $query = Timesheet::query()->with(['employee:id,staff_id,full_name,department_id,entity_id', 'items.project', 'approver:id,name']);

        $role = RoleAuthorization::canonical($user->role);
        abort_unless(in_array($role, ['ADMIN', 'HR_STAFF', 'MANAGER', 'EMPLOYEE'], true), 403, 'Unauthorized.');

        $rawRole = strtoupper(trim((string) $user->role));
        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user);
            $ancestorIds = $selfEmployee !== null ? RoleAuthorization::ancestorEmployeeIds($selfEmployee) : [];
            if ($rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null) {
                $query->where(function ($q) use ($user, $selfEmployee, $ancestorIds) {
                    $sub = Employee::query()->select('id')->where('department_id', $user->department_id);
                    if ($ancestorIds !== []) {
                        $sub->whereNotIn('id', $ancestorIds);
                    }
                    $q->whereIn('employee_id', $sub);
                    if ($selfEmployee !== null) {
                        $q->orWhere('employee_id', $selfEmployee->id);
                    }
                });
            } elseif ($rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null) {
                $entityMatches = Entity::matchingEntityIds($user->entity_id);
                $query->where(function ($q) use ($entityMatches, $selfEmployee, $ancestorIds) {
                    if ($entityMatches !== []) {
                        $sub = Employee::query()->select('id')->whereIn('entity_id', $entityMatches);
                        if ($ancestorIds !== []) {
                            $sub->whereNotIn('id', $ancestorIds);
                        }
                        $q->whereIn('employee_id', $sub);
                    } else {
                        $q->whereRaw('1 = 0');
                    }
                    if ($selfEmployee !== null) {
                        $q->orWhere('employee_id', $selfEmployee->id);
                    }
                });
            } elseif ($role === 'MANAGER') {
                $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
                $allowedIds === [] ? $query->whereRaw('1 = 0') : $query->whereIn('employee_id', $allowedIds);
            } elseif ($role === 'EMPLOYEE') {
                if (! $selfEmployee) {
                    return response()->json([
                        'data' => [],
                        'meta' => ['limit' => $limit, 'has_more' => false, 'next_cursor' => null],
                    ]);
                }
                $query->where('employee_id', $selfEmployee->id);
            } else {
                $query->whereRaw('1 = 0');
            }
        }

        if (isset($filters['employeeId'])) {
            $query->where('employee_id', $filters['employeeId']);
        }
        if (isset($filters['status'])) {
            $query->where('status', $filters['status']);
        }

        if (isset($filters['cursor'])) {
            $cursorId = (int) $filters['cursor'];
            $cursorRecord = Timesheet::query()->select(['id', 'period_start'])->find($cursorId);
            if ($cursorRecord !== null && $cursorRecord->period_start !== null) {
                $cursorPeriod = $cursorRecord->period_start->format('Y-m-d');
                $query->where(function ($sub) use ($cursorPeriod, $cursorId) {
                    $sub->whereDate('period_start', '<', $cursorPeriod)
                        ->orWhere(function ($tie) use ($cursorPeriod, $cursorId) {
                            $tie->whereDate('period_start', '=', $cursorPeriod)
                                ->where('id', '<', $cursorId);
                        });
                });
            } else {
                $query->where('id', '<', $cursorId);
            }
        }

        $rows = $query->orderByDesc('period_start')->orderByDesc('id')->limit($limit + 1)->get();
        $hasMore = $rows->count() > $limit;
        $slice = $hasMore ? $rows->slice(0, $limit)->values() : $rows;
        $nextCursor = $hasMore && $slice->isNotEmpty() ? (int) $slice->last()->id : null;

        return response()->json([
            'data' => $slice->map(fn (Timesheet $ts) => $this->present($ts)),
            'meta' => [
                'limit' => $limit,
                'has_more' => $hasMore,
                'next_cursor' => $nextCursor,
            ],
        ]);
    }

    public function show(Request $request, Timesheet $timesheet): JsonResponse
    {
        $this->ensureCanAccessTimesheet($request, $timesheet);

        return response()->json([
            'data' => $this->present($timesheet->load(['employee', 'items.project', 'actionLogs.performer', 'approver'])),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        if ($user && ! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $hadEmployee = RoleAuthorization::resolveEmployee($user) !== null;
            $selfEmp = RoleAuthorization::resolveEmployee($user)
                ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
            $reqEmpId = $request->input('employeeId');
            if (
                $selfEmp !== null
                && (
                    empty($reqEmpId)
                    || (! Employee::query()->whereKey($reqEmpId)->exists() && ((string) $reqEmpId === (string) $user->id || ! $hadEmployee))
                )
            ) {
                $request->merge(['employeeId' => $selfEmp->id]);
            }
        }

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
            'periodStart' => ['required', 'date_format:Y-m-d'],
            'periodEnd' => ['required', 'date_format:Y-m-d', 'after_or_equal:periodStart'],
            'comments' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'items' => ['required', 'array', 'min:1'],
            'items.*.projectId' => ['nullable', 'exists:projects,id'],
            'items.*.activityName' => ['required', 'string', 'max:180'],
            'items.*.date' => ['required', 'date_format:Y-m-d', 'after_or_equal:periodStart', 'before_or_equal:periodEnd'],
            'items.*.durationHours' => ['required', 'numeric', 'min:0.25', 'max:24'],
            'items.*.notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $employee = Employee::query()->findOrFail($data['employeeId']);
        $this->ensureCanModifyEmployeeTimesheet($request, $employee);

        $hoursByDate = [];
        foreach ($data['items'] as $item) {
            $d = (string) $item['date'];
            $hoursByDate[$d] = ($hoursByDate[$d] ?? 0.0) + (float) $item['durationHours'];
            if ($hoursByDate[$d] > 24.0 + 1e-6) {
                abort(422, "Total logged hours for {$d} cannot exceed 24 hours.");
            }
        }

        $timesheet = DB::transaction(function () use ($request, $user, $employee, $data) {
            $overlapping = Timesheet::query()
                ->where('employee_id', $employee->id)
                ->whereDate('period_start', '!=', $data['periodStart'])
                ->whereDate('period_start', '<=', $data['periodEnd'])
                ->whereDate('period_end', '>=', $data['periodStart'])
                ->exists();
            abort_if($overlapping, 422, 'Timesheet period overlaps with an existing timesheet for this employee.');

            $timesheet = Timesheet::query()->firstOrNew([
                'employee_id' => $employee->id,
                'period_start' => $data['periodStart'],
            ]);

            if ($timesheet->exists && ! in_array($timesheet->status, ['DRAFT', 'REJECTED'], true)) {
                abort(409, 'Only Draft or Rejected timesheets can be updated.');
            }

            $timesheet->period_end = $data['periodEnd'];
            $timesheet->status = 'DRAFT';
            $timesheet->comments = $data['comments'] ?? $timesheet->comments;
            $timesheet->save();

            // Clear previous items if replacing
            $timesheet->items()->delete();

            $totalHours = 0;
            foreach ($data['items'] as $item) {
                $duration = (float) $item['durationHours'];
                $totalHours += $duration;
                TimesheetItem::create([
                    'timesheet_id' => $timesheet->id,
                    'project_id' => $item['projectId'] ?? null,
                    'activity_name' => $item['activityName'],
                    'date' => $item['date'],
                    'duration_hours' => $duration,
                    'notes' => $item['notes'] ?? null,
                ]);
            }

            $timesheet->total_hours = $totalHours;
            $timesheet->save();

            TimesheetActionLog::create([
                'timesheet_id' => $timesheet->id,
                'action' => 'CREATE',
                'performed_by' => $user->id,
                'comments' => 'Timesheet drafted with '.$totalHours.' total hours.',
            ]);

            AuditLogger::record($request, 'Timesheets', 'Drafted Timesheet', (string) $timesheet->id, "Timesheet for {$employee->full_name}", null, 'DRAFT');
            RealtimeEventService::publish('timesheets', 'INSERT', $timesheet->id, [
                'employeeId' => $timesheet->employee_id,
                'status' => $timesheet->status,
            ], (int) $user->id);

            return $timesheet;
        });

        return response()->json(['data' => $this->present($timesheet->load(['employee', 'items.project', 'actionLogs']))], 201);
    }

    public function submit(Request $request, Timesheet $timesheet): JsonResponse
    {
        $employee = Employee::query()->findOrFail($timesheet->employee_id);
        $this->ensureCanModifyEmployeeTimesheet($request, $employee);

        $timesheet = DB::transaction(function () use ($request, $timesheet) {
            $locked = Timesheet::query()->lockForUpdate()->findOrFail($timesheet->id);
            abort_unless(in_array($locked->status, ['DRAFT', 'REJECTED'], true), 409, 'Only Draft or Rejected timesheets can be submitted.');

            $user = $request->user();
            $previousStatus = $locked->status;
            $locked->update([
                'status' => 'SUBMITTED',
                'submitted_at' => now(),
            ]);

            TimesheetActionLog::create([
                'timesheet_id' => $locked->id,
                'action' => 'SUBMIT',
                'performed_by' => $user->id,
                'comments' => 'Timesheet submitted for supervisory approval.',
            ]);

            AuditLogger::record($request, 'Timesheets', 'Submitted Timesheet', (string) $locked->id, "Timesheet #{$locked->id}", $previousStatus, 'SUBMITTED');
            RealtimeEventService::publish('timesheets', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'SUBMITTED',
            ], (int) $user->id);

            return $locked;
        });

        return response()->json(['data' => $this->present($timesheet->load(['employee', 'items', 'actionLogs']))]);
    }

    public function approve(Request $request, Timesheet $timesheet): JsonResponse
    {
        $this->authorizeApprover($request, $timesheet);
        $data = $request->validate([
            'comments' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ]);

        $timesheet = DB::transaction(function () use ($request, $timesheet, $data) {
            $locked = Timesheet::query()->lockForUpdate()->findOrFail($timesheet->id);
            abort_unless($locked->status === 'SUBMITTED', 409, 'Only submitted timesheets can be approved.');

            $user = $request->user();
            $locked->update([
                'status' => 'APPROVED',
                'approved_by' => $user->id,
                'approved_at' => now(),
            ]);

            TimesheetActionLog::create([
                'timesheet_id' => $locked->id,
                'action' => 'APPROVE',
                'performed_by' => $user->id,
                'comments' => $data['comments'] ?? 'Timesheet approved by supervisor.',
            ]);

            AuditLogger::record($request, 'Timesheets', 'Approved Timesheet', (string) $locked->id, "Timesheet #{$locked->id}", 'SUBMITTED', 'APPROVED');
            RealtimeEventService::publish('timesheets', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'APPROVED',
            ], (int) $user->id);

            return $locked;
        });

        return response()->json(['data' => $this->present($timesheet->load(['employee', 'items', 'actionLogs']))]);
    }

    public function reject(Request $request, Timesheet $timesheet): JsonResponse
    {
        $this->authorizeApprover($request, $timesheet);

        $data = $request->validate([
            'comments' => ['required', 'string', 'max:1000'],
        ]);

        $timesheet = DB::transaction(function () use ($request, $timesheet, $data) {
            $locked = Timesheet::query()->lockForUpdate()->findOrFail($timesheet->id);
            abort_unless($locked->status === 'SUBMITTED', 409, 'Only submitted timesheets can be rejected.');

            $user = $request->user();
            $locked->update([
                'status' => 'REJECTED',
                'comments' => $data['comments'],
            ]);

            TimesheetActionLog::create([
                'timesheet_id' => $locked->id,
                'action' => 'REJECT',
                'performed_by' => $user->id,
                'comments' => $data['comments'],
            ]);

            AuditLogger::record($request, 'Timesheets', 'Rejected Timesheet', (string) $locked->id, "Timesheet #{$locked->id}", 'SUBMITTED', 'REJECTED');
            RealtimeEventService::publish('timesheets', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'REJECTED',
            ], (int) $user->id);

            return $locked;
        });

        return response()->json(['data' => $this->present($timesheet->load(['employee', 'items', 'actionLogs']))]);
    }

    public function reset(Request $request, Timesheet $timesheet): JsonResponse
    {
        $employee = Employee::query()->findOrFail($timesheet->employee_id);
        $this->ensureCanModifyEmployeeTimesheet($request, $employee);

        $timesheet = DB::transaction(function () use ($request, $timesheet) {
            $locked = Timesheet::query()->lockForUpdate()->findOrFail($timesheet->id);
            abort_unless(in_array($locked->status, ['SUBMITTED', 'REJECTED'], true), 409, 'Cannot reset an approved timesheet.');

            $user = $request->user();
            $previousStatus = $locked->status;
            $locked->update([
                'status' => 'DRAFT',
            ]);

            TimesheetActionLog::create([
                'timesheet_id' => $locked->id,
                'action' => 'RESET',
                'performed_by' => $user->id,
                'comments' => 'Reset to draft state for modifications.',
            ]);

            AuditLogger::record($request, 'Timesheets', 'Reset Timesheet', (string) $locked->id, "Timesheet #{$locked->id}", $previousStatus, 'DRAFT');
            RealtimeEventService::publish('timesheets', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'DRAFT',
            ], (int) $user->id);

            return $locked;
        });

        return response()->json(['data' => $this->present($timesheet->load(['employee', 'items', 'actionLogs']))]);
    }

    private function ensureCanAccessTimesheet(Request $request, Timesheet $timesheet): void
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Unauthorized access to this timesheet.');

        $employee = Employee::query()->findOrFail($timesheet->employee_id);
        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        $ancestorIds = $selfEmployee !== null ? RoleAuthorization::ancestorEmployeeIds($selfEmployee) : [];
        $isAncestor = in_array((int) $employee->id, $ancestorIds, true);
        $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user);
        $rawRole = strtoupper(trim((string) $user->role));

        $allowed = RoleAuthorization::isGlobalHrOrAdmin($user)
            || ($allowedIds !== null && in_array((int) $employee->id, $allowedIds, true))
            || (! $isAncestor && $rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null && $employee->department_id !== null && (int) $employee->department_id === (int) $user->department_id)
            || (! $isAncestor && $rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null && Entity::sameEntity($employee->entity_id, $user->entity_id));

        abort_unless($allowed, 403, 'Unauthorized access to this timesheet.');
    }

    private function ensureCanModifyEmployeeTimesheet(Request $request, Employee $employee): void
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'View-only accounts cannot modify timesheets.');

        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        $isOwner = $selfEmployee !== null && (int) $selfEmployee->id === (int) $employee->id;

        $allowed = $isOwner || RoleAuthorization::isGlobalHrOrAdmin($user);

        abort_unless($allowed, 403, 'You are not authorized to log or modify timesheets for this employee.');
    }

    private function authorizeApprover(Request $request, Timesheet $timesheet): void
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'View-only accounts cannot approve timesheets.');

        $employee = Employee::query()->findOrFail($timesheet->employee_id);
        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        $isSelf = $selfEmployee !== null && (int) $employee->id === (int) $selfEmployee->id;
        abort_if($isSelf, 403, 'You cannot approve or reject your own timesheet.');

        $ancestorIds = $selfEmployee !== null ? RoleAuthorization::ancestorEmployeeIds($selfEmployee) : [];
        $isAncestor = in_array((int) $employee->id, $ancestorIds, true);
        $isDirectSupervisor = $selfEmployee !== null && $employee->manager_id !== null && (string) $employee->manager_id === (string) $selfEmployee->id;
        $rawRole = strtoupper(trim((string) $user->role));

        $allowed = RoleAuthorization::isGlobalHrOrAdmin($user)
            || $isDirectSupervisor
            || (! $isAncestor && $rawRole === 'DEPARTMENT_HEAD' && $user->department_id !== null && $employee->department_id !== null && (int) $employee->department_id === (int) $user->department_id)
            || (! $isAncestor && $rawRole === 'BUSINESS_HEAD' && $user->entity_id !== null && Entity::sameEntity($employee->entity_id, $user->entity_id));

        abort_unless($allowed, 403, 'You do not have supervisory authority to approve or reject this timesheet.');
    }

    private function present(Timesheet $ts): array
    {
        return [
            'id' => $ts->id,
            'employeeId' => $ts->employee_id,
            'employeeName' => $ts->employee?->full_name,
            'employeeStaffId' => $ts->employee?->staff_id,
            'periodStart' => $ts->period_start->format('Y-m-d'),
            'periodEnd' => $ts->period_end->format('Y-m-d'),
            'status' => $ts->status,
            'totalHours' => (float) $ts->total_hours,
            'submittedAt' => $ts->submitted_at?->toISOString(),
            'approvedBy' => $ts->approver?->name,
            'approvedAt' => $ts->approved_at?->toISOString(),
            'comments' => $ts->comments,
            'items' => $ts->relationLoaded('items') ? $ts->items->map(fn (TimesheetItem $item) => [
                'id' => $item->id,
                'projectId' => $item->project_id,
                'projectName' => $item->project?->title,
                'activityName' => $item->activity_name,
                'date' => $item->date->format('Y-m-d'),
                'durationHours' => (float) $item->duration_hours,
                'notes' => $item->notes,
            ]) : [],
            'actionLogs' => $ts->relationLoaded('actionLogs') ? $ts->actionLogs->map(fn (TimesheetActionLog $log) => [
                'id' => $log->id,
                'action' => $log->action,
                'performer' => $log->performer?->name,
                'comments' => $log->comments,
                'timestamp' => $log->created_at->toISOString(),
            ]) : [],
        ];
    }
}
