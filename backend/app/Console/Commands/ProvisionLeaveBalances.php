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
            ->get()
            ->unique('leave_category_id');

        if ($policies->isEmpty()) {
            $this->error('No active leave policies found for year(s) ' . implode(', ', $years) . '. Seed leave categories and policies first.');

            return self::FAILURE;
        }

        $employees = Employee::query()
            ->whereIn('status', ['Active', 'Probation', 'Confirmed', 'On Leave'])
            ->get();

        $provisioned = 0;
        $skipped = 0;

        foreach ($employees as $employee) {
            foreach ($years as $yr) {
                foreach ($policies as $policy) {
                    $exists = EmployeeLeaveBalance::query()
                        ->where('employee_id', $employee->id)
                        ->where('leave_category_id', $policy->leave_category_id)
                        ->where('year', $yr)
                        ->exists();

                    if ($exists) {
                        $skipped++;
                        continue;
                    }

                    $totalDays = (float) $policy->days_allowed;

                    DB::transaction(function () use ($employee, $policy, $yr, $totalDays) {
                        Employee::query()->lockForUpdate()->findOrFail($employee->id);

                        EmployeeLeaveBalance::create([
                            'employee_id' => $employee->id,
                            'leave_category_id' => $policy->leave_category_id,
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
