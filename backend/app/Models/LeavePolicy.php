<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class LeavePolicy extends Model
{
    protected $fillable = [
        'leave_category_id',
        'entity_id',
        'country_code',
        'name',
        'days_allowed',
        'carry_forward_days',
        'requires_confirmed',
        'min_service_months',
        'requires_attachment',
        'approval_route',
        'count_calendar_days',
        'effective_year',
        'effective_from',
        'effective_to',
        'is_active',
    ];

    protected function casts(): array
    {
        return [
            'is_active' => 'boolean',
            'requires_confirmed' => 'boolean',
            'min_service_months' => 'integer',
            'requires_attachment' => 'boolean',
            'count_calendar_days' => 'boolean',
            'effective_from' => 'date:Y-m-d',
            'effective_to' => 'date:Y-m-d',
        ];
    }

    public function entity(): BelongsTo
    {
        return $this->belongsTo(Entity::class, 'entity_id', 'id');
    }

    public function category(): BelongsTo
    {
        return $this->belongsTo(LeaveCategory::class, 'leave_category_id');
    }
}
