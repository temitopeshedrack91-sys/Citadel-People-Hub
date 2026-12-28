<?php

namespace App\Repositories;

use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\Entity;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\LeaveRequest;
use Illuminate\Database\Eloquent\Collection;

/**
 * Data access layer for leave requests, leave categories, policies, and balances.
 */
class LeaveRepository
{
    public function hasOverlappingActiveLeave(int $employeeId, string $startDate, string $endDate, ?int $excludeLeaveId = null): bool
    {
        return LeaveRequest::query()
            ->where('employee_id', $employeeId)
            ->whereNotIn('status', ['Cancelled', 'Rejected', 'Requires Correction'])
            ->when($excludeLeaveId !== null, fn ($q) => $q->whereKeyNot($excludeLeaveId))
            ->where(function ($query) use ($startDate, $endDate) {
                $query->where('start_date', '<=', $endDate)
                    ->where('end_date', '>=', $startDate);
            })
            ->exists();
    }

    public function findCategoryByName(string $name, bool $onlyActive = false): ?LeaveCategory
    {
        return LeaveCategory::query()
            ->where('name', $name)
            ->when($onlyActive, fn ($q) => $q->where('is_active', true))
            ->first();
    }

    public function findLockedBalance(int $employeeId, int $leaveCategoryId, int $year): ?EmployeeLeaveBalance
    {
        return EmployeeLeaveBalance::query()
            ->where('employee_id', $employeeId)
            ->where('leave_category_id', $leaveCategoryId)
            ->where('year', $year)
            ->lockForUpdate()
            ->first();
    }

    /**
     * LVE-03: Resolve the most specific active LeavePolicy for a category & employee scope:
     *   1. Entity + Country override
     *   2. Entity-specific override
     *   3. Country-specific override
     *   4. Global default (entity_id IS NULL AND country_code IS NULL)
     */
    public function resolveEffectivePolicy(
        int $leaveCategoryId,
        ?string $entityId = null,
        ?string $countryCode = null,
        ?string $asOfDate = null
    ): ?LeavePolicy {
        $asOf = $asOfDate ?: now()->toDateString();
        $entityAliases = $entityId !== null && trim($entityId) !== '' ? Entity::matchingEntityIds($entityId) : [];
        $countryUpper = $countryCode !== null && trim($countryCode) !== '' ? strtoupper(trim($countryCode)) : null;

        $candidates = LeavePolicy::query()
            ->where('leave_category_id', $leaveCategoryId)
            ->where('is_active', true)
            ->where(fn ($q) => $q->whereNull('effective_from')->orWhereDate('effective_from', '<=', $asOf))
            ->where(fn ($q) => $q->whereNull('effective_to')->orWhereDate('effective_to', '>=', $asOf))
            ->orderByDesc('effective_year')
            ->orderByDesc('id')
            ->get();

        if ($candidates->isEmpty()) {
            return null;
        }

        $best = null;
        $bestScore = -1;

        foreach ($candidates as $policy) {
            $hasEntity = ! empty($policy->entity_id);
            $hasCountry = ! empty($policy->country_code);

            if ($hasEntity && ($entityAliases === [] || ! in_array((string) $policy->entity_id, $entityAliases, true))) {
                continue;
            }
            if ($hasCountry && ($countryUpper === null || strtoupper((string) $policy->country_code) !== $countryUpper)) {
                continue;
            }

            $score = ($hasEntity ? 2 : 0) + ($hasCountry ? 1 : 0);
            if ($score > $bestScore) {
                $best = $policy;
                $bestScore = $score;
            }
        }

        return $best;
    }

    public function findOrProvisionBalance(
        int $employeeId,
        int $leaveCategoryId,
        int $year,
        ?Employee $employee = null
    ): ?EmployeeLeaveBalance {
        $balance = $this->findLockedBalance($employeeId, $leaveCategoryId, $year);
        if ($balance !== null) {
            return $balance;
        }

        $emp = $employee ?? Employee::query()->with('entity')->find($employeeId);
        $country = $emp?->work_country ?: $emp?->entity?->country_code;
        $policy = $this->resolveEffectivePolicy($leaveCategoryId, $emp?->entity_id, $country, "{$year}-01-01");

        if ($policy === null) {
            return null;
        }

        return EmployeeLeaveBalance::create([
            'employee_id' => $employeeId,
            'leave_category_id' => $leaveCategoryId,
            'year' => $year,
            'total_days' => (float) $policy->days_allowed,
            'used_days' => 0,
            'pending_days' => 0,
            'remaining_days' => (float) $policy->days_allowed,
        ]);
    }

