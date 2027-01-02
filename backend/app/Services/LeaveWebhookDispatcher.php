<?php

namespace App\Services;

use App\Models\LeaveWebhookEndpoint;
use App\Models\LeaveWebhookLog;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

class LeaveWebhookDispatcher
{
    public function dispatch(string $leaveRequestId, string $event, array $payload): void
    {
        $endpoints = LeaveWebhookEndpoint::query()->where('is_active', true)->get();

        if ($endpoints->isEmpty()) {
            return;
        }

        foreach ($endpoints as $endpoint) {
            $events = (array) $endpoint->events;
            if ($events !== [] && ! in_array($event, $events, true)) {
                continue;
            }

            $idempotencyKey = "{$leaveRequestId}:{$event}:{$endpoint->id}";

            $alreadyFired = LeaveWebhookLog::query()
                ->where('idempotency_key', $idempotencyKey)
                ->exists();

            if ($alreadyFired) {
                continue;
            }

            $this->fire($endpoint, $leaveRequestId, $event, $payload, $idempotencyKey);
        }
    }

    private function fire(LeaveWebhookEndpoint $endpoint, string $leaveRequestId, string $event, array $payload, string $idempotencyKey): void
    {
        $headers = [
            'Content-Type' => 'application/json',
            'X-Idempotency-Key' => $idempotencyKey,
            'X-Leave-Event' => $event,
            'X-Leave-Request-Id' => $leaveRequestId,
        ];

        $body = array_merge($payload, [
            'event' => $event,
            'leave_request_id' => $leaveRequestId,
            'idempotency_key' => $idempotencyKey,
            'timestamp' => now()->toISOString(),
        ]);

        if ($endpoint->secret !== null && $endpoint->secret !== '') {
            $headers['X-Webhook-Secret'] = $endpoint->secret;
            $headers['X-Hub-Signature-256'] = 'sha256=' . hash_hmac('sha256', (string) json_encode($body), $endpoint->secret);
        }

        $response = null;
        $errorMessage = null;

        try {
            $response = Http::timeout(10)->withHeaders($headers)->post($endpoint->url, $body);
        } catch (\Throwable $e) {
            $errorMessage = $e->getMessage();
        }

        LeaveWebhookLog::create([
            'leave_webhook_endpoint_id' => $endpoint->id,
            'leave_request_id' => $leaveRequestId,
            'event' => $event,
            'idempotency_key' => $idempotencyKey,
            'http_status' => $response?->status(),
            'response_body' => $response?->body(),
            'error_message' => $errorMessage,
        ]);

        $endpoint->update(['last_fired_at' => now()]);
    }
}
