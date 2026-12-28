<?php

namespace App\Services;

use App\Models\Employee;
use App\Models\Entity;
use App\Models\Holiday;
use Carbon\CarbonImmutable;

/**
 * LVE-01: Single authoritative working-day and chargeable-leave-day calculator.
 *
 * Shared across Leave balances/approvals, Attendance On-Leave synchronization,
 * and Payroll unpaid-leave/working-day computations so the same leave request
 * NEVER produces conflicting day counts across modules.
 */
class WorkingDayCalculator
{
    /** @var array<int, string> */
    public const DEFAULT_WEEKEND_DAYS = ['Saturday', 'Sunday'];

    /**
     * Resolve configured weekend day names for an entity (e.g. ['Saturday','Sunday'] or ['Friday','Saturday']).
     *
     * @return array<int, string>
     */
    public function resolveWeekendDays(?Entity $entity = null): array
    {
        $configured = $entity?->weekend_days;
        if (is_array($configured) && $configured !== []) {
            return array_values(array_unique(array_map(
                static fn ($d): string => ucfirst(strtolower(trim((string) $d))),
                $configured
            )));
        }

        return self::DEFAULT_WEEKEND_DAYS;
    }

    /**
     * Resolve effective country code for an employee/entity pair.
     */
    public function resolveCountryCode(?Employee $employee = null, ?Entity $entity = null): ?string
    {
        $code = $employee?->work_country ?: $entity?->country_code ?: $employee?->entity?->country_code;

        return $code ? strtoupper(trim((string) $code)) : null;
    }

    /**
     * Return a map of `Y-m-d => true` for approved holidays applicable to the given entity, country, and region.
     *
     * @return array<string, bool>
     */
    public function holidayDateSet(
        string $startDate,
        string $endDate,
        ?Entity $entity = null,
        ?string $countryCode = null,
        ?string $region = null,
    ): array {
        return Holiday::approvedHolidayDateSet(
            $startDate,
            $endDate,
            $entity?->id,
            $countryCode ?: $entity?->country_code,
            $region,
        );
    }

    /**
     * Return the exact list of chargeable `Y-m-d` dates between $startDate and $endDate inclusive.
     *
     * - When `$countCalendarDays === true` (e.g., statutory calendar-day Maternity/Paternity leave):
     *   every calendar date in the range is included.
     * - When `$countCalendarDays === false` (standard working-day leave):
     *   excludes entity-configured weekend days AND applicable entity/country/regional approved holidays.
     *
     * @return array<int, string>
     */
    public function chargeableDates(
        string $startDate,
        string $endDate,
        ?Entity $entity = null,
        bool $countCalendarDays = false,
        ?string $countryCode = null,
        ?string $region = null,
    ): array {
        $start = CarbonImmutable::createFromFormat('Y-m-d', $startDate)->startOfDay();
        $end = CarbonImmutable::createFromFormat('Y-m-d', $endDate)->startOfDay();
        if ($end->lt($start)) {
            return [];
        }

        $weekendSet = array_flip($this->resolveWeekendDays($entity));
        $holidays = $countCalendarDays
            ? []
            : $this->holidayDateSet($startDate, $endDate, $entity, $countryCode, $region);

        $dates = [];
        $cursor = $start;
        while ($cursor->lte($end)) {
            $ymd = $cursor->format('Y-m-d');
            if ($countCalendarDays) {
                $dates[] = $ymd;
            } else {
                $dayName = $cursor->format('l'); // Monday..Sunday
                if (! isset($weekendSet[$dayName]) && ! isset($holidays[$ymd])) {
                    $dates[] = $ymd;
                }
            }
            $cursor = $cursor->addDay();
        }

        return $dates;
    }

    /**
     * Return working dates (always excluding weekends & applicable holidays) for Attendance & Payroll.
     *
     * @return array<int, string>
     */
    public function workingDates(
        string $startDate,
        string $endDate,
        ?Entity $entity = null,
        ?string $countryCode = null,
        ?string $region = null,
    ): array {
        return $this->chargeableDates($startDate, $endDate, $entity, false, $countryCode, $region);
    }

    /**
     * Count chargeable leave days across [startDate, endDate] inclusive.
     */
    public function countChargeableDays(
        string $startDate,
        string $endDate,
        ?Entity $entity = null,
        bool $countCalendarDays = false,
        ?string $countryCode = null,
        ?string $region = null,
    ): int {
        return count($this->chargeableDates($startDate, $endDate, $entity, $countCalendarDays, $countryCode, $region));
    }

    /**
     * Count working days in [startDate, endDate] inclusive (excluding entity weekends & approved holidays).
     */
    public function countWorkingDays(
        string $startDate,
        string $endDate,
        ?Entity $entity = null,
        ?string $countryCode = null,
        ?string $region = null,
    ): int {
        return count($this->workingDates($startDate, $endDate, $entity, $countryCode, $region));
    }

    /**
     * Split exact chargeable days across calendar years (e.g. Dec 30 - Jan 3).
     *
     * @return array<int, int> map of calendar year => exact chargeable days in that year
     */
    public function yearDayBuckets(
        string $startDate,
        string $endDate,
        ?Entity $entity = null,
        bool $countCalendarDays = false,
        ?string $countryCode = null,
        ?string $region = null,
    ): array {
        $dates = $this->chargeableDates($startDate, $endDate, $entity, $countCalendarDays, $countryCode, $region);
        $buckets = [];
        foreach ($dates as $ymd) {
            $year = (int) substr($ymd, 0, 4);
            $buckets[$year] = ($buckets[$year] ?? 0) + 1;
        }

        return $buckets;
    }
}
