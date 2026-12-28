<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\RealtimeEvent;
use App\Models\User;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;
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
        abort_unless($user instanceof User && $user->is_active !== false, 401, 'Unauthenticated.');

        $latestId = (int) (RealtimeEvent::query()->max('id') ?? 0);

        if (! $request->has('since')) {
            return response()->json([
                'data' => [
                    'latestId' => $latestId,
                    'events' => [],
                ],
            ]);
        }

        $since = max(0, (int) $request->input('since', 0));
        $scope = $this->resolveUserScope($user);

        $batch = RealtimeEvent::query()
            ->where('id', '>', $since)
            ->orderBy('id')
            ->get()
            ->filter(fn (RealtimeEvent $ev) => $this->canReceiveEvent($user, $ev, $scope))
            ->values()
            ->take(100);

        $batchMaxId = $batch->isNotEmpty() ? (int) $batch->last()->id : $since;
        $events = $batch
            ->map(fn (RealtimeEvent $ev) => $this->formatEventForUser($ev, $scope['isHr']));

        return response()->json([
            'data' => [
                'latestId' => $batchMaxId,
                'events' => $events,
            ],
        ]);
    }

    /**
     * Issue a short-lived, single-use SSE connection ticket for authenticated users.
     *
     * POST /api/v1/realtime/ticket
     */
    public function issueTicket(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless($user instanceof User && $user->is_active !== false, 401, 'Unauthenticated.');

        $ticket = Str::random(48);
        Cache::put('realtime_ticket:'.hash('sha256', $ticket), (int) $user->id, now()->addSeconds(30));

        return response()->json([
            'data' => [
                'ticket' => $ticket,
                'expiresIn' => 30,
            ],
        ]);
    }

    /**
     * Server-Sent Events stream for real-time updates.
     *
     * GET /api/v1/realtime/stream with X-Realtime-Ticket and Last-Event-ID headers.
     */
    public function stream(Request $request): StreamedResponse
    {
        $user = $request->user() ?? auth()->user() ?? auth('sanctum')->user();
        if (! $user) {
            $ticket = (string) $request->header('X-Realtime-Ticket', '');
            if ($ticket !== '') {
                $userId = Cache::pull('realtime_ticket:'.hash('sha256', $ticket));
                if ($userId !== null) {
                    $user = User::query()->find((int) $userId);
                }
            }
        }
        abort_unless($user instanceof User && $user->is_active !== false, 401, 'Unauthenticated.');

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

        if ($table === 'users') {
            return $ev->record_id !== null && (string) $ev->record_id === (string) $user->id;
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
            'overtimes',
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
            'shifts',
            'holidays',
            'hrm_settings',
            'leave_categories',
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
