<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Engine;

use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\ValueObjects\PayPeriod;

/**
 * Computes payable days and proration factor for mid-period hires,
 * mid-period terminations, unpaid leave, or explicit attendance overrides.
 */
final class ProrationCalculator
{
    /**
     * @return array{period_days: int, worked_days: int, factor: string}
     */
    public function calculate(EmployeePeriodInput $input, PayPeriod $period): array
    {
        $periodDays = $period->denominatorDays();

        if ($input->explicitDaysWorked !== null) {
            $workedDays = max(0, min($periodDays, $input->explicitDaysWorked - $input->unpaidLeaveDays));

            return [
                'period_days' => $periodDays,
                'worked_days' => $workedDays,
                'factor' => bcdiv((string) $workedDays, (string) $periodDays, 8),
            ];
        }

        $comp = $input->compensation;
        $effectiveStart = $comp->hireDate > $period->startDate ? $comp->hireDate : $period->startDate;
        $effectiveEnd = ($comp->terminationDate !== null && $comp->terminationDate < $period->endDate)
            ? $comp->terminationDate
            : $period->endDate;

        if ($effectiveEnd < $effectiveStart) {
            return [
                'period_days' => $periodDays,
                'worked_days' => 0,
                'factor' => '0.00000000',
            ];
        }

        $isFullPeriod = $effectiveStart == $period->startDate && $effectiveEnd == $period->endDate;

        if ($isFullPeriod) {
            $eligibleDays = $periodDays;
        } elseif ($period->prorationBasis === PayPeriod::BASIS_WORKING_DAYS) {
            $eligibleDays = $period->workingDays($effectiveStart, $effectiveEnd);
        } else {
            // Calendar days inclusive (capped at periodDays for fixed_30)
            $calendarEligible = (int) $effectiveStart->diff($effectiveEnd)->days + 1;
            $eligibleDays = min($periodDays, $calendarEligible);
        }

        $workedDays = max(0, $eligibleDays - $input->unpaidLeaveDays);

        return [
            'period_days' => $periodDays,
            'worked_days' => $workedDays,
            'factor' => bcdiv((string) $workedDays, (string) $periodDays, 8),
        ];
    }
}
