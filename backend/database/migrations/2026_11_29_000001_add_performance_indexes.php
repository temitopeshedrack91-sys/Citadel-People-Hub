<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Add indexes on frequently filtered and sorted columns across HRIS tables.
     */
    public function up(): void
    {
        $indexes = [
            'employees' => [
                ['columns' => ['manager_id'], 'name' => 'idx_employees_manager_id'],
            ],
            'notifications' => [
                ['columns' => ['target_user_role'], 'name' => 'idx_notifications_target_user_role'],
                ['columns' => ['read_at'], 'name' => 'idx_notifications_read_at'],
            ],
            'attendance_records' => [
                ['columns' => ['status'], 'name' => 'idx_attendance_records_status'],
                ['columns' => ['verification_source'], 'name' => 'idx_attendance_records_verification_source'],
                ['columns' => ['employee_id', 'date', 'verification_source'], 'name' => 'idx_attendance_emp_date_source'],
            ],
            'biometric_attendance_punches' => [
                ['columns' => ['scope_entity_id'], 'name' => 'idx_biometric_punches_scope_entity_id'],
                ['columns' => ['scope_department_id'], 'name' => 'idx_biometric_punches_scope_department_id'],
            ],
            'timesheets' => [
                ['columns' => ['status'], 'name' => 'idx_timesheets_status'],
            ],
            'candidates' => [
                ['columns' => ['status'], 'name' => 'idx_candidates_status'],
                ['columns' => ['applied_date'], 'name' => 'idx_candidates_applied_date'],
            ],
            'training_sessions' => [
                ['columns' => ['status'], 'name' => 'idx_training_sessions_status'],
                ['columns' => ['start_date'], 'name' => 'idx_training_sessions_start_date'],
            ],
            'kpis' => [
                ['columns' => ['is_active'], 'name' => 'idx_kpis_is_active'],
            ],
            'offboarding_requests' => [
                ['columns' => ['created_at'], 'name' => 'idx_offboarding_requests_created_at'],
            ],
            'onboarding_journeys' => [
                ['columns' => ['created_at'], 'name' => 'idx_onboarding_journeys_created_at'],
            ],
            'recruitment_requisitions' => [
                ['columns' => ['created_at'], 'name' => 'idx_recruitment_requisitions_created_at'],
            ],
            'profile_change_requests' => [
                ['columns' => ['created_at'], 'name' => 'idx_profile_change_requests_created_at'],
            ],
            'employee_lifecycle_events' => [
                ['columns' => ['created_at'], 'name' => 'idx_employee_lifecycle_events_created_at'],
            ],
        ];

        foreach ($indexes as $tableName => $tableIndexes) {
            if (! Schema::hasTable($tableName)) {
                continue;
            }

            Schema::table($tableName, function (Blueprint $table) use ($tableName, $tableIndexes) {
                foreach ($tableIndexes as $index) {
                    if (! Schema::hasIndex($tableName, $index['name'])) {
                        $table->index($index['columns'], $index['name']);
                    }
                }
            });
        }
    }

    public function down(): void
    {
        $indexes = [
            'employees' => ['idx_employees_manager_id'],
            'notifications' => ['idx_notifications_target_user_role', 'idx_notifications_read_at'],
            'attendance_records' => ['idx_attendance_records_status', 'idx_attendance_records_verification_source', 'idx_attendance_emp_date_source'],
            'biometric_attendance_punches' => ['idx_biometric_punches_scope_entity_id', 'idx_biometric_punches_scope_department_id'],
            'timesheets' => ['idx_timesheets_status'],
            'candidates' => ['idx_candidates_status', 'idx_candidates_applied_date'],
            'training_sessions' => ['idx_training_sessions_status', 'idx_training_sessions_start_date'],
            'kpis' => ['idx_kpis_is_active'],
            'offboarding_requests' => ['idx_offboarding_requests_created_at'],
            'onboarding_journeys' => ['idx_onboarding_journeys_created_at'],
            'recruitment_requisitions' => ['idx_recruitment_requisitions_created_at'],
            'profile_change_requests' => ['idx_profile_change_requests_created_at'],
            'employee_lifecycle_events' => ['idx_employee_lifecycle_events_created_at'],
        ];

        foreach ($indexes as $tableName => $names) {
            if (! Schema::hasTable($tableName)) {
                continue;
            }

            Schema::table($tableName, function (Blueprint $table) use ($tableName, $names) {
                foreach ($names as $name) {
                    if (Schema::hasIndex($tableName, $name)) {
                        $table->dropIndex($name);
                    }
                }
            });
        }
    }
};
