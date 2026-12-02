<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class LeaveCategory extends Model
{
    protected $fillable = [
        'name',
        'code',
        'is_paid',
        'annual_quota',
        'encashable',
        'carry_forward_limit',
        'description',
        'is_active',
    ];

    protected function casts(): array
    {
        return [
            'is_paid' => 'boolean',
            'annual_quota' => 'integer',
            'encashable' => 'boolean',
            'carry_forward_limit' => 'integer',
            'is_active' => 'boolean',
        ];
    }

    public function policies(): HasMany
    {
        return $this->hasMany(LeavePolicy::class);
    }
}
