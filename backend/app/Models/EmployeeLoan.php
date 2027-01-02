<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class EmployeeLoan extends Model
{
    protected $fillable = [
        'employee_id',
        'loan_reference',
        'principal_amount',
        'interest_rate_percent',
        'installment_count',
        'installment_amount',
        'issued_date',
        'first_installment_date',
        'status',
        'applied_by',
        'supervisor_approved_by',
        'supervisor_approved_at',
        'final_approved_by',
        'final_approved_at',
        'rejected_by',
        'rejected_at',
        'remarks',
    ];

    protected function casts(): array
    {
        return [
            'principal_amount' => 'decimal:2',
            'interest_rate_percent' => 'decimal:2',
            'installment_amount' => 'decimal:2',
            'issued_date' => 'date:Y-m-d',
            'first_installment_date' => 'date:Y-m-d',
            'supervisor_approved_at' => 'datetime',
            'final_approved_at' => 'datetime',
            'rejected_at' => 'datetime',
        ];
    }

    protected $appends = [
        'loan_number',
        'loan_type',
        'total_installments',
        'monthly_installment',
        'paid_installments',
        'remaining_balance',
    ];

    public function getLoanNumberAttribute(): string
    {
        return $this->loan_reference ?: "LN-{$this->id}";
    }

    public function getLoanTypeAttribute(): string
    {
        $remarks = trim((string) ($this->remarks ?? ''));
        if ($remarks !== '' && preg_match('/^\[([^\]]+)\]/', $remarks, $m)) {
            return trim($m[1]);
        }

        return $remarks !== '' ? mb_substr($remarks, 0, 60) : 'Staff Loan';
    }

    public function getTotalInstallmentsAttribute(): int
    {
        return (int) ($this->installment_count ?? 1);
    }

    public function getMonthlyInstallmentAttribute(): float
    {
        return (float) ($this->installment_amount ?? 0);
    }

    public function getPaidInstallmentsAttribute(): int
    {
        return $this->relationLoaded('installments')
            ? $this->installments->where('status', 'paid')->count()
            : $this->installments()->where('status', 'paid')->count();
    }

    public function getRemainingBalanceAttribute(): float
    {
        $principal = (float) ($this->principal_amount ?? 0);
        $interestRate = (float) ($this->interest_rate_percent ?? 0);
        $totalPayable = round($principal + (($principal * $interestRate) / 100), 2);
        $paid = $this->relationLoaded('installments')
            ? (float) $this->installments->where('status', 'paid')->sum('amount')
            : (float) $this->installments()->where('status', 'paid')->sum('amount');

        return round(max(0, $totalPayable - $paid), 2);
    }

    public function employee(): BelongsTo
    {
        return $this->belongsTo(Employee::class);
    }

    public function installments(): HasMany
    {
        return $this->hasMany(LoanInstallment::class);
    }

    public function applicant(): BelongsTo
    {
        return $this->belongsTo(User::class, 'applied_by');
    }
}
