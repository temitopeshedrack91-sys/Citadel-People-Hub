<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\RealtimeEvent;
use App\Models\User;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Exposes incremental domain change events and Server-Sent Events (SSE)
 * for real-time frontend synchronization with strict per-user RBAC filtering.
 */
class RealtimeController extends Controller
{
    /** Tables restricted strictly to global HR / Admin users. */
    private const HR_ONLY_TABLES = [
        'salary_templates',
        'payroll_runs',
        'audit_logs',
        'recruitment_vacancies',
        'recruitment_candidates',
        'job_vacancies',
        'candidates',
    ];

    /**
     * Fetch events recorded after a given sequence ID.
     *
     * GET /api/v1/realtime/events?since={id}
     */
    public function events(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless($user instanceof User, 401, 'Unauthenticated.');
        abort_unless((bool) $user->is_active, 403, 'User account is inactive.');

        $latestId = (int) (RealtimeEvent::query()->max('id') ?? 0);

        if (! $request->has('since')) {
            return response()->json([
                'data' => [
                    'latestId' => $latestId,
                    'cursor' => $latestId,
                    'hasMore' => false,
                    'events' => [],
                ],
            ]);
        }

        $since = max(0, (int) $request->input('since', 0));
        $scope = $this->resolveUserScope($user);

        $limit = 100;
        $batchSize = 200;
        $maxBatches = 10;
        $scanCursor = $since;
        $authorized = [];
        $hasMore = false;

        for ($batch = 0; $batch < $maxBatches; $batch++) {
            $query = RealtimeEvent::query()
                ->where('id', '>', $scanCursor)
                ->orderBy('id')
                ->limit($batchSize);

            if (! $scope['isHr']) {
                $query->whereNotIn('table_name', self::HR_ONLY_TABLES);
                if ($scope['isViewer']) {
                    $query->whereIn('table_name', ['entities', 'departments', 'team_notes']);
                }
            }

            $rows = $query->get();
            if ($rows->isEmpty()) {
                break;
            }

            foreach ($rows as $ev) {
                $evId = (int) $ev->id;
                if ($this->canReceiveEvent($user, $ev, $scope)) {
                    if (count($authorized) >= $limit) {
                        $hasMore = true;
                        break 2;
                    }
                    $authorized[] = $this->formatEventForUser($ev, $scope['isHr']);
                }
                $scanCursor = $evId;
            }

            if ($rows->count() < $batchSize) {
                break;
            }

            if ($batch === $maxBatches - 1) {
                $hasMore = RealtimeEvent::query()->where('id', '>', $scanCursor)->exists();
            }
        }

        $effectiveCursor = $hasMore ? $scanCursor : max($scanCursor, $latestId);

        return response()->json([
            'data' => [
                'latestId' => $effectiveCursor,
                'cursor' => $effectiveCursor,
                'hasMore' => $hasMore,
                'events' => $authorized,
            ],
        ]);
    }

    /**
     * Server-Sent Events stream for real-time updates (Bearer header authentication only).
     *
     * GET /api/v1/realtime/stream?since={id}
     */
    public function stream(Request $request): StreamedResponse
    {
        $user = $request->user();
        abort_unless($user instanceof User, 401, 'Unauthenticated.');
        abort_unless((bool) $user->is_active, 403, 'User account is inactive.');

        $scope = $this->resolveUserScope($user);
        $lastEventHeader = $request->header('Last-Event-ID');
        $defaultLatest = (int) (RealtimeEvent::query()->max('id') ?? 0);
        $since = $lastEventHeader !== null && is_numeric($lastEventHeader)
            ? max(0, (int) $lastEventHeader)
            : max(0, (int) $request->input('since', $defaultLatest));

        // Never block a single-worker PHP built-in server; stream continuously when multi-worker or FPM/Apache.
        $cliWorkers = (int) (getenv('PHP_CLI_SERVER_WORKERS') ?: env('PHP_CLI_SERVER_WORKERS', 1));
        $isSingleWorkerCliServer = PHP_SAPI === 'cli-server' && $cliWorkers < 2;
        $maxSeconds = ($request->boolean('once') || $isSingleWorkerCliServer) ? 0 : 25;

        return response()->stream(function () use ($since, $maxSeconds, $user, $scope) {
            $cursor = $since;
            $started = time();

            echo "retry: 1200\n\n";
            echo "id: {$cursor}\nevent: connected\ndata: {\"latestId\":{$cursor}}\n\n";
            if (ob_get_level() > 0) {
                ob_flush();
            }
            flush();

            while (true) {
                if (connection_aborted()) {
                    break;
                }

                $events = RealtimeEvent::query()
                    ->where('id', '>', $cursor)
                    ->orderBy('id')
                    ->limit(50)
                    ->get();

                foreach ($events as $ev) {
                    $cursor = (int) $ev->id;
                    if (! $this->canReceiveEvent($user, $ev, $scope)) {
                        continue;
                    }
                    $payload = json_encode($this->formatEventForUser($ev, $scope['isHr']));
                    echo "id: {$cursor}\nevent: change\ndata: {$payload}\n\n";
                }

                if (ob_get_level() > 0) {
                    ob_flush();
                }
                flush();

                if ($maxSeconds === 0 || (time() - $started) >= $maxSeconds) {
                    echo "id: {$cursor}\nevent: ping\ndata: {\"latestId\":{$cursor}}\n\n";
                    if (ob_get_level() > 0) {
                        ob_flush();
                    }
                    flush();
                    break;
                }

                usleep(350000);
            }
        }, 200, [
            'Content-Type' => 'text/event-stream',
            'Cache-Control' => 'no-cache, no-store, must-revalidate',
            'X-Accel-Buffering' => 'no',
        ]);
    }

