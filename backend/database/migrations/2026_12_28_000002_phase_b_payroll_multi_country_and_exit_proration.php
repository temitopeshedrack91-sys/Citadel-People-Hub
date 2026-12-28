<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // PAY-02 & LVE-01 & ONB-01: Multi-country entity jurisdiction, currency, timezone, weekends, probation
        Schema::table('entities', function (Blueprint $table) {
            if (! Schema::hasColumn('entities', 'country_code')) {
                $table->char('country_code', 2)->default('NG')->after('short_code');
            }
            if (! Schema::hasColumn('entities', 'currency')) {
                $table->char('currency', 3)->default('NGN')->after('country_code');
            }
            if (! Schema::hasColumn('entities', 'timezone')) {
                $table->string('timezone', 64)->default('Africa/Lagos')->after('currency');
            }
            if (! Schema::hasColumn('entities', 'tax_rule_set_code')) {
                $table->string('tax_rule_set_code', 64)->nullable()->after('timezone');
            }
            if (! Schema::hasColumn('entities', 'weekend_days')) {
                $table->json('weekend_days')->nullable()->after('tax_rule_set_code');
            }
            if (! Schema::hasColumn('entities', 'probation_months')) {
                $table->unsignedTinyInteger('probation_months')->default(3)->after('weekend_days');
            }
        });

        // PAY-02 & PAY-03: Employee termination date and expatriate/cross-border payroll overrides
        Schema::table('employees', function (Blueprint $table) {
            if (! Schema::hasColumn('employees', 'termination_date')) {
                $table->date('termination_date')->nullable()->index()->after('confirmation_date');
            }
            if (! Schema::hasColumn('employees', 'work_country')) {
                $table->char('work_country', 2)->nullable()->after('termination_date');
            }
            if (! Schema::hasColumn('employees', 'payroll_currency')) {
                $table->char('payroll_currency', 3)->nullable()->after('work_country');
            }
            if (! Schema::hasColumn('employees', 'tax_rule_set_code')) {
                $table->string('tax_rule_set_code', 64)->nullable()->after('payroll_currency');
            }
        });

        // PAY-02: Legal + Finance verification metadata and versioning on payroll_tax_rule_sets
        if (Schema::hasTable('payroll_tax_rule_sets')) {
            Schema::table('payroll_tax_rule_sets', function (Blueprint $table) {
                if (! Schema::hasColumn('payroll_tax_rule_sets', 'verified_by_finance')) {
                    $table->boolean('verified_by_finance')->default(false)->after('verified_by_legal');
                }
                if (! Schema::hasColumn('payroll_tax_rule_sets', 'verified_by_user_id')) {
                    $table->unsignedBigInteger('verified_by_user_id')->nullable()->after('verified_by_finance');
                }
                if (! Schema::hasColumn('payroll_tax_rule_sets', 'verified_at')) {
                    $table->timestamp('verified_at')->nullable()->after('verified_by_user_id');
                }
                if (! Schema::hasColumn('payroll_tax_rule_sets', 'version')) {
                    $table->unsignedInteger('version')->default(1)->after('verified_at');
                }
                if (! Schema::hasColumn('payroll_tax_rule_sets', 'notes')) {
                    $table->text('notes')->nullable()->after('version');
                }
            });
        }

        // PAY-01 & PAY-02: Snapshot reconciliation, NHF/NSITF, currency & rule-hash persistence on payroll_items
        Schema::table('payroll_items', function (Blueprint $table) {
            if (! Schema::hasColumn('payroll_items', 'currency')) {
                $table->char('currency', 3)->default('NGN')->after('pay_frequency');
            }
            if (! Schema::hasColumn('payroll_items', 'tax_rule_code')) {
                $table->string('tax_rule_code', 64)->nullable()->after('currency');
            }
            if (! Schema::hasColumn('payroll_items', 'tax_rule_hash')) {
                $table->char('tax_rule_hash', 64)->nullable()->after('tax_rule_code');
            }
            if (! Schema::hasColumn('payroll_items', 'nhf_deduction')) {
                $table->decimal('nhf_deduction', 14, 2)->default(0)->after('tax_deduction');
            }
            if (! Schema::hasColumn('payroll_items', 'nsitf_contribution')) {
                $table->decimal('nsitf_contribution', 14, 2)->default(0)->after('employer_pf_contribution');
            }
            if (! Schema::hasColumn('payroll_items', 'proration_factor')) {
                $table->decimal('proration_factor', 10, 6)->default(1)->after('leave_days');
            }
            if (! Schema::hasColumn('payroll_items', 'snapshot_payload')) {
                $table->json('snapshot_payload')->nullable()->after('payment_reference');
            }
        });

        // PAY-02: Auditable FX conversion columns on overtimes
        if (Schema::hasTable('overtimes')) {
            Schema::table('overtimes', function (Blueprint $table) {
                if (! Schema::hasColumn('overtimes', 'fx_rate_to_payroll')) {
                    $table->decimal('fx_rate_to_payroll', 16, 6)->nullable()->after('currency');
                }
                if (! Schema::hasColumn('overtimes', 'converted_amount')) {
                    $table->decimal('converted_amount', 14, 2)->nullable()->after('fx_rate_to_payroll');
                }
                if (! Schema::hasColumn('overtimes', 'payroll_currency')) {
                    $table->char('payroll_currency', 3)->nullable()->after('converted_amount');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('overtimes')) {
            Schema::table('overtimes', function (Blueprint $table) {
                foreach (['payroll_currency', 'converted_amount', 'fx_rate_to_payroll'] as $col) {
                    if (Schema::hasColumn('overtimes', $col)) {
                        $table->dropColumn($col);
                    }
                }
            });
        }

        Schema::table('payroll_items', function (Blueprint $table) {
            foreach (['snapshot_payload', 'proration_factor', 'nsitf_contribution', 'nhf_deduction', 'tax_rule_hash', 'tax_rule_code', 'currency'] as $col) {
                if (Schema::hasColumn('payroll_items', $col)) {
                    $table->dropColumn($col);
                }
            }
        });

        if (Schema::hasTable('payroll_tax_rule_sets')) {
            Schema::table('payroll_tax_rule_sets', function (Blueprint $table) {
                foreach (['notes', 'version', 'verified_at', 'verified_by_user_id', 'verified_by_finance'] as $col) {
                    if (Schema::hasColumn('payroll_tax_rule_sets', $col)) {
                        $table->dropColumn($col);
                    }
                }
            });
        }

        try {
            Schema::table('employees', function (Blueprint $table) {
                $table->dropIndex(['termination_date']);
            });
        } catch (\Throwable) {
            // Index may already be absent
        }

        Schema::table('employees', function (Blueprint $table) {
            foreach (['tax_rule_set_code', 'payroll_currency', 'work_country', 'termination_date'] as $col) {
                if (Schema::hasColumn('employees', $col)) {
                    $table->dropColumn($col);
                }
            }
        });

        Schema::table('entities', function (Blueprint $table) {
            foreach (['probation_months', 'weekend_days', 'tax_rule_set_code', 'timezone', 'currency', 'country_code'] as $col) {
                if (Schema::hasColumn('entities', $col)) {
                    $table->dropColumn($col);
                }
            }
        });
    }
};
