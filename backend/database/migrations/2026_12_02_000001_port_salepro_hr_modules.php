<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('shifts')) {
            Schema::create('shifts', function (Blueprint $table) {
                $table->id();
                $table->string('name', 150);
                $table->string('start_time', 20);
                $table->string('end_time', 20);
                $table->unsignedInteger('grace_in')->default(0);
                $table->unsignedInteger('grace_out')->default(0);
                $table->decimal('total_hours', 5, 2)->nullable();
                $table->boolean('is_active')->default(true);
                $table->timestamps();

                $table->index(['is_active', 'name'], 'idx_shifts_active_name');
            });
        }

        if (Schema::hasTable('employees') && ! Schema::hasColumn('employees', 'shift_id')) {
            Schema::table('employees', function (Blueprint $table) {
                $table->foreignId('shift_id')->nullable()->after('department_id')->constrained('shifts')->nullOnDelete();
            });
        }

        if (! Schema::hasTable('overtimes')) {
            Schema::create('overtimes', function (Blueprint $table) {
                $table->id();
                $table->foreignId('employee_id')->constrained('employees')->cascadeOnDelete();
                $table->date('date');
                $table->decimal('hours', 6, 2);
                $table->decimal('rate', 12, 2);
                $table->decimal('amount', 12, 2)->default(0);
                $table->string('status', 20)->default('pending');
                $table->text('notes')->nullable();
                $table->foreignId('approved_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamp('approved_at')->nullable();
                $table->timestamps();

                $table->index(['employee_id', 'date'], 'idx_overtimes_emp_date');
                $table->index(['status', 'date'], 'idx_overtimes_status_date');
            });
        }

        if (! Schema::hasTable('holidays')) {
            Schema::create('holidays', function (Blueprint $table) {
                $table->id();
                $table->foreignId('user_id')->nullable()->constrained('users')->nullOnDelete();
                $table->string('title', 180)->nullable();
                $table->date('from_date');
                $table->date('to_date');
                $table->text('note')->nullable();
                $table->boolean('recurring')->default(false);
                $table->string('region', 120)->nullable();
                $table->boolean('is_approved')->default(false);
                $table->foreignId('approved_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamp('approved_at')->nullable();
                $table->timestamps();

                $table->index(['from_date', 'to_date'], 'idx_holidays_dates');
                $table->index(['is_approved', 'recurring'], 'idx_holidays_status_rec');
            });
        }

        if (! Schema::hasTable('hrm_settings')) {
            Schema::create('hrm_settings', function (Blueprint $table) {
                $table->id();
                $table->string('checkin', 20)->default('09:00');
                $table->string('checkout', 20)->default('17:00');
                $table->timestamps();
            });
        }

        if (Schema::hasTable('leave_categories')) {
            Schema::table('leave_categories', function (Blueprint $table) {
                if (! Schema::hasColumn('leave_categories', 'annual_quota')) {
                    $table->unsignedInteger('annual_quota')->default(0)->after('is_paid');
                }
                if (! Schema::hasColumn('leave_categories', 'encashable')) {
                    $table->boolean('encashable')->default(false)->after('annual_quota');
                }
                if (! Schema::hasColumn('leave_categories', 'carry_forward_limit')) {
                    $table->unsignedInteger('carry_forward_limit')->default(0)->after('encashable');
                }
            });
        }

        if (Schema::hasTable('payroll_items')) {
            Schema::table('payroll_items', function (Blueprint $table) {
                if (! Schema::hasColumn('payroll_items', 'overtime_hours')) {
                    $table->decimal('overtime_hours', 8, 2)->default(0)->after('bonus_total');
                }
                if (! Schema::hasColumn('payroll_items', 'overtime_amount')) {
                    $table->decimal('overtime_amount', 12, 2)->default(0)->after('overtime_hours');
                }
                if (! Schema::hasColumn('payroll_items', 'attendance_days')) {
                    $table->unsignedInteger('attendance_days')->default(0)->after('overtime_amount');
                }
                if (! Schema::hasColumn('payroll_items', 'work_duration_hours')) {
                    $table->decimal('work_duration_hours', 8, 2)->default(0)->after('attendance_days');
                }
                if (! Schema::hasColumn('payroll_items', 'leave_days')) {
                    $table->unsignedInteger('leave_days')->default(0)->after('work_duration_hours');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('payroll_items')) {
            Schema::table('payroll_items', function (Blueprint $table) {
                $cols = array_values(array_filter([
                    Schema::hasColumn('payroll_items', 'overtime_hours') ? 'overtime_hours' : null,
                    Schema::hasColumn('payroll_items', 'overtime_amount') ? 'overtime_amount' : null,
                    Schema::hasColumn('payroll_items', 'attendance_days') ? 'attendance_days' : null,
                    Schema::hasColumn('payroll_items', 'work_duration_hours') ? 'work_duration_hours' : null,
                    Schema::hasColumn('payroll_items', 'leave_days') ? 'leave_days' : null,
                ]));
                if ($cols !== []) {
                    $table->dropColumn($cols);
                }
            });
        }

        if (Schema::hasTable('leave_categories')) {
            Schema::table('leave_categories', function (Blueprint $table) {
                $cols = array_values(array_filter([
                    Schema::hasColumn('leave_categories', 'annual_quota') ? 'annual_quota' : null,
                    Schema::hasColumn('leave_categories', 'encashable') ? 'encashable' : null,
                    Schema::hasColumn('leave_categories', 'carry_forward_limit') ? 'carry_forward_limit' : null,
                ]));
                if ($cols !== []) {
                    $table->dropColumn($cols);
                }
            });
        }

        Schema::dropIfExists('hrm_settings');
        Schema::dropIfExists('holidays');
        Schema::dropIfExists('overtimes');

        if (Schema::hasTable('employees') && Schema::hasColumn('employees', 'shift_id')) {
            Schema::table('employees', function (Blueprint $table) {
                $table->dropConstrainedForeignId('shift_id');
            });
        }

        Schema::dropIfExists('shifts');
    }
};
