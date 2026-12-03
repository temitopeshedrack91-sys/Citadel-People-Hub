<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\Shift;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use App\Services\RealtimeEventService;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

class ShiftController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $role = RoleAuthorization::canonical($request->user()->role);
        abort_if($role === null, 403, 'Unauthorized access to work shifts.');

        $shifts = Shift::query()
            ->when(! $request->boolean('includeInactive'), fn ($q) => $q->where('is_active', true))
            ->withCount('employees')
            ->orderBy('name')
            ->get()
            ->map(fn (Shift $shift) => $this->present($shift));

        return response()->json(['data' => $shifts]);
    }

    public function store(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can create work shifts.');

        $input = $this->normalizeInput($request);
        $request->replace($input);

        $data = $request->validate([
            'name' => [
                'required',
                'string',
                'max:150',
                Rule::unique('shifts', 'name')->where(fn ($q) => $q->where('is_active', true)),
            ],
            'start_time' => ['required', 'string', 'max:20', 'regex:/^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/'],
            'end_time' => ['required', 'string', 'max:20', 'regex:/^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/'],
            'grace_in' => ['sometimes', 'integer', 'min:0', 'max:240'],
            'grace_out' => ['sometimes', 'integer', 'min:0', 'max:240'],
            'total_hours' => ['sometimes', 'nullable', 'numeric', 'min:0.5', 'max:24'],
        ]);

        $startTime = Carbon::parse($data['start_time'])->format('H:i:s');
        $endTime = Carbon::parse($data['end_time'])->format('H:i:s');
        $totalHours = isset($data['total_hours'])
            ? round((float) $data['total_hours'], 2)
            : Shift::computeDurationHours($startTime, $endTime);

        $shift = DB::transaction(function () use ($request, $data, $startTime, $endTime, $totalHours): Shift {
            $shift = Shift::create([
                'name' => trim($data['name']),
                'start_time' => $startTime,
                'end_time' => $endTime,
                'grace_in' => (int) ($data['grace_in'] ?? 0),
                'grace_out' => (int) ($data['grace_out'] ?? 0),
                'total_hours' => $totalHours,
                'is_active' => true,
            ]);

            AuditLogger::record($request, 'Attendance & Shifts', 'Created shift', $shift->id, $shift->name, null, "{$startTime}-{$endTime}");
            RealtimeEventService::publish('shifts', 'INSERT', $shift->id, ['name' => $shift->name], (int) $request->user()->id);

            return $shift;
        });

        return response()->json(['data' => $this->present($shift->loadCount('employees'))], 201);
    }

    public function update(Request $request, Shift $shift): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can update work shifts.');

        $input = $this->normalizeInput($request);
        $request->replace($input);

        $data = $request->validate([
            'name' => [
                'sometimes',
                'string',
                'max:150',
                Rule::unique('shifts', 'name')->ignore($shift->id)->where(fn ($q) => $q->where('is_active', true)),
            ],
            'start_time' => ['sometimes', 'string', 'max:20', 'regex:/^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/'],
            'end_time' => ['sometimes', 'string', 'max:20', 'regex:/^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/'],
            'grace_in' => ['sometimes', 'integer', 'min:0', 'max:240'],
            'grace_out' => ['sometimes', 'integer', 'min:0', 'max:240'],
            'total_hours' => ['sometimes', 'nullable', 'numeric', 'min:0.5', 'max:24'],
            'is_active' => ['sometimes', 'boolean'],
        ]);

        $updated = DB::transaction(function () use ($request, $shift, $data): Shift {
            $locked = Shift::query()->lockForUpdate()->findOrFail($shift->id);
            $startTime = isset($data['start_time']) ? Carbon::parse($data['start_time'])->format('H:i:s') : $locked->start_time;
            $endTime = isset($data['end_time']) ? Carbon::parse($data['end_time'])->format('H:i:s') : $locked->end_time;
            $totalHours = array_key_exists('total_hours', $data) && $data['total_hours'] !== null
                ? round((float) $data['total_hours'], 2)
                : Shift::computeDurationHours($startTime, $endTime);

            $locked->update([
                'name' => isset($data['name']) ? trim($data['name']) : $locked->name,
                'start_time' => $startTime,
                'end_time' => $endTime,
                'grace_in' => (int) ($data['grace_in'] ?? $locked->grace_in),
                'grace_out' => (int) ($data['grace_out'] ?? $locked->grace_out),
                'total_hours' => $totalHours,
                'is_active' => $data['is_active'] ?? $locked->is_active,
            ]);

            AuditLogger::record($request, 'Attendance & Shifts', 'Updated shift', $locked->id, $locked->name);
            RealtimeEventService::publish('shifts', 'UPDATE', $locked->id, ['name' => $locked->name], (int) $request->user()->id);

            return $locked;
        });

        return response()->json(['data' => $this->present($updated->loadCount('employees'))]);
    }

    public function destroy(Request $request, Shift $shift): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can delete work shifts.');

        DB::transaction(function () use ($request, $shift): void {
            $locked = Shift::query()->lockForUpdate()->findOrFail($shift->id);
            $locked->update(['is_active' => false]);
            Employee::query()->where('shift_id', $locked->id)->update(['shift_id' => null]);

            AuditLogger::record($request, 'Attendance & Shifts', 'Deactivated shift', $locked->id, $locked->name, 'active', 'inactive');
            RealtimeEventService::publish('shifts', 'DELETE', $locked->id, ['name' => $locked->name], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Shift deactivated successfully.']);
    }

    private function normalizeInput(Request $request): array
    {
        $input = $request->all();
        if (array_key_exists('startTime', $input) && ! array_key_exists('start_time', $input)) {
            $input['start_time'] = $input['startTime'];
        }
        if (array_key_exists('endTime', $input) && ! array_key_exists('end_time', $input)) {
            $input['end_time'] = $input['endTime'];
        }
        if (array_key_exists('graceIn', $input) && ! array_key_exists('grace_in', $input)) {
            $input['grace_in'] = $input['graceIn'];
        }
        if (array_key_exists('graceOut', $input) && ! array_key_exists('grace_out', $input)) {
            $input['grace_out'] = $input['graceOut'];
        }
        if (array_key_exists('totalHours', $input) && ! array_key_exists('total_hours', $input)) {
            $input['total_hours'] = $input['totalHours'];
        }
        if (array_key_exists('isActive', $input) && ! array_key_exists('is_active', $input)) {
            $input['is_active'] = $input['isActive'];
        }

        return $input;
    }

    private function present(Shift $shift): array
    {
        return [
            'id' => (string) $shift->id,
            'name' => $shift->name,
            'startTime' => substr((string) $shift->start_time, 0, 5),
            'endTime' => substr((string) $shift->end_time, 0, 5),
            'start_time' => $shift->start_time,
            'end_time' => $shift->end_time,
            'graceIn' => (int) $shift->grace_in,
            'graceOut' => (int) $shift->grace_out,
            'totalHours' => (float) ($shift->total_hours ?? Shift::computeDurationHours((string) $shift->start_time, (string) $shift->end_time)),
            'isActive' => (bool) $shift->is_active,
            'employeesCount' => (int) ($shift->employees_count ?? 0),
        ];
    }
}
