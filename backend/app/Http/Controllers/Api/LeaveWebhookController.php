<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\LeaveWebhookEndpoint;
use App\Models\LeaveWebhookLog;
use App\Services\LeaveWebhookDispatcher;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Rule;
use Illuminate\Validation\ValidationException;

class LeaveWebhookController extends Controller
{
    public function __construct(
        private readonly LeaveWebhookDispatcher $dispatcher,
    ) {}

    public function index(): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin(request()->user()), 403, 'Only HR or Admin can manage webhooks.');

        return response()->json([
            'data' => LeaveWebhookEndpoint::query()->orderByDesc('created_at')->get(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can manage webhooks.');

        $data = $request->validate([
            'name' => ['required', 'string', 'max:120'],
            'url' => ['required', 'url', 'max:500', 'unique:leave_webhook_endpoints,url'],
            'secret' => ['nullable', 'string', 'max:200'],
            'is_active' => ['sometimes', 'boolean'],
            'events' => ['sometimes', 'array'],
            'events.*' => ['sometimes', 'string', Rule::in(['approved', 'cancelled'])],
        ]);

        $endpoint = LeaveWebhookEndpoint::create([
            'name' => $data['name'],
            'url' => $data['url'],
            'secret' => $data['secret'] ?? null,
            'is_active' => $data['is_active'] ?? true,
            'events' => $data['events'] ?? ['approved', 'cancelled'],
        ]);

        return response()->json(['data' => $endpoint], 201);
    }

    public function destroy(LeaveWebhookEndpoint $webhookEndpoint): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin(request()->user()), 403, 'Only HR or Admin can manage webhooks.');

        $webhookEndpoint->delete();

        return response()->json(['message' => 'Webhook endpoint deleted.']);
    }

    public function logs(): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin(request()->user()), 403, 'Only HR or Admin can view webhook logs.');

        $logs = LeaveWebhookLog::query()
            ->with('endpoint')
            ->orderByDesc('fired_at')
            ->limit(200)
            ->get();

        return response()->json(['data' => $logs]);
    }
}
