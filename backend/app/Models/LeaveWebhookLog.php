<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class LeaveWebhookLog extends Model
{
    protected $fillable = [
        'leave_webhook_endpoint_id',
        'leave_request_id',
        'event',
        'idempotency_key',
        'http_status',
        'response_body',
        'error_message',
        'fired_at',
    ];

    protected $casts = [
        'fired_at' => 'datetime',
    ];

    public function endpoint(): BelongsTo
    {
        return $this->belongsTo(LeaveWebhookEndpoint::class, 'leave_webhook_endpoint_id');
    }
}
