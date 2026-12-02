<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\HrmSetting;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class HrmSettingController extends Controller
{
    public function show(Request $request): JsonResponse
    {
        $role = RoleAuthorization::canonical($request->user()->role);
        abort_if($role === null, 403, 'Unauthorized.');

        $setting = HrmSetting::query()->latest('id')->first();

        return response()->json([
            'data' => [
                'checkin' => $setting?->checkin ?? '09:00',
                'checkout' => $setting?->checkout ?? '17:00',
            ],
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can update HRM attendance settings.');

        $data = $request->validate([
            'checkin' => ['required', 'date_format:H:i'],
            'checkout' => ['required', 'date_format:H:i'],
        ]);

        $setting = HrmSetting::query()->firstOrNew(['id' => 1]);
        $setting->checkin = $data['checkin'];
        $setting->checkout = $data['checkout'];
        $setting->save();

        AuditLogger::record($request, 'Settings', 'Updated HRM shift defaults', (string) $setting->id, 'Default Check-in/Check-out', null, "{$data['checkin']}-{$data['checkout']}");
        RealtimeEventService::publish('hrm_settings', 'UPDATE', $setting->id, [], (int) $request->user()->id);

        return response()->json([
            'data' => [
                'checkin' => $setting->checkin,
                'checkout' => $setting->checkout,
            ],
        ]);
    }
}
