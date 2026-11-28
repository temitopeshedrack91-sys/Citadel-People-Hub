<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\SystemNotification;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class NotificationController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $items = SystemNotification::query()
            ->where(fn ($query) => $query->whereNull('target_user_id')->orWhere('target_user_id', $user->id))
            ->where(fn ($query) => $query->whereNull('target_user_role')->orWhere('target_user_role', $user->role))
            ->latest()->limit(200)->get();

        $broadcastIds = $items
            ->filter(fn (SystemNotification $item): bool => $item->target_user_id === null)
            ->pluck('id')
            ->all();

        $readBroadcastLookup = [];
        if ($broadcastIds !== []) {
            $readBroadcastIds = DB::table('notification_reads')
                ->where('user_id', $user->id)
                ->whereIn('notification_id', $broadcastIds)
                ->pluck('notification_id')
                ->all();
            foreach ($readBroadcastIds as $readId) {
                $readBroadcastLookup[(string) $readId] = true;
            }
        }

        return response()->json([
            'data' => $items->map(function (SystemNotification $item) use ($readBroadcastLookup): array {
                $isRead = $item->target_user_id !== null
                    ? $item->read_at !== null
                    : isset($readBroadcastLookup[(string) $item->id]);

                return $this->present($item, $isRead);
            }),
        ]);
    }

    public function markRead(Request $request, SystemNotification $notification): JsonResponse
    {
        DB::transaction(function () use ($request, $notification): void {
            $lockedNotification = SystemNotification::query()->lockForUpdate()->findOrFail($notification->id);
            $this->authorizeNotification($request, $lockedNotification);

            if ($lockedNotification->target_user_id !== null) {
                $lockedNotification->update(['read_at' => now()]);
            } else {
                DB::table('notification_reads')->updateOrInsert(
                    [
                        'notification_id' => $lockedNotification->id,
                        'user_id' => $request->user()->id,
                    ],
                    [
                        'read_at' => now(),
                    ]
                );
            }

            AuditLogger::record($request, 'Notifications', 'Marked notification as read', $lockedNotification->id, $lockedNotification->title);
            RealtimeEventService::publish('notifications', 'UPDATE', $lockedNotification->id, [], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Notification marked as read.']);
    }

    public function markAllRead(Request $request): JsonResponse
    {
        $user = $request->user();
        $now = now();

        $changed = DB::transaction(function () use ($user, $now): int {
            $directUpdated = SystemNotification::query()
                ->where('target_user_id', $user->id)
                ->where(fn ($query) => $query->whereNull('target_user_role')->orWhere('target_user_role', $user->role))
                ->whereNull('read_at')
                ->update(['read_at' => $now]);

            $broadcastIds = SystemNotification::query()
                ->whereNull('target_user_id')
                ->where(fn ($query) => $query->whereNull('target_user_role')->orWhere('target_user_role', $user->role))
                ->whereNotExists(function ($sub) use ($user) {
                    $sub->selectRaw('1')
                        ->from('notification_reads')
                        ->whereColumn('notification_reads.notification_id', 'notifications.id')
                        ->where('notification_reads.user_id', $user->id);
                })
                ->pluck('id')
                ->all();

            $broadcastInserted = 0;
            if ($broadcastIds !== []) {
                $rows = array_map(fn (string $id): array => [
                    'notification_id' => $id,
                    'user_id' => $user->id,
                    'read_at' => $now,
                ], $broadcastIds);
                $broadcastInserted = DB::table('notification_reads')->insertOrIgnore($rows);
            }

            return $directUpdated + $broadcastInserted;
        });

        if ($changed > 0) {
            RealtimeEventService::publish('notifications', 'UPDATE', null, ['markAllRead' => true], (int) $user->id);
        }

        return response()->json(['message' => 'Notifications marked as read.']);
    }

    private function authorizeNotification(Request $request, SystemNotification $notification): void
    {
        abort_unless(
            (! $notification->target_user_id || (int) $notification->target_user_id === (int) $request->user()->id)
            && (! $notification->target_user_role || $notification->target_user_role === $request->user()->role),
            404
        );
    }

    private function present(SystemNotification $item, ?bool $isReadOverride = null): array
    {
        return [
            'id' => $item->id,
            'type' => $item->type,
            'category' => $item->category,
            'title' => $item->title,
            'message' => $item->message,
            'timestamp' => $item->created_at?->toISOString(),
            'isRead' => $isReadOverride ?? ($item->read_at !== null),
            'targetUserRole' => $item->target_user_role,
            'targetUserId' => $item->target_user_id ? (string) $item->target_user_id : null,
            'actionUrl' => $item->action_url,
        ];
    }
}
