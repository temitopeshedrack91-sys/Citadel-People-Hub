<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Atomic, transaction-safe sequence generator for human-readable HRIS document numbers
 * (e.g., CLM-2026-0001, LN-2026-0001, PR-2026-0001) on PostgreSQL.
 */
class DocumentSequenceService
{
    /**
     * Generate the next formatted sequence code atomically using row-level locking.
     *
     * @param  string  $prefix  Short code prefix (e.g., 'CLM', 'LN', 'PR')
     * @param  string  $periodKey  Year or period scope (e.g., '2026')
     * @param  int  $padLength  Zero-padding width for the numeric counter
     * @param  callable|null  $bootstrapMaxResolver  Optional callback returning the highest existing integer in the target table
     */
    public static function nextCode(
        string $prefix,
        string $periodKey,
        int $padLength = 4,
        ?callable $bootstrapMaxResolver = null
    ): string {
        return DB::transaction(function () use ($prefix, $periodKey, $padLength, $bootstrapMaxResolver): string {
            $baselineMax = $bootstrapMaxResolver ? (int) $bootstrapMaxResolver() : 0;

            if (Schema::hasTable('document_sequences')) {
                $row = DB::table('document_sequences')
                    ->where('prefix', $prefix)
                    ->where('period_key', $periodKey)
                    ->lockForUpdate()
                    ->first();

                if (! $row) {
                    $nextValue = $baselineMax + 1;
                    DB::table('document_sequences')->insert([
                        'prefix' => $prefix,
                        'period_key' => $periodKey,
                        'current_value' => $nextValue,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                } else {
                    $nextValue = max((int) $row->current_value, $baselineMax) + 1;
                    DB::table('document_sequences')
                        ->where('id', $row->id)
                        ->update([
                            'current_value' => $nextValue,
                            'updated_at' => now(),
                        ]);
                }
            } else {
                $nextValue = $baselineMax + 1;
            }

            return sprintf(
                '%s-%s-%s',
                strtoupper($prefix),
                $periodKey,
                str_pad((string) $nextValue, $padLength, '0', STR_PAD_LEFT)
            );
        });
    }
}
