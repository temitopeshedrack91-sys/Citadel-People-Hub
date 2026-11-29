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

        $hasPerUserReads = Schema::hasTable('notification_reads');
        $readIds = $hasPerUserReads
            ? DB::table('notification_reads')->where('user_id', $user->id)->pluck('notification_id')->map(fn ($id) => (string) $id)->all()
            : [];
        $readIdSet = array_fill_keys($readIds, true);

        return response()->json([
            'data' => $items->map(fn (SystemNotification $item) => $this->present($item, isset($readIdSet[(string) $item->id]), $hasPerUserReads))
                ->values(),
        ]);
    }

    public function markRead(Request $request, SystemNotification $notification): JsonResponse
    {
        DB::transaction(function () use ($request, $notification): void {
            $lockedNotification = SystemNotification::query()->lockForUpdate()->findOrFail($notification->id);
            $this->authorizeNotification($request, $lockedNotification);
            if (Schema::hasTable('notification_reads')) {
                DB::table('notification_reads')->updateOrInsert(
                    ['notification_id' => $lockedNotification->id, 'user_id' => $request->user()->id],
                    ['read_at' => now()]
                );
            } else {
                $lockedNotification->update(['read_at' => now()]);
            }
            AuditLogger::record($request, 'Notifications', 'Marked notification as read', $lockedNotification->id, $lockedNotification->title);
            RealtimeEventService::publish('notifications', 'UPDATE', $lockedNotification->id, [], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Notification marked as read.']);
    }

    public function markAllRead(Request $request): JsonResponse
    {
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

        if ($updated > 0) {
            RealtimeEventService::publish('notifications', 'UPDATE', null, ['markAllRead' => true], (int) $request->user()->id);
        }

        return response()->json(['message' => 'Notifications marked as read.']);
    }

    private function authorizeNotification(Request $request, SystemNotification $notification): void
    {
        abort_unless(
            (! $notification->target_user_id || $notification->target_user_id === $request->user()->id)
            && (! $notification->target_user_role || $notification->target_user_role === $request->user()->role),
            404
        );
    }

    private function present(SystemNotification $item, bool $isRead = false, bool $hasPerUserReads = false): array
    {
        return [
            'id' => $item->id,
            'type' => $item->type,
            'category' => $item->category,
            'title' => $item->title,
            'message' => $item->message,
            'timestamp' => $item->created_at?->toISOString(),
            'isRead' => $isRead || (! $hasPerUserReads && $item->read_at !== null),
            'targetUserRole' => $item->target_user_role,
            'targetUserId' => $item->target_user_id ? (string) $item->target_user_id : null,
            'actionUrl' => $item->action_url,
        ];
    }
}
