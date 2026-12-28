<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class CandidateInterview extends Model
{
    use HasFactory;

    protected $fillable = [
        'candidate_id',
        'interview_title',
        'interview_stage',
        'interview_mode',
        'interviewer_id',
        'scheduled_date',
        'scheduled_time',
        'notes',
        'result',
        'is_historical',
    ];

    protected $casts = [
        'scheduled_date' => 'date',
        'interview_stage' => 'integer',
        'is_historical' => 'boolean',
    ];

    public function candidate(): BelongsTo
    {
        return $this->belongsTo(Candidate::class);
    }

    public function interviewer(): BelongsTo
    {
        return $this->belongsTo(Employee::class, 'interviewer_id');
    }
}
