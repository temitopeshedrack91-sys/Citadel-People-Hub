<?php

declare(strict_types=1);

namespace App\Domain\Payroll\ValueObjects;

use DateInterval;
use DatePeriod;
use DateTimeImmutable;
use InvalidArgumentException;

final readonly class PayPeriod
{
    public const BASIS_CALENDAR_DAYS = 'calendar_days';
    public const BASIS_WORKING_DAYS = 'working_days';
    public const BASIS_FIXED_30 = 'fixed_30';

    public function __construct(
        public string $code,
        public DateTimeImmutable $startDate,
        public DateTimeImmutable $endDate,
        public PayFrequency $frequency = PayFrequency::Monthly,
        public string $prorationBasis = self::BASIS_CALENDAR_DAYS,
        public ?int $explicitPeriodDays = null,
    ) {
        if ($this->endDate < $this->startDate) {
            throw new InvalidArgumentException('Pay period end date cannot precede start date.');
        }

        if (! in_array($this->prorationBasis, [self::BASIS_CALENDAR_DAYS, self::BASIS_WORKING_DAYS, self::BASIS_FIXED_30], true)) {
            throw new InvalidArgumentException("Unsupported proration basis: {$this->prorationBasis}");
        }

        if ($this->explicitPeriodDays !== null && ($this->explicitPeriodDays < 1 || $this->explicitPeriodDays > 31)) {
            throw new InvalidArgumentException('Number of days in the period must be between 1 and 31.');
        }
    }

    public function calendarDays(): int
    {
        return (int) $this->startDate->diff($this->endDate)->days + 1;
    }

    public function workingDays(?DateTimeImmutable $from = null, ?DateTimeImmutable $to = null): int
    {
        $start = $from ?? $this->startDate;
        $end = $to ?? $this->endDate;
        if ($end < $start) {
            return 0;
        }

        $count = 0;
        $period = new DatePeriod($start, new DateInterval('P1D'), $end->modify('+1 day'));
        foreach ($period as $day) {
            $isoDayOfWeek = (int) $day->format('N');
            if ($isoDayOfWeek <= 5) {
                $count++;
            }
        }

        return $count;
    }

    public function denominatorDays(): int
    {
        if ($this->explicitPeriodDays !== null) {
            return $this->explicitPeriodDays;
        }

        return match ($this->prorationBasis) {
            self::BASIS_FIXED_30 => 30,
            self::BASIS_WORKING_DAYS => max(1, $this->workingDays()),
            default => $this->calendarDays(),
        };
    }

    public function periodsPerYear(): int
    {
        return $this->frequency->periodsPerYear();
    }
}
