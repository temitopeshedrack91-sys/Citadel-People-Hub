<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Holiday extends Model
{
    protected $fillable = [
        'user_id',
        'title',
        'from_date',
        'to_date',
        'note',
        'recurring',
        'region',
        'entity_id',
        'country_code',
        'is_approved',
        'approved_by',
        'approved_at',
    ];

    protected function casts(): array
    {
        return [
            'from_date' => 'date:Y-m-d',
            'to_date' => 'date:Y-m-d',
            'recurring' => 'boolean',
            'is_approved' => 'boolean',
            'approved_at' => 'datetime',
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function approver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    /**
     * Project this holiday's [from_date, to_date] onto a specific target year when recurring.
     * Handles leap-day (Feb 29) and year-boundary spans safely.
     *
     * @return array{0: string, 1: string}
     */
    public function projectedBoundsForYear(int $targetYear): array
    {
        $from = $this->from_date->copy();
        $to = $this->to_date->copy();
        if (! $this->recurring) {
            return [$from->format('Y-m-d'), $to->format('Y-m-d')];
        }

        $spanDays = max(0, (int) $from->diffInDays($to));
        $month = (int) $from->month;
        $day = (int) $from->day;
        $daysInMonth = (int) \Carbon\Carbon::createFromDate($targetYear, $month, 1)->daysInMonth;
        $projectedFrom = \Carbon\Carbon::createFromDate($targetYear, $month, min($day, $daysInMonth))->startOfDay();
        $projectedTo = $projectedFrom->copy()->addDays($spanDays);

        return [$projectedFrom->format('Y-m-d'), $projectedTo->format('Y-m-d')];
    }

    /**
     * Build a set of Y-m-d date strings covered by approved holidays within [startDate, endDate],
     * optionally scoped by entity, country code, and region (global holidays with null scope always apply).
     *
     * @return array<string, bool>
     */
    public static function approvedHolidayDateSet(
        string $startDate,
        string $endDate,
        ?string $entityId = null,
        ?string $countryCode = null,
        ?string $region = null
    ): array {
        $start = \Carbon\Carbon::createFromFormat('Y-m-d', $startDate)->startOfDay();
        $end = \Carbon\Carbon::createFromFormat('Y-m-d', $endDate)->startOfDay();
        if ($end->lt($start)) {
            return [];
        }

        $startYear = (int) $start->year;
        $endYear = (int) $end->year;
        $entityAliases = $entityId !== null && trim($entityId) !== '' ? Entity::matchingEntityIds($entityId) : [];
        $countryUpper = $countryCode !== null && trim($countryCode) !== '' ? strtoupper(trim($countryCode)) : null;
        $regionLower = $region !== null && trim($region) !== '' ? strtolower(trim($region)) : null;

        $holidays = self::query()->where('is_approved', true)->get();
        $dateSet = [];

        foreach ($holidays as $holiday) {
            // Entity filter: null applies globally; otherwise must match caller's entity aliases
            if (! empty($holiday->entity_id)) {
                if ($entityAliases === [] || ! in_array((string) $holiday->entity_id, $entityAliases, true)) {
                    continue;
                }
            }
            // Country filter: null applies globally; otherwise must match caller's country
            if (! empty($holiday->country_code)) {
                if ($countryUpper === null || strtoupper(trim((string) $holiday->country_code)) !== $countryUpper) {
                    continue;
                }
            }
            // Region filter: null/empty/'all'/'all entities' applies nationally; otherwise must match caller's region
            if (! empty($holiday->region) && ! in_array(strtolower(trim((string) $holiday->region)), ['all', 'all entities'], true)) {
                if ($regionLower !== null && strtolower(trim((string) $holiday->region)) !== $regionLower) {
                    continue;
                }
            }

            $years = $holiday->recurring ? range($startYear - 1, $endYear) : [(int) $holiday->from_date->year];
            foreach ($years as $yr) {
                [$projFrom, $projTo] = $holiday->projectedBoundsForYear((int) $yr);
                if ($projTo < $startDate || $projFrom > $endDate) {
                    continue;
                }
                $cursor = \Carbon\Carbon::createFromFormat('Y-m-d', max($projFrom, $startDate))->startOfDay();
                $limit = \Carbon\Carbon::createFromFormat('Y-m-d', min($projTo, $endDate))->startOfDay();
                while ($cursor->lte($limit)) {
                    $dateSet[$cursor->format('Y-m-d')] = true;
                    $cursor->addDay();
                }
            }
        }

        return $dateSet;
    }

    public static function isApprovedHoliday(string $dateYmd, ?string $entityId = null, ?string $countryCode = null, ?string $region = null): bool
    {
        return isset(self::approvedHolidayDateSet($dateYmd, $dateYmd, $entityId, $countryCode, $region)[$dateYmd]);
    }
}
