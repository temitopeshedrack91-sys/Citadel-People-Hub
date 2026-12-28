<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class PayrollItem extends Model
{
    protected $fillable = [
        'payroll_run_id',
        'employee_id',
        'pay_frequency',
        'currency',
        'tax_rule_code',
        'tax_rule_hash',
        'basic_salary',
        'allowance_total',
        'bonus_total',
        'overtime_hours',
        'overtime_amount',
        'attendance_days',
        'work_duration_hours',
        'leave_days',
        'proration_factor',
        'loan_deduction',
        'other_deduction',
        'provident_fund_deduction',
        'employer_pf_contribution',
        'nsitf_contribution',
        'tax_deduction',
        'nhf_deduction',
        'total_deduction',
        'net_payable',
        'payment_status',
        'payment_reference',
        'snapshot_payload',
    ];

    protected function casts(): array
    {
        return [
            'basic_salary' => 'decimal:2',
            'allowance_total' => 'decimal:2',
            'bonus_total' => 'decimal:2',
            'overtime_hours' => 'decimal:2',
            'overtime_amount' => 'decimal:2',
            'attendance_days' => 'integer',
            'work_duration_hours' => 'decimal:2',
            'leave_days' => 'integer',
            'proration_factor' => 'decimal:6',
            'loan_deduction' => 'decimal:2',
            'other_deduction' => 'decimal:2',
            'provident_fund_deduction' => 'decimal:2',
            'employer_pf_contribution' => 'decimal:2',
            'nsitf_contribution' => 'decimal:2',
            'tax_deduction' => 'decimal:2',
            'nhf_deduction' => 'decimal:2',
            'total_deduction' => 'decimal:2',
            'net_payable' => 'decimal:2',
            'snapshot_payload' => 'array',
        ];
    }

    protected $appends = [
        'gross_salary',
        'net_salary',
        'tax_amount',
        'provident_fund_amount',
        'loan_repayment_amount',
    ];

    public function getGrossSalaryAttribute(): float
    {
        return (float) ($this->basic_salary ?? 0)
            + (float) ($this->allowance_total ?? 0)
            + (float) ($this->bonus_total ?? 0)
            + (float) ($this->overtime_amount ?? 0);
    }

    public function getNetSalaryAttribute(): float
    {
        return (float) ($this->net_payable ?? 0);
    }

    public function getTaxAmountAttribute(): float
    {
        return (float) ($this->tax_deduction ?? 0);
    }

    public function getProvidentFundAmountAttribute(): float
    {
        return (float) ($this->provident_fund_deduction ?? 0);
    }

    public function getLoanRepaymentAmountAttribute(): float
    {
        return (float) ($this->loan_deduction ?? 0);
    }

    public function payrollRun(): BelongsTo
    {
        return $this->belongsTo(PayrollRun::class);
    }

    public function employee(): BelongsTo
    {
        return $this->belongsTo(Employee::class);
    }

    public function deductions(): HasMany
    {
        return $this->hasMany(PayrollItemDeduction::class);
    }
}
