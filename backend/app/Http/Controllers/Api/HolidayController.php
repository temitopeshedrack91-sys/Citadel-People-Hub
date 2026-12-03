<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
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
            $query->where('region', $filters['region']);
        }

        if (! empty($filters['year'])) {
            $year = (int) $filters['year'];
            $query->where(function ($sub) use ($year) {
                $sub->whereYear('from_date', $year)
                    ->orWhereYear('to_date', $year)
                    ->orWhere('recurring', true);
            });
        }

        if (! empty($filters['month'])) {
            $month = (int) $filters['month'];
            $query->where(function ($sub) use ($month) {
                $sub->whereMonth('from_date', $month)
                    ->orWhereMonth('to_date', $month)
                    ->orWhere(function ($span) use ($month) {
                        $span->whereMonth('from_date', '<', $month)
                            ->whereMonth('to_date', '>', $month);
                    });
            });
        }

        $holidays = $query->orderBy('from_date')->orderBy('id')->limit(300)->get();

        return response()->json([
            'data' => $holidays->map(fn (Holiday $h) => $this->present($h)),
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
        ]);

        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        $holiday = DB::transaction(function () use ($request, $user, $data, $isHr): Holiday {
            $holiday = Holiday::create([
                'user_id' => $user->id,
                'title' => $data['title'] ?? null,
                'from_date' => $data['from_date'],
                'to_date' => $data['to_date'],
                'note' => $data['note'] ?? null,
                'recurring' => (bool) ($data['recurring'] ?? false),
                'region' => $data['region'] ?? null,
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
        ]);

        $updated = DB::transaction(function () use ($request, $user, $holiday, $data): Holiday {
            $locked = Holiday::query()->lockForUpdate()->findOrFail($holiday->id);
            $fromDate = $data['from_date'] ?? $locked->from_date?->format('Y-m-d');
            $toDate = $data['to_date'] ?? $locked->to_date?->format('Y-m-d');
            abort_if($toDate < $fromDate, 422, 'The to_date must be on or after from_date.');

            $locked->update([
                'title' => array_key_exists('title', $data) ? $data['title'] : $locked->title,
                'from_date' => $fromDate,
                'to_date' => $toDate,
                'note' => array_key_exists('note', $data) ? $data['note'] : $locked->note,
                'recurring' => $data['recurring'] ?? $locked->recurring,
                'region' => array_key_exists('region', $data) ? $data['region'] : $locked->region,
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
        abort_if($year < 2000 || $year > 2100 || $month < 1 || $month > 12, 422, 'Invalid year or month.');

        $daysInMonth = Carbon::createFromDate($year, $month, 1)->daysInMonth;
        $approvedHolidays = Holiday::query()->where('is_approved', true)->get();

        $days = [];
        for ($day = 1; $day <= $daysInMonth; $day++) {
            $date = Carbon::createFromDate($year, $month, $day)->startOfDay();
            $matched = $approvedHolidays->first(function (Holiday $h) use ($date, $year) {
                $from = $h->from_date->copy()->startOfDay();
                $to = $h->to_date->copy()->startOfDay();
                if ($h->recurring) {
                    $from = Carbon::createFromDate($year, $from->month, min($from->day, Carbon::createFromDate($year, $from->month, 1)->daysInMonth))->startOfDay();
                    $to = Carbon::createFromDate($year, $to->month, min($to->day, Carbon::createFromDate($year, $to->month, 1)->daysInMonth))->startOfDay();
                }

                return $date->betweenIncluded($from, $to);
            });

            $days[$day] = $matched ? $this->present($matched) : null;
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

        return $input;
    }

    private function present(Holiday $h): array
    {
        return [
            'id' => (string) $h->id,
            'userId' => $h->user_id ? (string) $h->user_id : null,
            'createdBy' => $h->user?->name ?? 'HR Admin',
            'title' => $h->title ?: ($h->note ?: 'Public Holiday'),
            'fromDate' => $h->from_date?->format('Y-m-d'),
            'toDate' => $h->to_date?->format('Y-m-d'),
            'note' => $h->note ?? '',
            'recurring' => (bool) $h->recurring,
            'region' => $h->region ?? 'All Entities',
            'isApproved' => (bool) $h->is_approved,
            'approvedBy' => $h->approver?->name,
            'approvedAt' => $h->approved_at?->toISOString(),
            'createdAt' => $h->created_at?->toISOString(),
        ];
    }
}
