<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('leave_requests')) {
            Schema::table('leave_requests', function (Blueprint $table) {
                $table->index(['applied_date', 'id'], 'leave_requests_applied_date_id_idx');
                $table->index(['status', 'approval_stage', 'applied_date', 'id'], 'leave_requests_status_stage_cursor_idx');
            });
        }

        if (Schema::hasTable('attendance_records')) {
            Schema::table('attendance_records', function (Blueprint $table) {
                $table->index(['date', 'id'], 'attendance_records_date_id_idx');
                $table->index(['employee_id', 'date', 'id'], 'attendance_records_emp_date_id_idx');
            });
        }

        if (Schema::hasTable('timesheets')) {
            Schema::table('timesheets', function (Blueprint $table) {
                $table->index(['period_start', 'id'], 'timesheets_period_start_id_idx');
            });
        }

        if (Schema::hasTable('biometric_attendance_punches')) {
            Schema::table('biometric_attendance_punches', function (Blueprint $table) {
                $table->index(['punch_date', 'local_timestamp', 'id'], 'biometric_punches_cursor_idx');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('leave_requests')) {
            Schema::table('leave_requests', function (Blueprint $table) {
                $table->dropIndex('leave_requests_applied_date_id_idx');
                $table->dropIndex('leave_requests_status_stage_cursor_idx');
            });
        }

        if (Schema::hasTable('attendance_records')) {
            Schema::table('attendance_records', function (Blueprint $table) {
                $table->dropIndex('attendance_records_date_id_idx');
                $table->dropIndex('attendance_records_emp_date_id_idx');
            });
        }

        if (Schema::hasTable('timesheets')) {
            Schema::table('timesheets', function (Blueprint $table) {
                $table->dropIndex('timesheets_period_start_id_idx');
            });
        }

        if (Schema::hasTable('biometric_attendance_punches')) {
            Schema::table('biometric_attendance_punches', function (Blueprint $table) {
                $table->dropIndex('biometric_punches_cursor_idx');
            });
        }
    }
};
