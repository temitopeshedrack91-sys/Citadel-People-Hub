<?php

namespace App\Console\Commands;

use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\LeavePolicy;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

class ProvisionLeaveBalances extends Command
{
    protected $signature = 'leave:provision-balances {--year= : Year to provision (defaults to current year)}
        {--next-year : Also provision the following year}';

    protected $description = 'Provision leave balance rows for all active employees based on active leave policies.';

    public function handle(): int
    {
        $year = (int) ($this->option('year') ?? date('Y'));
        $provisionNext = (bool) $this->option('next-year');

        $years = [$year];
        if ($provisionNext) {
            $years[] = $year + 1;
        }

        $policies = LeavePolicy::query()
            ->where('is_active', true)
            ->whereIn('effective_year', $years)
            ->orderByDesc('effective_year')
            ->get()
            ->unique('leave_category_id');

        if ($policies->isEmpty()) {
            // Year-boundary fallback: carry over the latest active policy per category from prior years (e.g. 2026 -> 2027)
            $policies = LeavePolicy::query()
                ->where('is_active', true)
                ->orderByDesc('effective_year')
                ->get()
                ->unique('leave_category_id');
        }

        if ($policies->isEmpty()) {
            $this->error('No active leave policies found for year(s) ' . implode(', ', $years) . '. Seed leave categories and policies first.');

            return self::FAILURE;
        }

        $allActivePolicies = LeavePolicy::query()
            ->where('is_active', true)
            ->orderByDesc('effective_year')
            ->get();

        $employees = Employee::query()
            ->with('entity')
            ->whereIn('status', ['Active', 'Probation', 'Confirmed', 'On Leave'])
            ->get();

        $provisioned = 0;
        $skipped = 0;

        foreach ($employees as $employee) {
            foreach ($years as $yr) {
                foreach ($policies as $defaultPolicy) {
                    $exists = EmployeeLeaveBalance::query()
                        ->where('employee_id', $employee->id)
                        ->where('leave_category_id', $defaultPolicy->leave_category_id)
                        ->where('year', $yr)
                        ->exists();

                    if ($exists) {
                        $skipped++;
                        continue;
                    }

                    $country = strtoupper((string) ($employee->work_country ?: $employee->entity?->country_code ?: 'NG'));
                    $matchingPolicies = $allActivePolicies->where('leave_category_id', $defaultPolicy->leave_category_id);
                    $effectivePolicy = $matchingPolicies->first(fn (LeavePolicy $p) => ! empty($p->entity_id) && $p->entity_id === $employee->entity_id && (int) $p->effective_year === $yr)
                        ?? $matchingPolicies->first(fn (LeavePolicy $p) => ! empty($p->entity_id) && $p->entity_id === $employee->entity_id)
                        ?? $matchingPolicies->first(fn (LeavePolicy $p) => empty($p->entity_id) && strtoupper((string) $p->country_code) === $country && (int) $p->effective_year === $yr)
                        ?? $matchingPolicies->first(fn (LeavePolicy $p) => empty($p->entity_id) && strtoupper((string) $p->country_code) === $country)
                        ?? $matchingPolicies->first(fn (LeavePolicy $p) => empty($p->entity_id) && empty($p->country_code) && (int) $p->effective_year === $yr)
                        ?? $defaultPolicy;

                    $totalDays = (float) $effectivePolicy->days_allowed;

                    DB::transaction(function () use ($employee, $defaultPolicy, $yr, $totalDays) {
                        Employee::query()->lockForUpdate()->findOrFail($employee->id);

                        EmployeeLeaveBalance::create([
                            'employee_id' => $employee->id,
                            'leave_category_id' => $defaultPolicy->leave_category_id,
                            'year' => $yr,
                            'total_days' => $totalDays,
                            'used_days' => 0,
                            'pending_days' => 0,
                            'remaining_days' => $totalDays,
                        ]);
                    });

                    $provisioned++;
                }
            }
        }

        $this->info("Provisioned {$provisioned} leave balance rows for {$employees->count()} active employee(s) across year(s) " . implode(', ', $years) . '.');
        if ($skipped > 0) {
            $this->comment("Skipped {$skipped} rows that already existed.");
        }

        return self::SUCCESS;
    }
}
