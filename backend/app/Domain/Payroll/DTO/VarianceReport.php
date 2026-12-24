<?php

declare(strict_types=1);

namespace App\Domain\Payroll\DTO;

use App\Domain\Payroll\ValueObjects\Money;

/**
 * Comparative variance report between a candidate pay run and a baseline pay run
 * (mirrors SeamlessPayroll's pre-approval variance review).
 */
final readonly class VarianceReport
{
    /**
     * @param  array<string, array{employee_id: string, employee_name: string, status: string, previous_gross: string, current_gross: string, gross_delta: string, previous_net: string, current_net: string, net_delta: string}>  $employeeVariances
     */
    public function __construct(
        public string $baselineRunId,
        public string $currentRunId,
        public Money $totalGrossDelta,
        public Money $totalTaxDelta,
        public Money $totalNetDelta,
        public Money $totalEmployerCostDelta,
        public array $employeeVariances,
    ) {}
}
