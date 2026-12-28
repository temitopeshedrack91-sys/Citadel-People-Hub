<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // LVE-03: Multi-entity, multi-country DB-driven leave policy configuration
        Schema::table('leave_policies', function (Blueprint $table) {
            if (! Schema::hasColumn('leave_policies', 'entity_id')) {
                $table->string('entity_id', 60)->nullable()->index()->after('leave_category_id');
            }
            if (! Schema::hasColumn('leave_policies', 'country_code')) {
                $table->char('country_code', 2)->nullable()->index()->after('entity_id');
            }
            if (! Schema::hasColumn('leave_policies', 'requires_confirmed')) {
                $table->boolean('requires_confirmed')->default(false)->after('carry_forward_days');
            }
            if (! Schema::hasColumn('leave_policies', 'min_service_months')) {
                $table->unsignedSmallInteger('min_service_months')->default(0)->after('requires_confirmed');
            }
            if (! Schema::hasColumn('leave_policies', 'requires_attachment')) {
                $table->boolean('requires_attachment')->default(false)->after('min_service_months');
            }
            if (! Schema::hasColumn('leave_policies', 'approval_route')) {
                $table->string('approval_route', 30)->default('TWO_STAGE')->after('requires_attachment');
            }
            if (! Schema::hasColumn('leave_policies', 'count_calendar_days')) {
                $table->boolean('count_calendar_days')->default(false)->after('approval_route');
            }
            if (! Schema::hasColumn('leave_policies', 'effective_from')) {
                $table->date('effective_from')->nullable()->after('effective_year');
            }
            if (! Schema::hasColumn('leave_policies', 'effective_to')) {
                $table->date('effective_to')->nullable()->after('effective_from');
            }
        });

        // LVE-01: Entity & country scoping on public holidays
        if (Schema::hasTable('holidays')) {
            Schema::table('holidays', function (Blueprint $table) {
                if (! Schema::hasColumn('holidays', 'entity_id')) {
                    $table->string('entity_id', 60)->nullable()->index()->after('region');
                }
                if (! Schema::hasColumn('holidays', 'country_code')) {
                    $table->char('country_code', 2)->nullable()->index()->after('entity_id');
                }
            });
        }

        // LVE-03: Private document attachment metadata on leave_requests
        Schema::table('leave_requests', function (Blueprint $table) {
            if (! Schema::hasColumn('leave_requests', 'attachment_path')) {
                $table->string('attachment_path', 500)->nullable()->after('reason');
            }
            if (! Schema::hasColumn('leave_requests', 'attachment_name')) {
                $table->string('attachment_name', 255)->nullable()->after('attachment_path');
            }
            if (! Schema::hasColumn('leave_requests', 'attachment_mime')) {
                $table->string('attachment_mime', 120)->nullable()->after('attachment_name');
            }
            if (! Schema::hasColumn('leave_requests', 'attachment_size')) {
                $table->unsignedBigInteger('attachment_size')->nullable()->after('attachment_mime');
            }
        });
    }

    public function down(): void
    {
        Schema::table('leave_requests', function (Blueprint $table) {
            foreach (['attachment_size', 'attachment_mime', 'attachment_name', 'attachment_path'] as $col) {
                if (Schema::hasColumn('leave_requests', $col)) {
                    $table->dropColumn($col);
                }
            }
        });

        if (Schema::hasTable('holidays')) {
            foreach (['holidays_entity_id_index', 'holidays_country_code_index'] as $idx) {
                try {
                    Schema::table('holidays', function (Blueprint $table) use ($idx) {
                        $table->dropIndex($idx);
                    });
                } catch (\Throwable) {
                    // Index may already be absent
                }
            }

            Schema::table('holidays', function (Blueprint $table) {
                foreach (['country_code', 'entity_id'] as $col) {
                    if (Schema::hasColumn('holidays', $col)) {
                        $table->dropColumn($col);
                    }
                }
            });
        }

        foreach (['leave_policies_entity_id_index', 'leave_policies_country_code_index'] as $idx) {
            try {
                Schema::table('leave_policies', function (Blueprint $table) use ($idx) {
                    $table->dropIndex($idx);
                });
            } catch (\Throwable) {
                // Index may already be absent
            }
        }

        Schema::table('leave_policies', function (Blueprint $table) {
            foreach ([
                'effective_to', 'effective_from', 'count_calendar_days', 'approval_route',
                'requires_attachment', 'min_service_months', 'requires_confirmed',
                'country_code', 'entity_id',
            ] as $col) {
                if (Schema::hasColumn('leave_policies', $col)) {
                    $table->dropColumn($col);
                }
            }
        });
    }
};
