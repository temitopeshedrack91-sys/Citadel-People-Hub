<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // REC-03 & REC-04: Two-stage interview tracking and historical backfill flag
        if (Schema::hasTable('candidate_interviews')) {
            Schema::table('candidate_interviews', function (Blueprint $table) {
                if (! Schema::hasColumn('candidate_interviews', 'interview_stage')) {
                    $table->unsignedTinyInteger('interview_stage')->default(1)->after('interview_title');
                }
                if (! Schema::hasColumn('candidate_interviews', 'interview_mode')) {
                    $table->string('interview_mode', 40)->nullable()->after('interview_stage');
                }
                if (! Schema::hasColumn('candidate_interviews', 'is_historical')) {
                    $table->boolean('is_historical')->default(false)->after('result');
                }
            });
        }

        // REC-03: Executive waiver metadata on job vacancies
        if (Schema::hasTable('job_vacancies')) {
            Schema::table('job_vacancies', function (Blueprint $table) {
                if (! Schema::hasColumn('job_vacancies', 'executive_waiver_reason')) {
                    $table->text('executive_waiver_reason')->nullable()->after('status');
                }
                if (! Schema::hasColumn('job_vacancies', 'executive_waiver_by')) {
                    $table->unsignedBigInteger('executive_waiver_by')->nullable()->after('executive_waiver_reason');
                }
            });
        }

        // ONB-01: Explicit Day-90 probation confirmation workflow on onboarding_journeys
        if (Schema::hasTable('onboarding_journeys')) {
            Schema::table('onboarding_journeys', function (Blueprint $table) {
                if (! Schema::hasColumn('onboarding_journeys', 'probation_status')) {
                    $table->string('probation_status', 32)->default('in_probation')->index()->after('version');
                }
                if (! Schema::hasColumn('onboarding_journeys', 'probation_end_date')) {
                    $table->date('probation_end_date')->nullable()->after('probation_status');
                }
                if (! Schema::hasColumn('onboarding_journeys', 'probation_decision_by')) {
                    $table->unsignedBigInteger('probation_decision_by')->nullable()->after('probation_end_date');
                }
                if (! Schema::hasColumn('onboarding_journeys', 'probation_decided_at')) {
                    $table->timestamp('probation_decided_at')->nullable()->after('probation_decision_by');
                }
                if (! Schema::hasColumn('onboarding_journeys', 'probation_decision_notes')) {
                    $table->text('probation_decision_notes')->nullable()->after('probation_decided_at');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('onboarding_journeys')) {
            try {
                Schema::table('onboarding_journeys', function (Blueprint $table) {
                    $table->dropIndex(['probation_status']);
                });
            } catch (\Throwable) {
                // Index may already be absent
            }

            Schema::table('onboarding_journeys', function (Blueprint $table) {
                foreach (['probation_decision_notes', 'probation_decided_at', 'probation_decision_by', 'probation_end_date', 'probation_status'] as $col) {
                    if (Schema::hasColumn('onboarding_journeys', $col)) {
                        $table->dropColumn($col);
                    }
                }
            });
        }

        if (Schema::hasTable('job_vacancies')) {
            Schema::table('job_vacancies', function (Blueprint $table) {
                foreach (['executive_waiver_by', 'executive_waiver_reason'] as $col) {
                    if (Schema::hasColumn('job_vacancies', $col)) {
                        $table->dropColumn($col);
                    }
                }
            });
        }

        if (Schema::hasTable('candidate_interviews')) {
            Schema::table('candidate_interviews', function (Blueprint $table) {
                foreach (['is_historical', 'interview_mode', 'interview_stage'] as $col) {
                    if (Schema::hasColumn('candidate_interviews', $col)) {
                        $table->dropColumn($col);
                    }
                }
            });
        }
    }
};
