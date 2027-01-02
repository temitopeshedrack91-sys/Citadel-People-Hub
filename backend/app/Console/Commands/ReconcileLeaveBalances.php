<?php

namespace App\Console\Commands;

use App\Models\AuditLog;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\LeaveRequest;
use App\Services\WorkingDayCalculator;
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

        $categories = LeaveCategory::query()->where('is_active', true)->pluck('name', 'id');

        $discrepancies = 0;
        $checked = 0;

        $employees = Employee::query()
            ->with('entity')
            ->whereIn('status', ['Active', 'Probation', 'Confirmed', 'On Leave'])
            ->get();

        foreach ($employees as $employee) {
            foreach ($categories as $categoryId => $categoryName) {
                $result = DB::transaction(function () use ($employee, $categoryId, $categoryName, $year, $fix): ?array {
                    $balance = EmployeeLeaveBalance::query()
                        ->where('employee_id', $employee->id)
                        ->where('leave_category_id', $categoryId)
                        ->where('year', $year)
                        ->lockForUpdate()
                        ->first();

                    if ($balance === null) {
                        return null;
                    }

                    $countCalendarDays = (bool) (LeavePolicy::query()
                        ->where('leave_category_id', $categoryId)
                        ->where('is_active', true)
                        ->orderByDesc('effective_year')
                        ->value('count_calendar_days') ?? false);

                    $computedUsed = $this->computeApprovedUsedDays($employee, (string) $categoryName, $year, $countCalendarDays);
                    $computedPending = $this->computePendingDays($employee, (string) $categoryName, $year, $countCalendarDays);

                    $storedUsed = (float) $balance->used_days;
                    $storedPending = (float) $balance->pending_days;
                    $storedTotal = (float) $balance->total_days;

                    $expectedRemaining = max(0, $storedTotal - $computedUsed - $computedPending);
                    $storedRemaining = (float) $balance->remaining_days;

                    $usedDiffers = abs($computedUsed - $storedUsed) > 0.001;
                    $pendingDiffers = abs($computedPending - $storedPending) > 0.001;
                    $remainingDiffers = abs($expectedRemaining - $storedRemaining) > 0.001;

                    if (! $usedDiffers && ! $pendingDiffers && ! $remainingDiffers) {
                        return ['discrepancy' => false];
                    }

                    $previous = "used={$storedUsed}, pending={$storedPending}, remaining={$storedRemaining}";
                    $new = "used={$computedUsed}, pending={$computedPending}, remaining={$expectedRemaining}";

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

                    return ['discrepancy' => true, 'previous' => $previous, 'new' => $new];
                });

                if ($result === null) {
                    continue;
                }

                $checked++;
                if ($result['discrepancy']) {
                    $discrepancies++;
                    $this->warn("Employee {$employee->staff_id} ({$employee->full_name}) category {$categoryId} year {$year}: {$result['previous']} => {$result['new']}");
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

    private function computeApprovedUsedDays(Employee $employee, string $categoryName, int $year, bool $countCalendarDays): float
    {
        $requests = LeaveRequest::query()
            ->where('employee_id', $employee->id)
            ->where('leave_type', $categoryName)
            ->where('status', 'Approved')
            ->where('approval_stage', 'COMPLETE')
            ->get();

        $total = 0.0;
        $countryCode = $employee->work_country ?: ($employee->entity?->country_code ?: 'NG');
        foreach ($requests as $request) {
            $buckets = WorkingDayCalculator::yearDayBuckets(
                $request->start_date->format('Y-m-d'),
                $request->end_date->format('Y-m-d'),
                (int) $request->total_days,
                $countCalendarDays,
                $employee->entity_id,
                $countryCode,
                $employee->work_region
            );
            $total += (float) ($buckets[$year] ?? 0);
        }

        return $total;
    }

    private function computePendingDays(Employee $employee, string $categoryName, int $year, bool $countCalendarDays): float
    {
        $requests = LeaveRequest::query()
            ->where('employee_id', $employee->id)
            ->where('leave_type', $categoryName)
            ->whereIn('status', ['Submitted', 'Pending', 'Pending Review'])
            ->get();

        $total = 0.0;
        $countryCode = $employee->work_country ?: ($employee->entity?->country_code ?: 'NG');
        foreach ($requests as $request) {
            $buckets = WorkingDayCalculator::yearDayBuckets(
                $request->start_date->format('Y-m-d'),
                $request->end_date->format('Y-m-d'),
                (int) $request->total_days,
                $countCalendarDays,
                $employee->entity_id,
                $countryCode,
                $employee->work_region
            );
            $total += (float) ($buckets[$year] ?? 0);
        }

        return $total;
    }
}
