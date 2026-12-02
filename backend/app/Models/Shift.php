<?php

namespace App\Models;

use Carbon\Carbon;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Shift extends Model
{
    protected $fillable = [
        'name',
        'start_time',
        'end_time',
        'grace_in',
        'grace_out',
        'total_hours',
        'is_active',
    ];

    protected function casts(): array
    {
        return [
            'grace_in' => 'integer',
            'grace_out' => 'integer',
            'total_hours' => 'decimal:2',
            'is_active' => 'boolean',
        ];
    }

    public function employees(): HasMany
    {
        return $this->hasMany(Employee::class, 'shift_id');
    }

    public static function computeDurationHours(string $startTime, string $endTime): float
    {
        $start = Carbon::parse('2026-01-01 '.$startTime);
        $end = Carbon::parse('2026-01-01 '.$endTime);
        if ($end->lessThanOrEqualTo($start)) {
            $end->addDay();
        }

        return round($start->diffInMinutes($end) / 60, 2);
    }
}
