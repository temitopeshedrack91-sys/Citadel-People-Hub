<?php

declare(strict_types=1);

namespace App\Domain\Payroll\DTO;

use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;

/**
 * Immutable calculated payslip for one employee in a pay run.
 * Captures every intermediate total, line item, proration metadata, tax rate,
 * employer contribution, and rule-set hash for audit reproducibility.
 */
final readonly class PayslipSnapshot
{
    /**
     * @param  list<PayrollLineItem>  $earnings
     * @param  list<PayrollLineItem>  $deductions
     * @param  list<PayrollLineItem>  $employerContributions
     * @param  list<string>  $warnings
     */
    public function __construct(
        public string $employeeId,
        public string $employeeName,
        public string $role,
        public string $periodCode,
        public PayFrequency $payFrequency,
        public int $periodDays,
        public int $workedDays,
        public string $prorationFactor,
        public Money $earningPerDay,
        public Money $proratedGross,
        public Money $totalGross,
        public Money $annualizedGross,
        public Money $totalTaxReliefs,
        public Money $annualTaxableIncome,
        public Money $payeTax,
        public string $effectiveTaxRatePercent,
        public Money $employeePension,
        public Money $otherStatutoryDeductions,
        public Money $voluntaryDeductions,
        public Money $totalDeductions,
        public Money $netPay,
        public Money $deductionShortfall,
        public Money $employerPension,
        public Money $employerNsitf,
        public Money $totalEmployerContributions,
        public array $earnings,
        public array $deductions,
        public array $employerContributions,
        public string $taxRuleCode,
        public string $taxRuleHash,
        public array $warnings = [],
    ) {}
}
