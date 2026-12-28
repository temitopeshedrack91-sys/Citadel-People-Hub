<?php

namespace App\Models;

use App\Domain\Payroll\Rules\TaxRuleSet;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Str;

/**
 * Database-backed statutory payroll tax & contribution rule set (PAY-01 / PAY-02).
 *
 * Replaces browser localStorage statutory settings with a versioned, audited,
 * jurisdiction-scoped database authority supporting Legal & Finance verification.
 */
class PayrollTaxRuleSet extends Model
{
    public $incrementing = false;

    protected $keyType = 'string';

    protected $table = 'payroll_tax_rule_sets';

    protected $fillable = [
        'id',
        'code',
        'jurisdiction',
        'currency',
        'effective_from',
        'effective_to',
        'rounding_mode',
        'rules_payload',
        'rule_hash',
        'verified_by_legal',
        'verified_by_finance',
        'verified_by_user_id',
        'verified_at',
        'version',
        'notes',
    ];

    protected function casts(): array
    {
        return [
            'effective_from' => 'date:Y-m-d',
            'effective_to' => 'date:Y-m-d',
            'rules_payload' => 'array',
            'verified_by_legal' => 'boolean',
            'verified_by_finance' => 'boolean',
            'verified_at' => 'datetime',
            'version' => 'integer',
        ];
    }

    protected static function booted(): void
    {
        static::creating(function (self $model): void {
            if (empty($model->id)) {
                $model->id = (string) Str::uuid();
            }
        });
    }

    public function isFullyVerified(): bool
    {
        return (bool) $this->verified_by_legal && (bool) $this->verified_by_finance;
    }

    public function toDomainRuleSet(): TaxRuleSet
    {
        $payload = is_array($this->rules_payload) ? $this->rules_payload : [];

        return TaxRuleSet::fromArray(array_merge($payload, [
            'code' => $this->code,
            'jurisdiction' => $this->jurisdiction,
            'currency' => $this->currency,
            'effective_from' => $this->effective_from?->format('Y-m-d') ?? ($payload['effective_from'] ?? '2021-01-01'),
            'effective_to' => $this->effective_to?->format('Y-m-d') ?? ($payload['effective_to'] ?? null),
            'rounding_mode' => $this->rounding_mode ?: ($payload['rounding_mode'] ?? 'half_up'),
            'verified_by_legal' => (bool) $this->verified_by_legal,
            'notes' => $this->notes ?? ($payload['notes'] ?? ''),
        ]));
    }
}
