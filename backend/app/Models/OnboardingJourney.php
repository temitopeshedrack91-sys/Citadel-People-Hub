<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class OnboardingJourney extends Model
{
    use HasUuids;

    protected $fillable = [
        'employee_id',
        'employee_record_id',
        'journey_data',
        'version',
        'probation_status',
        'probation_end_date',
        'probation_decision_by',
        'probation_decided_at',
        'probation_decision_notes',
    ];

    protected function casts(): array
    {
        return [
            'journey_data' => 'array',
            'version' => 'integer',
            'probation_end_date' => 'date:Y-m-d',
            'probation_decided_at' => 'datetime',
        ];
    }

    public function employee(): BelongsTo
    {
        return $this->belongsTo(Employee::class);
    }

    public function employeeRecord(): BelongsTo
    {
        return $this->belongsTo(Employee::class, 'employee_record_id');
    }
}
