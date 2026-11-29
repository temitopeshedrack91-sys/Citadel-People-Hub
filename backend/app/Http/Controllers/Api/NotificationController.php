<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\SystemNotification;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class NotificationController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $items = SystemNotification::query()
            ->where(fn ($query) => $query->whereNull('target_user_id')->orWhere('target_user_id', $user->id))
            ->where(fn ($query) => $query->whereNull('target_user_role')->orWhere('target_user_role', $user->role))
            ->latest()->limit(200)->get();

<<<<<<< HEAD
        $hasPerUserReads = Schema::hasTable('notification_reads');
        $readIds = $hasPerUserReads
            ? DB::table('notification_reads')->where('user_id', $user->id)->pluck('notification_id')->map(fn ($id) => (string) $id)->all()
            : [];
        $readIdSet = array_fill_keys($readIds, true);

        return response()->json([
            'data' => $items->map(fn (SystemNotification $item) => $this->present($item, isset($readIdSet[(string) $item->id]), $hasPerUserReads))
                ->values(),
=======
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
>>>>>>> origin/main
        ]);
    }

    public function markRead(Request $request, SystemNotification $notification): JsonResponse
    {
        DB::transaction(function () use ($request, $notification): void {
            $lockedNotification = SystemNotification::query()->lockForUpdate()->findOrFail($notification->id);
            $this->authorizeNotification($request, $lockedNotification);
<<<<<<< HEAD
            if (Schema::hasTable('notification_reads')) {
                DB::table('notification_reads')->updateOrInsert(
                    ['notification_id' => $lockedNotification->id, 'user_id' => $request->user()->id],
                    ['read_at' => now()]
                );
            } else {
                $lockedNotification->update(['read_at' => now()]);
            }
=======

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

>>>>>>> origin/main
            AuditLogger::record($request, 'Notifications', 'Marked notification as read', $lockedNotification->id, $lockedNotification->title);
            RealtimeEventService::publish('notifications', 'UPDATE', $lockedNotification->id, [], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Notification marked as read.']);
    }

    public function markAllRead(Request $request): JsonResponse
    {
<<<<<<< HEAD
        $notifications = SystemNotification::query()
            ->where(fn ($query) => $query->whereNull('target_user_id')->orWhere('target_user_id', $request->user()->id))
            ->where(fn ($query) => $query->whereNull('target_user_role')->orWhere('target_user_role', $request->user()->role))
            ->get();

        $updated = 0;
        foreach ($notifications as $notification) {
            if (Schema::hasTable('notification_reads')) {
                $inserted = DB::table('notification_reads')->updateOrInsert(
                    ['notification_id' => $notification->id, 'user_id' => $request->user()->id],
                    ['read_at' => now()]
                );
                $updated += $inserted ? 1 : 0;
            } elseif ($notification->read_at === null) {
                $notification->update(['read_at' => now()]);
                $updated++;
            }
        }
=======
        $user = $request->user();
        $now = now();
>>>>>>> origin/main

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

<<<<<<< HEAD
    private function present(SystemNotification $item, bool $isRead = false, bool $hasPerUserReads = false): array
=======
    private function present(SystemNotification $item, ?bool $isReadOverride = null): array
>>>>>>> origin/main
    {
        return [
            'id' => $item->id,
            'type' => $item->type,
            'category' => $item->category,
            'title' => $item->title,
            'message' => $item->message,
            'timestamp' => $item->created_at?->toISOString(),
<<<<<<< HEAD
            'isRead' => $isRead || (! $hasPerUserReads && $item->read_at !== null),
=======
            'isRead' => $isReadOverride ?? ($item->read_at !== null),
>>>>>>> origin/main
            'targetUserRole' => $item->target_user_role,
            'targetUserId' => $item->target_user_id ? (string) $item->target_user_id : null,
            'actionUrl' => $item->action_url,
        ];
    }
}
