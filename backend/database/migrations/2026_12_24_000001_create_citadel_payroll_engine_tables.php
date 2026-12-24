<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Production schema for Citadel People Hub HR's config-driven, auditable payroll engine.
 * All monetary columns are stored as signed BIGINT minor units (kobo/cents) to prevent
 * floating-point rounding drift in SQL aggregations and financial reports.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('payroll_tax_rule_sets')) {
            Schema::create('payroll_tax_rule_sets', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->string('code', 64)->unique();
                $table->string('jurisdiction', 16)->index();
                $table->char('currency', 3)->default('NGN');
                $table->date('effective_from');
                $table->date('effective_to')->nullable();
                $table->string('rounding_mode', 16)->default('half_up');
                $table->json('rules_payload');
                $table->char('rule_hash', 64);
                $table->boolean('verified_by_legal')->default(false);
                $table->timestamps();

                $table->index(['jurisdiction', 'effective_from', 'effective_to'], 'idx_tax_rules_effective');
            });
        }

        if (! Schema::hasTable('payroll_compensation_records')) {
            Schema::create('payroll_compensation_records', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->unsignedBigInteger('employee_id')->index();
                $table->string('pay_frequency', 20)->default('monthly');
                $table->char('currency', 3)->default('NGN');
                $table->date('effective_from');
                $table->date('effective_to')->nullable();
                $table->bigInteger('basic_minor')->default(0);
                $table->bigInteger('housing_minor')->default(0);
                $table->bigInteger('transport_minor')->default(0);
                $table->bigInteger('bik_minor')->default(0);
                $table->bigInteger('other_allowance_minor')->default(0);
                $table->bigInteger('annual_rent_paid_minor')->default(0);
                $table->json('statutory_flags');
                $table->string('change_reason', 255)->nullable();
                $table->string('created_by', 64);
                $table->timestamps();

                $table->index(['employee_id', 'effective_from', 'effective_to'], 'idx_comp_emp_effective');
            });
        }

        if (! Schema::hasTable('payroll_engine_runs')) {
            Schema::create('payroll_engine_runs', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->string('period_code', 32)->index();
                $table->date('period_start');
                $table->date('period_end');
                $table->string('pay_frequency', 20)->default('monthly');
                $table->string('proration_basis', 20)->default('calendar_days');
                $table->string('run_type', 32)->default('regular'); // regular | off_cycle_adjustment
                $table->uuid('parent_finalized_run_id')->nullable()->index();
                $table->string('status', 20)->default('draft')->index(); // draft | in_review | approved | finalized | disbursed
                $table->char('currency', 3)->default('NGN');
                $table->string('tax_rule_code', 64);
                $table->char('tax_rule_hash', 64);
                $table->bigInteger('total_gross_minor')->default(0);
                $table->bigInteger('total_paye_minor')->default(0);
                $table->bigInteger('total_deductions_minor')->default(0);
                $table->bigInteger('total_net_minor')->default(0);
                $table->bigInteger('total_employer_pension_minor')->default(0);
                $table->bigInteger('total_employer_nsitf_minor')->default(0);
                $table->char('lock_hash', 64)->nullable();
                $table->string('finalized_by', 64)->nullable();
                $table->timestamp('finalized_at')->nullable();
                $table->string('bank_batch_reference', 128)->nullable();
                $table->timestamp('disbursed_at')->nullable();
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('payroll_engine_approvals')) {
            Schema::create('payroll_engine_approvals', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->uuid('pay_run_id')->index();
                $table->unsignedSmallInteger('step_order');
                $table->string('approver_id', 64);
                $table->string('approver_role', 64);
                $table->string('decision', 20); // approved | rejected
                $table->text('comment')->nullable();
                $table->timestamp('decided_at');

                $table->foreign('pay_run_id')
                    ->references('id')
                    ->on('payroll_engine_runs')
                    ->cascadeOnDelete();
            });
        }

        if (! Schema::hasTable('payroll_payslip_snapshots')) {
            Schema::create('payroll_payslip_snapshots', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->uuid('pay_run_id')->index();
                $table->unsignedBigInteger('employee_id')->index();
                $table->unsignedSmallInteger('period_days');
                $table->unsignedSmallInteger('worked_days');
                $table->decimal('proration_factor', 10, 8);
                $table->bigInteger('earning_per_day_minor');
                $table->bigInteger('prorated_gross_minor');
                $table->bigInteger('total_gross_minor');
                $table->bigInteger('annualized_gross_minor');
                $table->bigInteger('total_reliefs_minor');
                $table->bigInteger('annual_taxable_income_minor');
                $table->bigInteger('paye_tax_minor');
                $table->decimal('effective_tax_rate_percent', 8, 4);
                $table->bigInteger('employee_pension_minor');
                $table->bigInteger('other_statutory_minor');
                $table->bigInteger('voluntary_deductions_minor');
                $table->bigInteger('total_deductions_minor');
                $table->bigInteger('net_pay_minor');
                $table->bigInteger('deduction_shortfall_minor')->default(0);
                $table->bigInteger('employer_pension_minor');
                $table->bigInteger('employer_nsitf_minor');
                $table->json('line_items_payload');
                $table->char('tax_rule_hash', 64);
                $table->timestamps();

                $table->unique(['pay_run_id', 'employee_id'], 'uq_payslip_run_emp');
                $table->foreign('pay_run_id')
                    ->references('id')
                    ->on('payroll_engine_runs')
                    ->cascadeOnDelete();
            });
        }

        if (! Schema::hasTable('payroll_retro_adjustments')) {
            Schema::create('payroll_retro_adjustments', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->unsignedBigInteger('employee_id')->index();
                $table->uuid('source_pay_run_id')->index();
                $table->uuid('applied_pay_run_id')->nullable()->index();
                $table->string('source_period_code', 32);
                $table->string('reason', 255);
                $table->bigInteger('gross_delta_minor');
                $table->bigInteger('bht_delta_minor')->default(0);
                $table->boolean('taxable')->default(true);
                $table->string('created_by', 64);
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('payroll_audit_logs')) {
            Schema::create('payroll_audit_logs', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->string('entity_type', 64)->index();
                $table->string('entity_id', 64)->index();
                $table->string('action', 64)->index();
                $table->string('actor_id', 64)->index();
                $table->json('before_state')->nullable();
                $table->json('after_state')->nullable();
                $table->text('reason')->nullable();
                $table->json('metadata')->nullable();
                $table->timestamp('occurred_at')->index();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('payroll_audit_logs');
        Schema::dropIfExists('payroll_retro_adjustments');
        Schema::dropIfExists('payroll_payslip_snapshots');
        Schema::dropIfExists('payroll_engine_approvals');
        Schema::dropIfExists('payroll_engine_runs');
        Schema::dropIfExists('payroll_compensation_records');
        Schema::dropIfExists('payroll_tax_rule_sets');
    }
};
