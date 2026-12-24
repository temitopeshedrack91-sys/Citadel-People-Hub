<?php

declare(strict_types=1);

namespace App\Domain\Payroll\DTO;

use App\Domain\Payroll\ValueObjects\Money;

/**
 * Per-employee input bundle for a single pay run period.
 */
final readonly class EmployeePeriodInput
{
    /**
     * @param  list<PayrollLineItem>  $extraEarnings  e.g. Leave Allowance, Bonus, Overtime
     * @param  list<PayrollLineItem>  $voluntaryDeductions  e.g. Loan Deduction, Development Levy, Cooperative
     * @param  list<RetroAdjustment>  $retroAdjustments  Auditable deltas referencing finalized pay runs
     */
    public function __construct(
        public EmployeeCompensation $compensation,
        public ?int $explicitDaysWorked = null,
        public int $unpaidLeaveDays = 0,
        public array $extraEarnings = [],
        public array $voluntaryDeductions = [],
        public array $retroAdjustments = [],
        public ?string $overridePayeEffectiveRatePercent = null,
    ) {}

    public function hasExtraEarnings(): bool
    {
        return $this->extraEarnings !== [];
    }

    public function totalExtraEarnings(string $currency): Money
    {
        $total = Money::zero($currency);
        foreach ($this->extraEarnings as $item) {
            $total = $total->add($item->amount);
        }

        return $total;
    }
}
