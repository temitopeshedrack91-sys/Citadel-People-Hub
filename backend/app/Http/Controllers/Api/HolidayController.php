<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Entity;
use App\Models\Holiday;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class HolidayController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $role = RoleAuthorization::canonical($user->role);
        abort_if($role === null, 403, 'Unauthorized.');

        $filters = $request->validate([
            'year' => ['sometimes', 'integer', 'min:2000', 'max:2100'],
            'month' => ['sometimes', 'integer', 'min:1', 'max:12'],
            'region' => ['sometimes', 'nullable', 'string', 'max:120'],
            'approvedOnly' => ['sometimes', 'boolean'],
        ]);

        $query = Holiday::query()->with(['user:id,name', 'approver:id,name']);

        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $query->where(function ($sub) use ($user) {
                $sub->where('is_approved', true)->orWhere('user_id', $user->id);
            });
        } elseif ($request->boolean('approvedOnly')) {
            $query->where('is_approved', true);
        }

        if (! empty($filters['region'])) {
            $region = strtolower(trim($filters['region']));
            $query->where(function ($sub) use ($region) {
                $sub->whereNull('region')
                    ->orWhereRaw('LOWER(region) = ?', [$region])
                    ->orWhereRaw("LOWER(region) IN ('all', 'all entities')");
            });
        }

        $targetYear = isset($filters['year']) ? (int) $filters['year'] : null;
        $targetMonth = isset($filters['month']) ? (int) $filters['month'] : null;

        $holidays = $query->orderBy('from_date')->orderBy('id')->limit(300)->get()->filter(function (Holiday $holiday) use ($targetYear, $targetMonth): bool {
            if ($targetYear === null && $targetMonth === null) {
                return true;
            }

            if ($targetYear !== null && $targetMonth !== null) {
                $monthStart = Carbon::createFromDate($targetYear, $targetMonth, 1)->format('Y-m-d');
                $monthEnd = Carbon::createFromDate($targetYear, $targetMonth, 1)->endOfMonth()->format('Y-m-d');
                $yearsToCheck = $holiday->recurring ? [$targetYear - 1, $targetYear] : [(int) $holiday->from_date->year];
                foreach ($yearsToCheck as $yr) {
                    [$projFrom, $projTo] = $holiday->projectedBoundsForYear((int) $yr);
                    if ($projFrom <= $monthEnd && $projTo >= $monthStart) {
                        return true;
                    }
                }

                return false;
            }

            if ($targetYear !== null) {
                if ($holiday->recurring) {
                    return true;
                }
                $yearStart = sprintf('%04d-01-01', $targetYear);
                $yearEnd = sprintf('%04d-12-31', $targetYear);

                return $holiday->from_date->format('Y-m-d') <= $yearEnd && $holiday->to_date->format('Y-m-d') >= $yearStart;
            }

            $probeYear = (int) $holiday->from_date->year;
            $probeYears = $holiday->recurring ? [$probeYear - 1, $probeYear] : range((int) $holiday->from_date->year, (int) $holiday->to_date->year);
            foreach ($probeYears as $yr) {
                $monthStart = Carbon::createFromDate((int) $yr, $targetMonth, 1)->format('Y-m-d');
                $monthEnd = Carbon::createFromDate((int) $yr, $targetMonth, 1)->endOfMonth()->format('Y-m-d');
                [$projFrom, $projTo] = $holiday->projectedBoundsForYear((int) $yr);
                if ($projFrom <= $monthEnd && $projTo >= $monthStart) {
                    return true;
                }
            }

            return false;
        })->values();

        return response()->json([
            'data' => $holidays->map(fn (Holiday $h) => $this->present($h, $targetYear)),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot create holidays.');

        $input = $this->normalizeInput($request);
        $request->replace($input);

        $data = $request->validate([
            'title' => ['nullable', 'string', 'max:180'],
            'from_date' => ['required', 'date_format:Y-m-d'],
            'to_date' => ['required', 'date_format:Y-m-d', 'after_or_equal:from_date'],
            'note' => ['nullable', 'string', 'max:2000'],
            'recurring' => ['sometimes', 'boolean'],
            'region' => ['nullable', 'string', 'max:120'],
            'entity_id' => ['nullable', 'string', 'max:60'],
            'country_code' => ['nullable', 'string', 'size:2'],
        ]);

        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        $holiday = DB::transaction(function () use ($request, $user, $data, $isHr): Holiday {
            $resolvedEntityId = ! empty($data['entity_id']) ? Entity::resolveStoredEntityId((string) $data['entity_id']) : null;
            $holiday = Holiday::create([
                'user_id' => $user->id,
                'title' => $data['title'] ?? null,
                'from_date' => $data['from_date'],
                'to_date' => $data['to_date'],
                'note' => $data['note'] ?? null,
                'recurring' => (bool) ($data['recurring'] ?? false),
                'region' => $data['region'] ?? null,
                'entity_id' => $resolvedEntityId,
                'country_code' => ! empty($data['country_code']) ? strtoupper((string) $data['country_code']) : null,
                'is_approved' => $isHr,
                'approved_by' => $isHr ? $user->id : null,
                'approved_at' => $isHr ? now() : null,
            ]);

            AuditLogger::record($request, 'Calendar & Holidays', 'Created holiday', $holiday->id, $holiday->title ?: ($holiday->note ?: $holiday->from_date->format('Y-m-d')), null, $isHr ? 'Approved' : 'Pending');
            RealtimeEventService::publish('holidays', 'INSERT', $holiday->id, ['isApproved' => $isHr], (int) $user->id);

            return $holiday;
        });

        return response()->json([
            'data' => $this->present($holiday->load(['user:id,name', 'approver:id,name'])),
        ], 201);
    }

    public function update(Request $request, Holiday $holiday): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot edit holidays.');

        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        abort_unless(
            $isHr || ((int) $holiday->user_id === (int) $user->id && ! $holiday->is_approved),
            403,
            'Only HR/Admin or the creator of a pending holiday can update it.'
        );

        $input = $this->normalizeInput($request);
        $request->replace($input);

        $data = $request->validate([
            'title' => ['sometimes', 'nullable', 'string', 'max:180'],
            'from_date' => ['sometimes', 'date_format:Y-m-d'],
            'to_date' => ['sometimes', 'date_format:Y-m-d'],
            'note' => ['sometimes', 'nullable', 'string', 'max:2000'],
            'recurring' => ['sometimes', 'boolean'],
            'region' => ['sometimes', 'nullable', 'string', 'max:120'],
            'entity_id' => ['sometimes', 'nullable', 'string', 'max:60'],
            'country_code' => ['sometimes', 'nullable', 'string', 'size:2'],
        ]);

        $updated = DB::transaction(function () use ($request, $user, $holiday, $data): Holiday {
            $locked = Holiday::query()->lockForUpdate()->findOrFail($holiday->id);
            $fromDate = $data['from_date'] ?? $locked->from_date?->format('Y-m-d');
            $toDate = $data['to_date'] ?? $locked->to_date?->format('Y-m-d');
            abort_if($toDate < $fromDate, 422, 'The to_date must be on or after from_date.');

            $resolvedEntityId = array_key_exists('entity_id', $data)
                ? (! empty($data['entity_id']) ? Entity::resolveStoredEntityId((string) $data['entity_id']) : null)
                : $locked->entity_id;
            $resolvedCountry = array_key_exists('country_code', $data)
                ? (! empty($data['country_code']) ? strtoupper((string) $data['country_code']) : null)
                : $locked->country_code;

            $locked->update([
                'title' => array_key_exists('title', $data) ? $data['title'] : $locked->title,
                'from_date' => $fromDate,
                'to_date' => $toDate,
                'note' => array_key_exists('note', $data) ? $data['note'] : $locked->note,
                'recurring' => $data['recurring'] ?? $locked->recurring,
                'region' => array_key_exists('region', $data) ? $data['region'] : $locked->region,
                'entity_id' => $resolvedEntityId,
                'country_code' => $resolvedCountry,
            ]);

            AuditLogger::record($request, 'Calendar & Holidays', 'Updated holiday', $locked->id, $locked->title ?: ($locked->note ?: $fromDate));
            RealtimeEventService::publish('holidays', 'UPDATE', $locked->id, [], (int) $user->id);

            return $locked;
        });

        return response()->json([
            'data' => $this->present($updated->load(['user:id,name', 'approver:id,name'])),
        ]);
    }

    public function approve(Request $request, Holiday $holiday): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($user), 403, 'Only HR or Admin can approve holidays.');

        $approved = DB::transaction(function () use ($request, $user, $holiday): Holiday {
            $locked = Holiday::query()->lockForUpdate()->findOrFail($holiday->id);
            $locked->update([
                'is_approved' => true,
                'approved_by' => $user->id,
                'approved_at' => now(),
            ]);

            AuditLogger::record($request, 'Calendar & Holidays', 'Approved holiday', $locked->id, $locked->title ?: ($locked->note ?: 'Holiday'), 'Pending', 'Approved');
            RealtimeEventService::publish('holidays', 'UPDATE', $locked->id, ['isApproved' => true], (int) $user->id);

            return $locked;
        });

        return response()->json([
            'data' => $this->present($approved->load(['user:id,name', 'approver:id,name'])),
        ]);
    }

    public function destroy(Request $request, Holiday $holiday): JsonResponse
    {
        $user = $request->user();
        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        abort_unless(
            $isHr || ((int) $holiday->user_id === (int) $user->id && ! $holiday->is_approved),
            403,
            'Only HR/Admin or the creator of a pending holiday can delete it.'
        );

        DB::transaction(function () use ($request, $user, $holiday): void {
            $locked = Holiday::query()->lockForUpdate()->findOrFail($holiday->id);
            $title = $locked->title ?: ($locked->note ?: 'Holiday');
            $locked->delete();

            AuditLogger::record($request, 'Calendar & Holidays', 'Deleted holiday', $holiday->id, $title);
            RealtimeEventService::publish('holidays', 'DELETE', $holiday->id, [], (int) $user->id);
        });

        return response()->json(['message' => 'Holiday deleted successfully.']);
    }

    public function myHoliday(Request $request, int $year, int $month): JsonResponse
    {
        $role = RoleAuthorization::canonical($request->user()->role);
        abort_if($role === null || $role === 'VIEWER', 403, 'You are not authorized to access the holiday calendar.');
        abort_if($year < 2000 || $year > 2100 || $month < 1 || $month > 12, 422, 'Invalid year or month.');

        $daysInMonth = Carbon::createFromDate($year, $month, 1)->daysInMonth;
        $approvedHolidays = Holiday::query()->where('is_approved', true)->get();

        $days = [];
        for ($day = 1; $day <= $daysInMonth; $day++) {
            $dateStr = Carbon::createFromDate($year, $month, $day)->format('Y-m-d');
            $matched = $approvedHolidays->first(function (Holiday $h) use ($dateStr, $year) {
                $yearsToCheck = $h->recurring ? [$year - 1, $year] : [(int) $h->from_date->year];
                foreach ($yearsToCheck as $yr) {
                    [$projFrom, $projTo] = $h->projectedBoundsForYear((int) $yr);
                    if ($dateStr >= $projFrom && $dateStr <= $projTo) {
                        return true;
                    }
                }

                return false;
            });

            $days[$day] = $matched ? $this->present($matched, $year) : null;
        }

        return response()->json([
            'data' => [
                'year' => $year,
                'month' => $month,
                'days' => $days,
            ],
        ]);
    }

    private function normalizeInput(Request $request): array
    {
        $input = $request->all();
        if (array_key_exists('fromDate', $input) && ! array_key_exists('from_date', $input)) {
            $input['from_date'] = $input['fromDate'];
        }
        if (array_key_exists('toDate', $input) && ! array_key_exists('to_date', $input)) {
            $input['to_date'] = $input['toDate'];
        }
        if (array_key_exists('entityId', $input) && ! array_key_exists('entity_id', $input)) {
            $input['entity_id'] = $input['entityId'];
        }
        if (array_key_exists('countryCode', $input) && ! array_key_exists('country_code', $input)) {
            $input['country_code'] = $input['countryCode'];
        }

        return $input;
    }

    private function present(Holiday $h, ?int $targetYear = null): array
    {
        [$fromDate, $toDate] = ($targetYear !== null && $h->recurring)
            ? $h->projectedBoundsForYear($targetYear)
            : [$h->from_date?->format('Y-m-d'), $h->to_date?->format('Y-m-d')];

        return [
            'id' => (string) $h->id,
            'userId' => $h->user_id ? (string) $h->user_id : null,
            'createdBy' => $h->user?->name ?? 'HR Admin',
            'title' => $h->title ?: ($h->note ?: 'Public Holiday'),
            'fromDate' => $fromDate,
            'toDate' => $toDate,
            'originalFromDate' => $h->from_date?->format('Y-m-d'),
            'originalToDate' => $h->to_date?->format('Y-m-d'),
            'note' => $h->note ?? '',
            'recurring' => (bool) $h->recurring,
            'region' => $h->region ?? 'All Entities',
            'entityId' => $h->entity_id ? (string) $h->entity_id : null,
            'countryCode' => $h->country_code ? strtoupper((string) $h->country_code) : null,
            'isApproved' => (bool) $h->is_approved,
            'approvedBy' => $h->approver?->name,
            'approvedAt' => $h->approved_at?->toISOString(),
            'createdAt' => $h->created_at?->toISOString(),
        ];
    }
}
