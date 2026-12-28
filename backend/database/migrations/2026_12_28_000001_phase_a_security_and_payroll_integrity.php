<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // EMP-02: Registration approval status columns on users
        Schema::table('users', function (Blueprint $table) {
            if (! Schema::hasColumn('users', 'registration_status')) {
                $table->string('registration_status', 30)->default('active')->index()->after('is_active');
            }
            if (! Schema::hasColumn('users', 'approved_by')) {
                $table->unsignedBigInteger('approved_by')->nullable()->after('registration_status');
            }
            if (! Schema::hasColumn('users', 'approved_at')) {
                $table->timestamp('approved_at')->nullable()->after('approved_by');
            }
            if (! Schema::hasColumn('users', 'rejection_reason')) {
                $table->string('rejection_reason', 500)->nullable()->after('approved_at');
            }
        });

        // EMP-02: Single-use HR registration invitation tokens
        if (! Schema::hasTable('registration_invitations')) {
            Schema::create('registration_invitations', function (Blueprint $table) {
                $table->id();
                $table->string('email', 254)->index();
                $table->string('token_hash', 64)->unique();
                $table->string('entity_id', 60)->nullable();
                $table->unsignedBigInteger('department_id')->nullable();
                $table->string('role', 40)->default('EMPLOYEE');
                $table->string('job_title', 180)->nullable();
                $table->unsignedBigInteger('invited_by')->nullable();
                $table->timestamp('expires_at')->index();
                $table->timestamp('accepted_at')->nullable();
                $table->timestamps();
            });
        }

        // PAY-05: Maker-checker approval workflow, entity/currency metadata & adjustment linkage on payroll_runs
        Schema::table('payroll_runs', function (Blueprint $table) {
            if (! Schema::hasColumn('payroll_runs', 'entity_id')) {
                $table->string('entity_id', 60)->nullable()->index()->after('pay_frequency');
            }
            if (! Schema::hasColumn('payroll_runs', 'currency')) {
                $table->char('currency', 3)->default('NGN')->after('entity_id');
            }
            if (! Schema::hasColumn('payroll_runs', 'tax_rule_code')) {
                $table->string('tax_rule_code', 64)->nullable()->after('currency');
            }
            if (! Schema::hasColumn('payroll_runs', 'tax_rule_hash')) {
                $table->char('tax_rule_hash', 64)->nullable()->after('tax_rule_code');
            }
            if (! Schema::hasColumn('payroll_runs', 'run_type')) {
                $table->string('run_type', 32)->default('regular')->after('tax_rule_hash');
            }
            if (! Schema::hasColumn('payroll_runs', 'parent_run_id')) {
                $table->unsignedBigInteger('parent_run_id')->nullable()->index()->after('run_type');
            }
            if (! Schema::hasColumn('payroll_runs', 'created_by')) {
                $table->unsignedBigInteger('created_by')->nullable()->after('net_total');
            }
            if (! Schema::hasColumn('payroll_runs', 'submitted_by')) {
                $table->unsignedBigInteger('submitted_by')->nullable()->after('created_by');
            }
            if (! Schema::hasColumn('payroll_runs', 'submitted_at')) {
                $table->timestamp('submitted_at')->nullable()->after('submitted_by');
            }
            if (! Schema::hasColumn('payroll_runs', 'approved_by')) {
                $table->unsignedBigInteger('approved_by')->nullable()->after('submitted_at');
            }
            if (! Schema::hasColumn('payroll_runs', 'approved_at')) {
                $table->timestamp('approved_at')->nullable()->after('approved_by');
            }
            if (! Schema::hasColumn('payroll_runs', 'rejected_by')) {
                $table->unsignedBigInteger('rejected_by')->nullable()->after('approved_at');
            }
            if (! Schema::hasColumn('payroll_runs', 'rejected_at')) {
                $table->timestamp('rejected_at')->nullable()->after('rejected_by');
            }
            if (! Schema::hasColumn('payroll_runs', 'rejection_reason')) {
                $table->text('rejection_reason')->nullable()->after('rejected_at');
            }
        });

        // Allow separate entity-scoped runs and auditable post-finalization adjustment runs for the same period
        try {
            Schema::table('payroll_runs', function (Blueprint $table) {
                $table->dropUnique('payroll_run_period_unique');
            });
        } catch (\Throwable) {
            // Index may already be absent in fresh/migrated databases
        }

        try {
            Schema::table('payroll_runs', function (Blueprint $table) {
                $table->index(
                    ['pay_frequency', 'period_start', 'period_end', 'entity_id', 'run_type'],
                    'payroll_run_period_entity_type_idx'
                );
            });
        } catch (\Throwable) {
            // Index may already exist
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('registration_invitations');

        try {
            Schema::table('users', function (Blueprint $table) {
                $table->dropIndex(['registration_status']);
            });
        } catch (\Throwable) {
            // Index may already be absent
        }

        Schema::table('users', function (Blueprint $table) {
            foreach (['rejection_reason', 'approved_at', 'approved_by', 'registration_status'] as $col) {
                if (Schema::hasColumn('users', $col)) {
                    $table->dropColumn($col);
                }
            }
        });

        foreach (['payroll_run_period_entity_type_idx', 'payroll_runs_entity_id_index', 'payroll_runs_parent_run_id_index'] as $idx) {
            try {
                Schema::table('payroll_runs', function (Blueprint $table) use ($idx) {
                    $table->dropIndex($idx);
                });
            } catch (\Throwable) {
                // Index may already be absent
            }
        }

        Schema::table('payroll_runs', function (Blueprint $table) {
            foreach ([
                'rejection_reason', 'rejected_at', 'rejected_by', 'approved_at', 'approved_by',
                'submitted_at', 'submitted_by', 'created_by', 'parent_run_id', 'run_type',
                'tax_rule_hash', 'tax_rule_code', 'currency', 'entity_id',
            ] as $col) {
                if (Schema::hasColumn('payroll_runs', $col)) {
                    $table->dropColumn($col);
                }
            }
        });
    }
};
