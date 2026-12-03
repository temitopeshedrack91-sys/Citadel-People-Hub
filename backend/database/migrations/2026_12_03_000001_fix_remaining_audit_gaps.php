<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('employees') && Schema::hasColumn('employees', 'profile_photo')) {
            Schema::table('employees', function (Blueprint $table) {
                $table->longText('profile_photo')->nullable()->change();
            });
        }

        if (Schema::hasTable('overtimes') && ! Schema::hasColumn('overtimes', 'currency')) {
            Schema::table('overtimes', function (Blueprint $table) {
                $table->string('currency', 10)->default('NGN')->after('amount');
            });
        }

        if (Schema::hasTable('employee_proration_records')) {
            Schema::table('employee_proration_records', function (Blueprint $table) {
                if (Schema::hasColumn('employee_proration_records', 'payroll_item_id')) {
                    $table->unsignedBigInteger('payroll_item_id')->nullable()->change();
                }
                if (Schema::hasColumn('employee_proration_records', 'payroll_run_id')) {
                    $table->unsignedBigInteger('payroll_run_id')->nullable()->change();
                }
            });
        }

        if (Schema::hasTable('leave_categories')) {
            Schema::table('leave_categories', function (Blueprint $table) {
                if (Schema::hasColumn('leave_categories', 'annual_quota')) {
                    $table->unsignedInteger('annual_quota')->nullable()->default(null)->change();
                }
                if (Schema::hasColumn('leave_categories', 'carry_forward_limit')) {
                    $table->unsignedInteger('carry_forward_limit')->nullable()->default(null)->change();
                }
            });

            // Legacy categories with default 0 quota should fall back cleanly to active policy values unless explicitly configured
            $categories = DB::table('leave_categories')->get(['id', 'annual_quota', 'carry_forward_limit']);
            foreach ($categories as $cat) {
                if ((int) ($cat->annual_quota ?? 0) === 0) {
                    $policy = DB::table('leave_policies')
                        ->where('leave_category_id', $cat->id)
                        ->where('is_active', true)
                        ->orderByDesc('effective_year')
                        ->first(['days_allowed', 'carry_forward_days']);
                    if ($policy && (int) $policy->days_allowed > 0) {
                        DB::table('leave_categories')
                            ->where('id', $cat->id)
                            ->update([
                                'annual_quota' => null,
                                'carry_forward_limit' => ((int) ($cat->carry_forward_limit ?? 0) === 0 && (int) $policy->carry_forward_days > 0)
                                    ? null
                                    : $cat->carry_forward_limit,
                            ]);
                    }
                }
            }
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('overtimes') && Schema::hasColumn('overtimes', 'currency')) {
            Schema::table('overtimes', function (Blueprint $table) {
                $table->dropColumn('currency');
            });
        }

        if (Schema::hasTable('employees') && Schema::hasColumn('employees', 'profile_photo')) {
            Schema::table('employees', function (Blueprint $table) {
                $table->string('profile_photo')->nullable()->change();
            });
        }
    }
};
