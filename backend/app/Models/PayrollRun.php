<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class PayrollRun extends Model
{
    protected $fillable = [
        'pay_frequency',
        'entity_id',
        'currency',
        'tax_rule_code',
        'tax_rule_hash',
        'run_type',
        'calculation_mode',
        'days_in_month',
        'parent_run_id',
        'payroll_year',
        'payroll_month',
        'payroll_week',
        'period_label',
        'period_start',
        'period_end',
        'pay_date',
        'status',
        'gross_total',
        'deduction_total',
        'net_total',
        'created_by',
        'submitted_by',
        'submitted_at',
        'approved_by',
        'approved_at',
        'rejected_by',
        'rejected_at',
        'rejection_reason',
        'processed_by',
        'processed_at',
    ];

    protected function casts(): array
    {
        return [
            'period_start' => 'date:Y-m-d',
            'period_end' => 'date:Y-m-d',
            'pay_date' => 'date:Y-m-d',
            'days_in_month' => 'integer',
            'gross_total' => 'decimal:2',
            'deduction_total' => 'decimal:2',
            'net_total' => 'decimal:2',
            'submitted_at' => 'datetime',
            'approved_at' => 'datetime',
            'rejected_at' => 'datetime',
            'processed_at' => 'datetime',
        ];
    }

    protected $appends = [
        'run_number',
        'title',
        'total_gross',
        'total_deduction',
        'total_net',
    ];

    public function getRunNumberAttribute(): string
    {
        $year = $this->payroll_year ?: date('Y');
        return "PR-{$year}-" . str_pad((string) $this->id, 3, '0', STR_PAD_LEFT);
    }

    public function getTitleAttribute(): string
    {
        return $this->period_label ?: "Payroll Run ({$this->period_start} - {$this->period_end})";
    }

    public function getTotalGrossAttribute(): float
    {
        return (float) ($this->gross_total ?? 0);
    }

    public function getTotalDeductionAttribute(): float
    {
        return (float) ($this->deduction_total ?? 0);
    }

    public function getTotalNetAttribute(): float
    {
        return (float) ($this->net_total ?? 0);
    }

    public function items(): HasMany
    {
        return $this->hasMany(PayrollItem::class);
    }

    public function processor(): BelongsTo
    {
        return $this->belongsTo(User::class, 'processed_by');
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function submitter(): BelongsTo
    {
        return $this->belongsTo(User::class, 'submitted_by');
    }

    public function approver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    public function entity(): BelongsTo
    {
        return $this->belongsTo(Entity::class, 'entity_id', 'id');
    }

    public function parentRun(): BelongsTo
    {
        return $this->belongsTo(self::class, 'parent_run_id');
    }

    public function adjustmentRuns(): HasMany
    {
        return $this->hasMany(self::class, 'parent_run_id');
    }
}
