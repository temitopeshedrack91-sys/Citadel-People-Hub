<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\Overtime;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

class OvertimeController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'You are not authorized to access overtime records.');

        $filters = $request->validate([
            'employeeId' => ['sometimes', 'integer', 'exists:employees,id'],
            'status' => ['sometimes', Rule::in(['pending', 'approved', 'rejected'])],
            'month' => ['sometimes', 'regex:/^\d{4}-\d{2}$/'],
        ]);

        $query = Overtime::query()->with(['employee:id,staff_id,full_name,department_id,entity_id', 'employee.department:id,name', 'approver:id,name']);

        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            if (RoleAuthorization::isSupervisor($user)) {
                $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
                $query->whereIn('employee_id', $allowedIds === [] ? [-1] : $allowedIds);
            } else {
                $selfEmployee = RoleAuthorization::resolveEmployee($user);
                if ($selfEmployee === null) {
                    return response()->json(['data' => []]);
                }
                $query->where('employee_id', $selfEmployee->id);
            }
        }

        if (! empty($filters['employeeId'])) {
            $query->where('employee_id', (int) $filters['employeeId']);
        }
        if (! empty($filters['status'])) {
            $query->where('status', $filters['status']);
        }
        if (! empty($filters['month'])) {
            $start = $filters['month'].'-01';
            $end = date('Y-m-t', strtotime($start));
            $query->whereBetween('date', [$start, $end]);
        }

        $records = $query->orderByDesc('date')->orderByDesc('id')->limit(300)->get();

        return response()->json([
            'data' => $records->map(fn (Overtime $ot) => $this->present($ot)),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'Read-only accounts cannot log overtime.');

        $input = $request->all();
        if (array_key_exists('employee_id', $input) && ! array_key_exists('employeeId', $input)) {
            $input['employeeId'] = $input['employee_id'];
        }
        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $hadEmployee = RoleAuthorization::resolveEmployee($user) !== null;
            $selfEmp = RoleAuthorization::resolveEmployee($user)
                ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
            $reqEmpId = $input['employeeId'] ?? null;
            if (
                $selfEmp !== null
                && (
                    empty($reqEmpId)
                    || (! Employee::query()->whereKey($reqEmpId)->exists() && ((string) $reqEmpId === (string) $user->id || ! $hadEmployee))
                )
            ) {
                $input['employeeId'] = $selfEmp->id;
            }
        }
        $request->replace($input);

        $data = $request->validate([
            'employeeId' => ['required', 'integer', 'exists:employees,id'],
            'date' => ['required', 'date_format:Y-m-d'],
            'hours' => ['required', 'numeric', 'min:0.25', 'max:24'],
            'rate' => ['required', 'numeric', 'min:0.01', 'max:250000'],
            'currency' => ['sometimes', 'string', 'max:10'],
            'notes' => ['nullable', 'string', 'max:1000'],
            'status' => ['sometimes', Rule::in(['pending', 'approved', 'rejected'])],
        ]);

        $employee = Employee::query()->findOrFail($data['employeeId']);
        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        $isSelf = $selfEmployee !== null && (int) $selfEmployee->id === (int) $employee->id;

        if (! $isHr) {
            if (RoleAuthorization::isSupervisor($user)) {
                $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
                abort_unless(in_array((int) $employee->id, $allowedIds, true), 403, 'Employee is outside your supervisory scope.');
            } else {
                abort_unless($isSelf, 403, 'You can only log overtime for your own employee record.');
            }
        }

        $requestedStatus = $data['status'] ?? 'pending';
        if (! $isHr || ($isSelf && $requestedStatus !== 'pending')) {
            $requestedStatus = 'pending';
        }

        $overtime = DB::transaction(function () use ($request, $user, $employee, $data, $requestedStatus): Overtime {
            $overtime = Overtime::create([
                'employee_id' => $employee->id,
                'date' => $data['date'],
                'hours' => round((float) $data['hours'], 2),
                'rate' => round((float) $data['rate'], 2),
                'currency' => strtoupper(trim((string) ($data['currency'] ?? 'NGN'))),
                'status' => $requestedStatus,
                'notes' => $data['notes'] ?? null,
                'approved_by' => $requestedStatus === 'approved' ? $user->id : null,
                'approved_at' => $requestedStatus === 'approved' ? now() : null,
            ]);

            AuditLogger::record($request, 'Attendance & Overtime', 'Logged overtime', $overtime->id, "{$employee->full_name} ({$data['date']})", null, "{$overtime->hours}h @ {$overtime->rate}");
            RealtimeEventService::publish('overtimes', 'INSERT', $overtime->id, ['employeeId' => $employee->id], (int) $user->id);

            return $overtime;
        });

        return response()->json([
            'data' => $this->present($overtime->load(['employee:id,staff_id,full_name,department_id,entity_id', 'employee.department:id,name', 'approver:id,name'])),
        ], 201);
    }

    public function update(Request $request, Overtime $overtime): JsonResponse
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'Read-only accounts cannot modify overtime.');

        $input = $request->all();
        if (array_key_exists('employee_id', $input) && ! array_key_exists('employeeId', $input)) {
            $input['employeeId'] = $input['employee_id'];
        }
        $request->replace($input);

        $data = $request->validate([
            'employeeId' => ['sometimes', 'integer', 'exists:employees,id'],
            'date' => ['sometimes', 'date_format:Y-m-d'],
            'hours' => ['sometimes', 'numeric', 'min:0.25', 'max:24'],
            'rate' => ['sometimes', 'numeric', 'min:0.01', 'max:250000'],
            'currency' => ['sometimes', 'string', 'max:10'],
            'notes' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'status' => ['sometimes', Rule::in(['pending', 'approved', 'rejected'])],
        ]);

        $updated = DB::transaction(function () use ($request, $user, $overtime, $data): Overtime {
            $locked = Overtime::query()->lockForUpdate()->findOrFail($overtime->id);
            $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
            $selfEmployee = RoleAuthorization::resolveEmployee($user);
            $isSelf = $selfEmployee !== null && (int) $selfEmployee->id === (int) $locked->employee_id;

            if (! $isHr) {
                if ($isSelf) {
                    abort_unless($locked->status === 'pending', 403, 'You can only edit your own pending overtime records.');
                } elseif (RoleAuthorization::isSupervisor($user)) {
                    $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
                    abort_unless(in_array((int) $locked->employee_id, $allowedIds, true), 403, 'Overtime record is outside your scope.');
                    abort_if(
                        $locked->status === 'approved' && (isset($data['hours']) || isset($data['rate']) || isset($data['date']) || isset($data['currency'])),
                        403,
                        'Approved overtime figures cannot be modified after approval.'
                    );
                } else {
                    abort(403, 'You can only edit your own pending overtime records.');
                }
            }

            if (isset($data['status']) && $data['status'] !== $locked->status) {
                abort_if($isSelf, 403, 'You cannot approve or reject your own overtime request.');
                abort_unless($isHr || RoleAuthorization::isSupervisor($user), 403, 'Only HR or an authorized supervisor can change overtime status.');
            }

            $nextStatus = $data['status'] ?? $locked->status;
            $previousStatus = $locked->status;

            $locked->update([
                'employee_id' => $isHr && isset($data['employeeId']) ? (int) $data['employeeId'] : $locked->employee_id,
                'date' => $data['date'] ?? $locked->date?->format('Y-m-d'),
                'hours' => isset($data['hours']) ? round((float) $data['hours'], 2) : $locked->hours,
                'rate' => isset($data['rate']) ? round((float) $data['rate'], 2) : $locked->rate,
                'currency' => isset($data['currency']) ? strtoupper(trim($data['currency'])) : ($locked->currency ?? 'NGN'),
                'notes' => array_key_exists('notes', $data) ? $data['notes'] : $locked->notes,
                'status' => $nextStatus,
                'approved_by' => in_array($nextStatus, ['approved', 'rejected'], true) ? $user->id : $locked->approved_by,
                'approved_at' => in_array($nextStatus, ['approved', 'rejected'], true) ? now() : $locked->approved_at,
            ]);

            AuditLogger::record($request, 'Attendance & Overtime', 'Updated overtime', $locked->id, "Overtime #{$locked->id}", $previousStatus, $nextStatus);
            RealtimeEventService::publish('overtimes', 'UPDATE', $locked->id, ['employeeId' => $locked->employee_id, 'status' => $nextStatus], (int) $user->id);

            return $locked;
        });

        return response()->json([
            'data' => $this->present($updated->load(['employee:id,staff_id,full_name,department_id,entity_id', 'employee.department:id,name', 'approver:id,name'])),
        ]);
    }

    public function destroy(Request $request, Overtime $overtime): JsonResponse
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'Read-only accounts cannot delete overtime.');

        DB::transaction(function () use ($request, $user, $overtime): void {
            $locked = Overtime::query()->lockForUpdate()->findOrFail($overtime->id);
            $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
            $selfEmployee = RoleAuthorization::resolveEmployee($user);
            $isSelf = $selfEmployee !== null && (int) $selfEmployee->id === (int) $locked->employee_id;

            abort_unless(
                $isHr || ($isSelf && $locked->status === 'pending'),
                403,
                'Only HR/Admin or the owner of a pending overtime record can delete it.'
            );

            $locked->delete();
            AuditLogger::record($request, 'Attendance & Overtime', 'Deleted overtime', $overtime->id, "Overtime #{$overtime->id}");
            RealtimeEventService::publish('overtimes', 'DELETE', $overtime->id, ['employeeId' => $locked->employee_id], (int) $user->id);
        });

        return response()->json(['message' => 'Overtime deleted successfully.']);
    }

    private function present(Overtime $ot): array
    {
        return [
            'id' => (string) $ot->id,
            'employeeId' => (string) $ot->employee_id,
            'employeeStaffId' => $ot->employee?->staff_id ?? '',
            'employeeName' => $ot->employee?->full_name ?? 'Staff Member',
            'departmentName' => $ot->employee?->department?->name ?? '',
            'date' => $ot->date?->format('Y-m-d'),
            'hours' => (float) $ot->hours,
            'rate' => (float) $ot->rate,
            'amount' => (float) $ot->amount,
            'currency' => $ot->currency ?? 'NGN',
            'status' => $ot->status,
            'notes' => $ot->notes,
            'approvedByName' => $ot->approver?->name,
            'approvedAt' => $ot->approved_at?->toISOString(),
        ];
    }
}
