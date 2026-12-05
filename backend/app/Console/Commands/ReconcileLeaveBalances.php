<?php

namespace App\Console\Commands;

use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\LeaveCategory;
use App\Models\LeaveRequest;
use App\Models\AuditLog;
use Carbon\Carbon;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

class ReconcileLeaveBalances extends Command
{
    protected $signature = 'leave:reconcile-balances {--year= : Year to reconcile (defaults to current year)}
        {--fix : Write corrected values to the balance table}';

    protected $description = 'Recompute leave balances from approved leave requests and report or fix discrepancies.';

    public function handle(): int
    {
        $year = (int) ($this->option('year') ?? date('Y'));
        $fix = (bool) $this->option('fix');

        $categories = LeaveCategory::query()->where('is_active', true)->pluck('id', 'id');

        $discrepancies = 0;
        $checked = 0;

        $employees = Employee::query()
            ->whereIn('status', ['Active', 'Probation', 'Confirmed', 'On Leave'])
            ->get();

        foreach ($employees as $employee) {
            foreach ($categories as $categoryId) {
                $balance = EmployeeLeaveBalance::query()
                    ->where('employee_id', $employee->id)
                    ->where('leave_category_id', $categoryId)
                    ->where('year', $year)
                    ->lockForUpdate()
                    ->first();

                if ($balance === null) {
                    continue;
                }

                $computedUsed = $this->computeApprovedUsedDays((int) $employee->id, (int) $categoryId, $year);
                $computedPending = $this->computePendingDays((int) $employee->id, (int) $categoryId, $year);

                $storedUsed = (float) $balance->used_days;
                $storedPending = (float) $balance->pending_days;
                $storedTotal = (float) $balance->total_days;

                $expectedRemaining = max(0, $storedTotal - $computedUsed - $computedPending);
                $storedRemaining = (float) $balance->remaining_days;

                $checked++;

                $usedDiffers = abs($computedUsed - $storedUsed) > 0.001;
                $pendingDiffers = abs($computedPending - $storedPending) > 0.001;
                $remainingDiffers = abs($expectedRemaining - $storedRemaining) > 0.001;

                if (! $usedDiffers && ! $pendingDiffers && ! $remainingDiffers) {
                    continue;
                }

                $discrepancies++;

                $previous = "used={$storedUsed}, pending={$storedPending}, remaining={$storedRemaining}";
                $new = "used={$computedUsed}, pending={$computedPending}, remaining={$expectedRemaining}";

                $this->warn("Employee {$employee->staff_id} ({$employee->full_name}) category {$categoryId} year {$year}: {$previous} => {$new}");

                if ($fix) {
                    $balance->used_days = $computedUsed;
                    $balance->pending_days = $computedPending;
                    $balance->remaining_days = $expectedRemaining;
                    $balance->save();

                    AuditLog::create([
                        'user_id' => null,
                        'user_name' => 'System',
                        'user_role' => 'SYSTEM',
                        'module' => 'Leave Management',
                        'action' => 'Balance Reconciliation',
                        'record_affected_id' => (string) $balance->id,
                        'record_affected_title' => "Employee {$employee->staff_id} Category {$categoryId} Year {$year}",
                        'previous_value' => $previous,
                        'new_value' => $new,
                        'ip_address' => '127.0.0.1',
                        'user_agent' => 'artisan leave:reconcile-balances',
                        'severity' => 'Warning',
                    ]);
                }
            }
        }

        if ($fix) {
            $this->info("Reconciliation complete. Checked {$checked} balance rows, corrected {$discrepancies} discrepancy(ies) for year {$year}.");
        } else {
            $this->info("Reconciliation complete. Checked {$checked} balance rows, found {$discrepancies} discrepancy(ies) for year {$year}. Run with --fix to apply corrections.");
        }

        return self::SUCCESS;
    }

    private function computeApprovedUsedDays(int $employeeId, int $categoryId, int $year): float
    {
        $requests = LeaveRequest::query()
            ->where('employee_id', $employeeId)
            ->where('leave_type', $this->categoryName($categoryId))
            ->where('status', 'Approved')
            ->where('approval_stage', 'COMPLETE')
            ->get();

        $total = 0.0;
        foreach ($requests as $request) {
            $buckets = $this->splitDaysByYear(
                $request->start_date->format('Y-m-d'),
                $request->end_date->format('Y-m-d'),
                (int) $request->total_days
            );
            $total += (float) ($buckets[$year] ?? 0);
        }

        return $total;
    }

    private function computePendingDays(int $employeeId, int $categoryId, int $year): float
    {
        $requests = LeaveRequest::query()
            ->where('employee_id', $employeeId)
            ->where('leave_type', $this->categoryName($categoryId))
            ->whereIn('status', ['Submitted', 'Pending', 'Pending Review'])
            ->get();

        $total = 0.0;
        foreach ($requests as $request) {
            $buckets = $this->splitDaysByYear(
                $request->start_date->format('Y-m-d'),
                $request->end_date->format('Y-m-d'),
                (int) $request->total_days
            );
            $total += (float) ($buckets[$year] ?? 0);
        }

        return $total;
    }

    private function categoryName(int $categoryId): string
    {
        $category = \App\Models\LeaveCategory::query()->find($categoryId);
        return $category ? (string) $category->name : '';
    }

    private function splitDaysByYear(string $startDate, string $endDate, int $requestedDays): array
    {
        $start = Carbon::createFromFormat('Y-m-d', $startDate)->startOfDay();
        $end = Carbon::createFromFormat('Y-m-d', $endDate)->startOfDay();

        if ($start->year === $end->year) {
            return [$start->year => $requestedDays];
        }

        $rawCounts = [];
        $cursor = $start->copy();
        while ($cursor->lte($end)) {
            $y = (int) $cursor->year;
            $rawCounts[$y] = ($rawCounts[$y] ?? 0) + 1;
            $cursor->addDay();
        }

        $totalInclusive = array_sum($rawCounts);
        if ($totalInclusive <= 0 || $requestedDays === $totalInclusive) {
            return $rawCounts;
        }

        $allocated = [];
        $remaining = $requestedDays;
        $years = array_keys($rawCounts);
        $lastIdx = count($years) - 1;
        foreach ($years as $idx => $y) {
            if ($idx === $lastIdx) {
                $allocated[$y] = max(0, $remaining);
            } else {
                $share = min($remaining, (int) round(($rawCounts[$y] / $totalInclusive) * $requestedDays));
                $allocated[$y] = $share;
                $remaining -= $share;
            }
        }

        return array_filter($allocated, fn (int $d) => $d > 0);
    }
}