    /** @return Collection<int, LeaveRequest> */
    public function listScopedRequests(
        ?array $allowedEmployeeIds,
        int $limit = 500,
        ?int $viewerEmployeeId = null,
        ?int $cursorId = null,
        ?string $statusFilter = null,
        ?string $search = null
    ): Collection {
        $query = LeaveRequest::query()->with(['employee.supervisor']);
        $this->applyScopeAndSearch($query, $allowedEmployeeIds, $viewerEmployeeId, $search);

        $normalizedStatus = $statusFilter !== null ? trim($statusFilter) : '';
        if ($normalizedStatus !== '' && $normalizedStatus !== 'all') {
            $managerStages = ['MANAGER', 'LINE_MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD'];
            $pendingStatuses = ['Pending', 'Pending Review', 'Submitted'];

            match ($normalizedStatus) {
                'pending' => $query->whereIn('status', $pendingStatuses),
                'manager_stage' => $query->whereIn('status', $pendingStatuses)->whereIn('approval_stage', $managerStages),
                'hr_stage' => $query->whereIn('status', $pendingStatuses)->where('approval_stage', 'HR'),
                'approved' => $query->where('status', 'Approved'),
                'rejected' => $query->where('status', 'Rejected'),
                default => $query->where('status', $normalizedStatus),
            };
        }

        if ($cursorId !== null) {
            $cursorRecord = LeaveRequest::query()->select(['id', 'applied_date'])->find($cursorId);
            if ($cursorRecord !== null && $cursorRecord->applied_date !== null) {
                $cursorAppliedDate = $cursorRecord->getRawOriginal('applied_date') ?? $cursorRecord->applied_date;
                $query->where(function ($sub) use ($cursorAppliedDate, $cursorId) {
                    $sub->where('applied_date', '<', $cursorAppliedDate)
                        ->orWhere(function ($tie) use ($cursorAppliedDate, $cursorId) {
                            $tie->where('applied_date', '=', $cursorAppliedDate)
                                ->where('id', '<', $cursorId);
                        });
                });
            } else {
                $query->where('id', '<', $cursorId);
            }
        }

        return $query->orderByDesc('applied_date')->orderByDesc('id')->limit($limit)->get();
    }

    /** @return array<string, int> */
    public function countScopedByBucket(?array $allowedEmployeeIds, ?int $viewerEmployeeId = null, ?string $search = null): array
    {
        $query = LeaveRequest::query();
        $this->applyScopeAndSearch($query, $allowedEmployeeIds, $viewerEmployeeId, $search);

        $rows = $query
            ->selectRaw('status, approval_stage, COUNT(*) as aggregate')
            ->groupBy('status', 'approval_stage')
            ->get();

        $counts = [
            'all' => 0,
            'pending' => 0,
            'manager_stage' => 0,
            'hr_stage' => 0,
            'approved' => 0,
            'rejected' => 0,
        ];

        $pendingStatuses = ['Pending', 'Pending Review', 'Submitted'];
        $managerStages = ['MANAGER', 'LINE_MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD'];

        foreach ($rows as $row) {
            $count = (int) $row->aggregate;
            $status = (string) $row->status;
            $stage = (string) ($row->approval_stage ?? '');

            $counts['all'] += $count;
            if ($status === 'Approved') {
                $counts['approved'] += $count;
            } elseif ($status === 'Rejected') {
                $counts['rejected'] += $count;
            } elseif (in_array($status, $pendingStatuses, true)) {
                $counts['pending'] += $count;
                if ($stage === 'HR') {
                    $counts['hr_stage'] += $count;
                } elseif (in_array($stage, $managerStages, true)) {
                    $counts['manager_stage'] += $count;
                }
            }
        }

        return $counts;
    }

    private function applyScopeAndSearch($query, ?array $allowedEmployeeIds, ?int $viewerEmployeeId, ?string $search): void
    {
        if ($allowedEmployeeIds !== null) {
            if ($allowedEmployeeIds === [] && $viewerEmployeeId === null) {
                $query->whereRaw('1 = 0');
            } else {
                $query->where(function ($sub) use ($allowedEmployeeIds, $viewerEmployeeId) {
                    if ($allowedEmployeeIds !== []) {
                        $sub->whereIn('employee_id', $allowedEmployeeIds);
                    }
                    if ($viewerEmployeeId !== null) {
                        $sub->orWhere('manager_id', (string) $viewerEmployeeId);
                    }
                });
            }
        }

        $term = trim((string) $search);
        if ($term !== '') {
            $escaped = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], mb_strtolower($term));
            $like = "%{$escaped}%";
            $query->where(function ($sub) use ($like) {
                $sub->whereRaw('LOWER(employee_name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(leave_type) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(department_name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(employee_staff_id) LIKE ?', [$like]);
            });
        }
    }

    /** @return Collection<int, LeaveRequest> */
    public function listCalendarLeaves(?array $allowedEmployeeIds, ?string $startDate = null, ?string $endDate = null): Collection
    {
        $query = LeaveRequest::query()
            ->with(['employee'])
            ->whereNotIn('status', ['Rejected', 'Cancelled', 'Requires Correction']);

        if ($allowedEmployeeIds !== null) {
            if ($allowedEmployeeIds === []) {
                $query->whereRaw('1 = 0');
            } else {
                $query->whereIn('employee_id', $allowedEmployeeIds);
            }
        }

        if ($startDate !== null) {
            $query->where('end_date', '>=', $startDate);
        }

        if ($endDate !== null) {
            $query->where('start_date', '<=', $endDate);
        }

        return $query->orderBy('start_date')->limit(500)->get();
    }
}
