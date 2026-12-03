<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Bonus extends Model
{
    protected $fillable = [
        'employee_id',
        'title',
        'amount',
        'bonus_date',
        'bonus_type',
        'remarks',
        'created_by',
    ];

    protected $appends = ['bonus_name'];

    protected function casts(): array
    {
        return [
            'amount' => 'decimal:2',
            'bonus_date' => 'date:Y-m-d',
        ];
    }

    public function getBonusNameAttribute(): string
    {
        return (string) ($this->attributes['title'] ?? '');
    }

    public function employee(): BelongsTo
    {
        return $this->belongsTo(Employee::class);
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }
}
