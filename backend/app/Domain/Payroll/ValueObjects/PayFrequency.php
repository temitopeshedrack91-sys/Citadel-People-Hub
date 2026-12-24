<?php

declare(strict_types=1);

namespace App\Domain\Payroll\ValueObjects;

enum PayFrequency: string
{
    case Monthly = 'monthly';
    case SemiMonthly = 'semi_monthly';
    case BiWeekly = 'bi_weekly';
    case Weekly = 'weekly';

    public function periodsPerYear(): int
    {
        return match ($this) {
            self::Monthly => 12,
            self::SemiMonthly => 24,
            self::BiWeekly => 26,
            self::Weekly => 52,
        };
    }
}
