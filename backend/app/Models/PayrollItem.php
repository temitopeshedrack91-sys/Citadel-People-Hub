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
        'salary_assignment_id',
        'pay_frequency',
        'currency',
        'tax_rule_code',
        'tax_rule_hash',
        'basic_monthly',
        'housing_monthly',
        'transport_monthly',
        'other_monthly_allowance',
        'monthly_gross',
        'days_in_month',
        'days_worked',
        'earning_per_day',
        'month_gross',
        'leave_allowance',
        'leave_request_id',
        'total_gross_with_leave',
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
        'development_levy_deduction',
        'other_deduction',
        'provident_fund_deduction',
        'voluntary_pension_deduction',
        'paye_etr',
        'employer_pf_contribution',
        'nsitf_contribution',
        'tax_deduction',
        'nhf_deduction',
        'total_deduction',
        'net_payable',
        'payment_status',
        'payment_reference',
        'calculation_status',
        'snapshot_payload',
    ];

    protected function casts(): array
    {
        return [
            'basic_monthly' => 'decimal:2',
            'housing_monthly' => 'decimal:2',
            'transport_monthly' => 'decimal:2',
            'other_monthly_allowance' => 'decimal:2',
            'monthly_gross' => 'decimal:2',
            'days_in_month' => 'integer',
            'days_worked' => 'integer',
            'earning_per_day' => 'decimal:2',
            'month_gross' => 'decimal:2',
            'leave_allowance' => 'decimal:2',
            'total_gross_with_leave' => 'decimal:2',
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
            'development_levy_deduction' => 'decimal:2',
            'other_deduction' => 'decimal:2',
            'provident_fund_deduction' => 'decimal:2',
            'voluntary_pension_deduction' => 'decimal:2',
            'paye_etr' => 'decimal:4',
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
        if (isset($this->attributes['total_gross_with_leave']) && (float) $this->attributes['total_gross_with_leave'] > 0) {
            return (float) $this->attributes['total_gross_with_leave'];
        }

        return (float) ($this->basic_salary ?? 0)
            + (float) ($this->allowance_total ?? 0)
            + (float) ($this->leave_allowance ?? 0)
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

    public function salaryAssignment(): BelongsTo
    {
        return $this->belongsTo(EmployeeSalaryTemplate::class, 'salary_assignment_id');
    }

    public function leaveRequest(): BelongsTo
    {
        return $this->belongsTo(LeaveRequest::class, 'leave_request_id');
    }

    public function deductions(): HasMany
    {
        return $this->hasMany(PayrollItemDeduction::class);
    }
}
