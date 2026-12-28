<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('payroll_runs', function (Blueprint $table) {
            if (! Schema::hasColumn('payroll_runs', 'calculation_mode')) {
                $table->string('calculation_mode', 32)->nullable()->after('run_type');
            }
            if (! Schema::hasColumn('payroll_runs', 'days_in_month')) {
                $table->unsignedTinyInteger('days_in_month')->nullable()->after('calculation_mode');
            }
        });

        Schema::table('payroll_items', function (Blueprint $table) {
            if (! Schema::hasColumn('payroll_items', 'salary_assignment_id')) {
                $table->unsignedBigInteger('salary_assignment_id')->nullable()->index()->after('employee_id');
            }
            if (! Schema::hasColumn('payroll_items', 'basic_monthly')) {
                $table->decimal('basic_monthly', 14, 2)->default(0)->after('tax_rule_hash');
            }
            if (! Schema::hasColumn('payroll_items', 'housing_monthly')) {
                $table->decimal('housing_monthly', 14, 2)->default(0)->after('basic_monthly');
            }
            if (! Schema::hasColumn('payroll_items', 'transport_monthly')) {
                $table->decimal('transport_monthly', 14, 2)->default(0)->after('housing_monthly');
            }
            if (! Schema::hasColumn('payroll_items', 'other_monthly_allowance')) {
                $table->decimal('other_monthly_allowance', 14, 2)->default(0)->after('transport_monthly');
            }
            if (! Schema::hasColumn('payroll_items', 'monthly_gross')) {
                $table->decimal('monthly_gross', 14, 2)->default(0)->after('other_monthly_allowance');
            }
            if (! Schema::hasColumn('payroll_items', 'days_in_month')) {
                $table->unsignedTinyInteger('days_in_month')->default(30)->after('monthly_gross');
            }
            if (! Schema::hasColumn('payroll_items', 'days_worked')) {
                $table->unsignedTinyInteger('days_worked')->default(30)->after('days_in_month');
            }
            if (! Schema::hasColumn('payroll_items', 'earning_per_day')) {
                $table->decimal('earning_per_day', 14, 2)->default(0)->after('days_worked');
            }
            if (! Schema::hasColumn('payroll_items', 'month_gross')) {
                $table->decimal('month_gross', 14, 2)->default(0)->after('earning_per_day');
            }
            if (! Schema::hasColumn('payroll_items', 'leave_allowance')) {
                $table->decimal('leave_allowance', 14, 2)->default(0)->after('month_gross');
            }
            if (! Schema::hasColumn('payroll_items', 'leave_request_id')) {
                $table->unsignedBigInteger('leave_request_id')->nullable()->index()->after('leave_allowance');
            }
            if (! Schema::hasColumn('payroll_items', 'total_gross_with_leave')) {
                $table->decimal('total_gross_with_leave', 14, 2)->default(0)->after('leave_request_id');
            }
            if (! Schema::hasColumn('payroll_items', 'voluntary_pension_deduction')) {
                $table->decimal('voluntary_pension_deduction', 14, 2)->default(0)->after('provident_fund_deduction');
            }
            if (! Schema::hasColumn('payroll_items', 'paye_etr')) {
                $table->decimal('paye_etr', 8, 4)->nullable()->after('voluntary_pension_deduction');
            }
            if (! Schema::hasColumn('payroll_items', 'development_levy_deduction')) {
                $table->decimal('development_levy_deduction', 14, 2)->default(0)->after('loan_deduction');
            }
            if (! Schema::hasColumn('payroll_items', 'calculation_status')) {
                $table->string('calculation_status', 24)->default('calculated')->after('payment_reference');
            }
        });
    }

    public function down(): void
    {
        Schema::table('payroll_items', function (Blueprint $table) {
            foreach (['salary_assignment_id', 'leave_request_id'] as $idxCol) {
                try {
                    $table->dropIndex([$idxCol]);
                } catch (\Throwable) {
                    // Index may already be absent
                }
            }

            foreach ([
                'calculation_status',
                'development_levy_deduction',
                'paye_etr',
                'voluntary_pension_deduction',
                'total_gross_with_leave',
                'leave_request_id',
                'leave_allowance',
                'month_gross',
                'earning_per_day',
                'days_worked',
                'days_in_month',
                'monthly_gross',
                'other_monthly_allowance',
                'transport_monthly',
                'housing_monthly',
                'basic_monthly',
                'salary_assignment_id',
            ] as $col) {
                if (Schema::hasColumn('payroll_items', $col)) {
                    $table->dropColumn($col);
                }
            }
        });

        Schema::table('payroll_runs', function (Blueprint $table) {
            foreach (['days_in_month', 'calculation_mode'] as $col) {
                if (Schema::hasColumn('payroll_runs', $col)) {
                    $table->dropColumn($col);
                }
            }
        });
    }
};