    /**
     * @return array{isHr: bool, isViewer: bool, canManageTalent: bool, selfEmployeeId: int|null, allowedEmployeeIds: array<int, int>|null}
     */
    private function resolveUserScope(User $user): array
    {
        $isHr = RoleAuthorization::isGlobalHrOrAdmin($user);
        $isViewer = RoleAuthorization::canonical($user->role) === 'VIEWER';
        $selfEmployee = RoleAuthorization::resolveEmployee($user);
        $allowedEmployeeIds = $isHr ? null : RoleAuthorization::visibleLeaveEmployeeIds($user);

        return [
            'isHr' => $isHr,
            'isViewer' => $isViewer,
            'canManageTalent' => $isHr || RoleAuthorization::isSupervisor($user),
            'selfEmployeeId' => $selfEmployee ? (int) $selfEmployee->id : null,
            'allowedEmployeeIds' => $allowedEmployeeIds,
        ];
    }

    /**
     * @param  array{isHr: bool, isViewer: bool, canManageTalent: bool, selfEmployeeId: int|null, allowedEmployeeIds: array<int, int>|null}  $scope
     */
    private function canReceiveEvent(User $user, RealtimeEvent $ev, array $scope): bool
    {
        if ($scope['isHr']) {
            return true;
        }

        $table = (string) $ev->table_name;
        if (in_array($table, self::HR_ONLY_TABLES, true)) {
            return false;
        }

        $payload = is_array($ev->payload) ? $ev->payload : [];

        if ($table === 'notifications') {
            if ($ev->record_id === null || $ev->record_id === '') {
                return true;
            }

            return (string) $ev->record_id === (string) $user->id;
        }

        if ($table === 'recruitment_requisitions') {
            return $scope['canManageTalent'];
        }

        $employeeScopedTables = [
            'leave_requests',
            'leave_balances',
            'claim_requests',
            'offboarding_requests',
            'payroll_items',
            'employee_loans',
            'timesheets',
            'performance_reviews',
            'profile_change_requests',
            'employee_lifecycle_events',
            'attendance_records',
            'onboarding_journeys',
        ];

        if ($scope['isViewer'] && in_array($table, [...$employeeScopedTables, 'documents'], true)) {
            return false;
        }

        $targetEmployeeId = $payload['employeeId'] ?? $payload['employee_id'] ?? null;
        if ($targetEmployeeId === null && $table === 'leave_balances' && $ev->record_id !== null && is_numeric($ev->record_id)) {
            $targetEmployeeId = $ev->record_id;
        }

        if ($table === 'documents') {
            if ($targetEmployeeId !== null && $targetEmployeeId !== '') {
                return $scope['allowedEmployeeIds'] !== null
                    && in_array((int) $targetEmployeeId, $scope['allowedEmployeeIds'], true);
            }

            return true;
        }

        if (in_array($table, $employeeScopedTables, true)) {
            // Fail closed whenever an employee-scoped table event omits target employee identity
            if ($targetEmployeeId === null || $targetEmployeeId === '') {
                return false;
            }

            if ($table === 'payroll_items' || $table === 'employee_loans') {
                return $scope['selfEmployeeId'] !== null && (int) $targetEmployeeId === $scope['selfEmployeeId'];
            }

            return $scope['allowedEmployeeIds'] !== null
                && in_array((int) $targetEmployeeId, $scope['allowedEmployeeIds'], true);
        }

        $sharedOrgTables = [
            'employees',
            'entities',
            'departments',
            'tasks',
            'kpis',
            'onboarding_checklist_templates',
            'team_notes',
        ];

        return in_array($table, $sharedOrgTables, true);
    }

    /**
     * @return array<string, mixed>
     */
    private function formatEventForUser(RealtimeEvent $ev, bool $isHr): array
    {
        return [
            'id' => (int) $ev->id,
            'table' => $ev->table_name,
            'eventType' => $ev->event_type,
            'recordId' => $isHr ? $ev->record_id : null,
            // Non-HR clients only receive a minimal change signal so private HR/payroll metadata is never broadcast.
            'payload' => $isHr ? ($ev->payload ?? []) : ['updated' => true],
            'createdAt' => $ev->created_at?->toISOString(),
        ];
    }
}
