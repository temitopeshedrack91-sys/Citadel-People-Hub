<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class LeaveWebhookEndpoint extends Model
{
    protected $fillable = [
        'name',
        'url',
        'secret',
        'is_active',
        'events',
        'last_fired_at',
    ];

    protected $casts = [
        'is_active' => 'boolean',
        'events' => 'array',
        'last_fired_at' => 'datetime',
    ];

    public function logs(): HasMany
    {
        return $this->hasMany(LeaveWebhookLog::class, 'leave_webhook_endpoint_id');
    }
}
