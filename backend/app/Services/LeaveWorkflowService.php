<?php

namespace App\Services;

use App\Models\AttendanceRecord;
use App\Models\Employee;
use App\Models\Holiday;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\LeaveRequest;
use App\Models\PayrollItem;
use App\Models\SystemNotification;
use App\Models\User;
use App\Repositories\EmployeeRepository;
use App\Repositories\LeaveRepository;
use App\Services\LeaveWebhookDispatcher;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Business logic for Phase 2 two-stage leave approval workflow.
 *
 * Depends directly on Phase 1 employee reporting hierarchy (`employees.manager_id`):
 * - Stage 1 (MANAGER): Direct supervisor approves or rejects.
 * - Stage 2 (HR): Only after manager approval, HR performs final approval or rejection.
 * - Rejection at either stage terminates the workflow and preserves the stage where it stopped.
 */
class LeaveWorkflowService
{
    public function __construct(
        private readonly LeaveRepository $leaves,
        private readonly EmployeeRepository $employees,
        private readonly LeaveWebhookDispatcher $webhooks,
        private readonly WorkingDayCalculator $workingDays = new WorkingDayCalculator(),
    ) {}

    /**
     * Submit a new leave request with server-side date, overlap, and balance checks.
     *
     * @throws ValidationException
     */
    public function submit(Request $request, array $data): LeaveRequest
    {
        $user = $request->user();
        abort_if(
            RoleAuthorization::canonical($user->role) === 'VIEWER',
            403,
            'View-only accounts cannot submit leave requests.'
        );

        $employee = $this->employees->findById($data['employeeId'], ['entity', 'department', 'supervisor']);
        if ($employee === null) {
            throw ValidationException::withMessages([
                'employeeId' => ['The selected employee record could not be found.'],
            ]);
        }

        $actorEmployee = RoleAuthorization::resolveEmployee($user);
        $isSelf = $actorEmployee !== null && (int) $actorEmployee->id === (int) $employee->id;
        abort_unless(
            $isSelf || RoleAuthorization::isGlobalHrOrAdmin($user),
            403,
            'Leave requests must be submitted by the employee or an authorized HR administrator.'
        );

        if ($employee->staff_id !== $data['employeeStaffId']) {
            throw ValidationException::withMessages([
                'employeeStaffId' => ['Employee identity does not match the selected employee.'],
            ]);
        }

        $start = Carbon::createFromFormat('Y-m-d', $data['startDate'])->startOfDay();
        $end = Carbon::createFromFormat('Y-m-d', $data['endDate'])->startOfDay();
        if ($end->lt($start)) {
            throw ValidationException::withMessages([
                'endDate' => ['End date must be on or after the start date.'],
            ]);
        }

        if ($this->leaves->hasOverlappingActiveLeave((int) $employee->id, $data['startDate'], $data['endDate'])) {
            throw ValidationException::withMessages([
                'startDate' => ['The requested leave period overlaps with an existing leave request.'],
            ]);
        }

        $category = $this->leaves->findCategoryByName($data['leaveType'], true);
        if ($category === null) {
            throw ValidationException::withMessages([
                'leaveType' => ["Leave category '{$data['leaveType']}' is not configured or is currently inactive."],
            ]);
        }

        $countryCode = $this->workingDays->resolveCountryCode($employee, $employee->entity);
        $effectivePolicy = $this->leaves->resolveEffectivePolicy(
            (int) $category->id,
            $employee->entity_id,
            $countryCode,
            $data['startDate']
        );

        $this->assertEmployeeEligibleForLeave($employee, $data['leaveType'], $effectivePolicy, $data['attachment'] ?? null);

        // LVE-01: Authoritative WorkingDayCalculator computes exact chargeable days (excluding entity weekends & holidays unless calendar-day statutory leave)
        $countCalendarDays = (bool) ($effectivePolicy?->count_calendar_days ?? false);
        $computedDays = $this->workingDays->countChargeableDays(
            $data['startDate'],
            $data['endDate'],
            $employee->entity,
            $countCalendarDays,
            $countryCode
        );
        if ($computedDays < 1) {
            throw ValidationException::withMessages([
                'startDate' => ['The selected leave date range contains zero chargeable working days (weekends or public holidays only).'],
            ]);
        }

        $inclusiveDays = (int) $start->diffInDays($end) + 1;
        if (isset($data['totalDays']) && ((int) $data['totalDays'] < 1 || (int) $data['totalDays'] > $inclusiveDays)) {
            throw ValidationException::withMessages([
                'totalDays' => ["Total leave days ({$data['totalDays']}) must be between 1 and {$inclusiveDays} for the selected date range."],
            ]);
        }
        $requestedDays = $computedDays;

        // Store multipart attachment in private storage if uploaded (LVE-03)
        $attachmentMeta = $this->storeAttachmentFile($data['attachment'] ?? null, (int) $employee->id);

        return DB::transaction(function () use ($request, $user, $employee, $data, $requestedDays, $category, $effectivePolicy, $countCalendarDays, $countryCode, $attachmentMeta) {
            // Serialize concurrent leave submissions for the same employee to prevent double-booking and balance race conditions
            Employee::query()->lockForUpdate()->findOrFail($employee->id);

            if ($this->leaves->hasOverlappingActiveLeave((int) $employee->id, $data['startDate'], $data['endDate'])) {
                throw ValidationException::withMessages([
                    'startDate' => ['The requested leave period overlaps with an existing leave request.'],
                ]);
            }

            $yearBuckets = $this->workingDays->yearDayBuckets(
                $data['startDate'],
                $data['endDate'],
                $employee->entity,
                $countCalendarDays,
                $countryCode
            );
            $lockedBalances = [];
            foreach ($yearBuckets as $bucketYear => $bucketDays) {
                $balance = $this->leaves->findOrProvisionBalance((int) $employee->id, (int) $category->id, (int) $bucketYear, $employee);
                if ($balance === null) {
                    throw ValidationException::withMessages([
                        'leaveType' => ["No active leave policy or balance is configured for {$data['leaveType']} in {$bucketYear}."],
                    ]);
                }
                if ((float) $balance->remaining_days < (float) $bucketDays) {
                    throw ValidationException::withMessages([
                        'totalDays' => ["Insufficient leave balance for {$data['leaveType']} in {$bucketYear}. Remaining: {$balance->remaining_days} day(s), requested: {$bucketDays} day(s)."],
                    ]);
                }
                $lockedBalances[$bucketYear] = ['balance' => $balance, 'days' => $bucketDays];
            }

            foreach ($lockedBalances as $entry) {
                $balance = $entry['balance'];
                $balance->pending_days = (float) $balance->pending_days + (float) $entry['days'];
                $balance->remaining_days = max(0, (float) $balance->total_days - (float) $balance->used_days - (float) $balance->pending_days);
                $balance->save();
            }

            $directHrLeaveTypes = ['Exam Leave', 'Compassionate Leave'];
            $requiresDirectHrApproval = ($effectivePolicy?->approval_route === 'DIRECT_HR')
                || in_array($data['leaveType'], $directHrLeaveTypes, true);

            $supervisor = $this->resolveEligibleStageOneSupervisor($employee, $data['managerId'] ?? null);

            $routeToManagerFirst = ! $requiresDirectHrApproval && $supervisor !== null;
            $initialStage = $routeToManagerFirst ? 'MANAGER' : 'HR';
            $initialStatus = $routeToManagerFirst ? 'Submitted' : 'Pending Review';
            $submissionComment = $requiresDirectHrApproval
                ? "{$data['leaveType']} routes directly to HR for approval per configured entity leave policy."
                : ($supervisor !== null
                    ? "Routed to direct supervisor {$supervisor->full_name} (Stage 1: Manager)."
                    : 'No direct supervisor assigned; routed directly to HR (Stage 2: HR).');

            $payload = [
                'employee_id' => $employee->id,
                'employee_staff_id' => $employee->staff_id,
                'employee_name' => $employee->full_name,
                'entity_name' => $employee->entity?->name ?? '',
                'department_name' => $employee->department?->name ?? '',
                'leave_type' => $data['leaveType'],
                'start_date' => $data['startDate'],
                'end_date' => $data['endDate'],
                'total_days' => $requestedDays,
                'reason' => $data['reason'],
                'attachment_path' => $attachmentMeta['path'] ?? null,
                'attachment_name' => $attachmentMeta['name'] ?? null,
                'attachment_mime' => $attachmentMeta['mime'] ?? null,
                'attachment_size' => $attachmentMeta['size'] ?? null,
                'relieving_staff_id' => $data['relievingStaffId'] ?? null,
                'relieving_staff_name' => $data['relievingStaffName'] ?? null,
                'handover_colleague' => $data['handoverColleague'] ?? null,
                'status' => $initialStatus,
                'approval_stage' => $initialStage,
                'stopped_at_stage' => null,
                'applied_date' => now(),
                'approval_history' => [
                    [
                        'actor' => $employee->full_name,
                        'actorId' => $user->id,
                        'role' => $user->role,
                        'stage' => 'SUBMITTED',
                        'decision' => 'Submitted',
                        'status' => $initialStatus,
                        'comments' => $submissionComment,
                        'timestamp' => now()->toISOString(),
                    ],
                ],
            ];

            if (Schema::hasColumn('leave_requests', 'manager_id')) {
                $payload['manager_id'] = $supervisor ? (string) $supervisor->id : null;
            }
            if (Schema::hasColumn('leave_requests', 'manager_name')) {
                $payload['manager_name'] = $supervisor?->full_name;
            }

            $record = LeaveRequest::create($payload);
            AuditLogger::record($request, 'Leave Management', 'Submitted leave request', $record->id, "{$record->leave_type} for {$record->employee_name}", null, $initialStatus);

            $this->notifySubmission($record, $routeToManagerFirst ? $supervisor : null);
            RealtimeEventService::publish('leave_requests', 'INSERT', $record->id, [
                'employeeId' => $record->employee_id,
                'status' => $record->status,
                'approvalStage' => $record->approval_stage,
            ], (int) $user->id);
            RealtimeEventService::publish('leave_balances', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $user->id);

            return $record->fresh(['employee.supervisor']);
        });
    }

    /**
     * Advance two-stage leave approval (Manager -> HR -> Complete) or reject/cancel.
     */
    public function transition(
        Request $request,
        LeaveRequest $leaveRequest,
        string $decision,
        ?string $comments = null,
        bool $overridePayrollLock = false
    ): LeaveRequest {
        $user = $request->user();

        return DB::transaction(function () use ($request, $user, $leaveRequest, $decision, $comments, $overridePayrollLock) {
            $record = LeaveRequest::query()->lockForUpdate()->findOrFail($leaveRequest->id);
            $employee = Employee::query()->with('supervisor')->findOrFail($record->employee_id);

            // LVE-02: Prevent duplicate refunds/re-cancellations and permit controlled cancellation of Approved leaves
            abort_if($record->status === 'Cancelled', 409, 'This leave request has already been cancelled.');

            if ($decision === 'Cancelled') {
                abort_if(
                    ! in_array($record->status, ['Pending', 'Submitted', 'Pending Review', 'Approved'], true),
                    409,
                    'Only pending or approved leave requests can be cancelled.'
                );
            } else {
                abort_if(
                    ! in_array($record->status, ['Pending', 'Submitted', 'Pending Review'], true),
                    409,
                    'Only open leave requests can be updated.'
                );
            }

            $actorEmployee = RoleAuthorization::resolveEmployee($user);
            $isRequester = $actorEmployee !== null && (int) $actorEmployee->id === (int) $employee->id;
            $isHrOrAdmin = RoleAuthorization::isGlobalHrOrAdmin($user);
            $effectiveManagerId = $record->manager_id !== null && $record->manager_id !== ''
                ? (string) $record->manager_id
                : ($employee->manager_id !== null ? (string) $employee->manager_id : null);
            $isDirectSupervisor = $actorEmployee !== null
                && $effectiveManagerId !== null
                && $effectiveManagerId === (string) $actorEmployee->id;

            // Support legacy requests created explicitly with DEPARTMENT_HEAD / LINE_MANAGER
            $currentStage = match ($record->approval_stage) {
                'DEPARTMENT_HEAD', 'LINE_MANAGER' => 'MANAGER',
                default => $record->approval_stage ?: 'MANAGER',
            };

            if ($decision === 'Cancelled') {
                abort_unless(
                    $isRequester || $isHrOrAdmin,
                    403,
                    'Only the requester or an HR administrator can cancel this leave request.'
                );

                if ($record->status === 'Approved') {
                    // Self-service cancellation is restricted to future approved leaves before start_date
                    if (! $isHrOrAdmin && $record->start_date->copy()->startOfDay()->lte(now()->startOfDay())) {
                        abort(422, 'Employees can only cancel approved leave before its start date. Contact HR for retroactive leave adjustments.');
                    }

                    // Check finalized payroll period overlap
                    $overlapsLockedPayroll = PayrollItem::query()
                        ->where('employee_id', $record->employee_id)
                        ->whereHas('payrollRun', function ($q) use ($record): void {
                            $q->whereIn('status', ['processed', 'paid'])
                                ->whereDate('period_start', '<=', $record->end_date->toDateString())
                                ->whereDate('period_end', '>=', $record->start_date->toDateString());
                        })
                        ->exists();

                    if ($overlapsLockedPayroll) {
                        if (! $isHrOrAdmin) {
                            abort(409, 'This approved leave overlaps a finalized payroll period and cannot be cancelled via self-service. Contact HR for an auditable payroll adjustment.');
                        }
                        if (! $overridePayrollLock || mb_strlen(trim((string) $comments)) < 5) {
                            abort(409, 'This approved leave overlaps a finalized payroll period. Supply overridePayrollLock=true with an audit justification comment (min 5 characters) to record an authorized adjustment.');
                        }
                    }

                    return $this->applyCancellation($request, $record, $employee, $user, $comments, $overlapsLockedPayroll);
                }

                return $this->applyCancellation($request, $record, $employee, $user, $comments, false);
            }

            abort_if($isRequester, 403, 'You cannot approve, reject, or request corrections on your own leave request.');

            if ($currentStage === 'MANAGER') {
                if (! $isDirectSupervisor) {
                    if ($isHrOrAdmin) {
                        abort(403, 'This request is awaiting direct supervisor (manager) approval before HR can act.');
                    }
                    abort(403, 'Only the employee\'s direct supervisor can approve or reject at Stage 1 (Manager).');
                }
            } elseif ($currentStage === 'HR') {
                abort_unless(
                    $isHrOrAdmin,
                    403,
                    'Only HR can approve or reject at Stage 2 (HR final approval).'
                );
            } else {
                abort(409, 'This leave request has already completed its approval workflow.');
            }

            $history = $record->approval_history ?? [];
            $previousStatus = $record->status;

            if ($decision === 'Approved') {
                if ($currentStage === 'MANAGER') {
                    $nextStage = 'HR';
                    $newStatus = 'Pending Review';
                    $stoppedAtStage = null;
                } else {
                    $nextStage = 'COMPLETE';
                    $newStatus = 'Approved';
                    $stoppedAtStage = null;
                }
            } else {
                // Rejected or Requires Correction terminates the request and preserves the stage where it stopped
                $nextStage = $currentStage;
                $newStatus = $decision;
                $stoppedAtStage = $currentStage;
            }

            $now = now();
            $history[] = [
                'actor' => $user->name,
                'actorId' => $user->id,
                'role' => $user->role,
                'stage' => $currentStage,
                'decision' => $decision,
                'status' => $newStatus,
                'comments' => $comments,
                'timestamp' => $now->toISOString(),
            ];

            $updates = [
                'status' => $newStatus,
                'approval_stage' => $nextStage,
                'stopped_at_stage' => $stoppedAtStage,
                'approver_comments' => $comments,
                'approval_history' => $history,
            ];

            if ($currentStage === 'MANAGER') {
                $updates['manager_actor_id'] = $user->id;
                $updates['manager_actor_name'] = $user->name;
                $updates['manager_acted_at'] = $now;
            } elseif ($currentStage === 'HR') {
                $updates['hr_actor_id'] = $user->id;
                $updates['hr_actor_name'] = $user->name;
                $updates['hr_acted_at'] = $now;
            }

            $record->update($updates);
            $this->reconcileLeaveBalance($record, $previousStatus, $newStatus, $nextStage);

            if ($newStatus === 'Approved' && $nextStage === 'COMPLETE') {
                $this->syncApprovedLeaveAttendance($record, $employee);
                $this->webhooks->dispatch((string) $record->id, 'approved', $this->webhookPayload($record));
            }

            if ($newStatus === 'Cancelled') {
                $this->webhooks->dispatch((string) $record->id, 'cancelled', $this->webhookPayload($record));
            }

            AuditLogger::record(
                $request,
                'Leave Management',
                "Leave request {$newStatus} at {$currentStage} stage",
                $record->id,
                "{$record->leave_type} for {$record->employee_name}",
                $previousStatus,
                $newStatus,
                $decision === 'Rejected' ? 'Warning' : 'Info'
            );

            $this->notifyTransition($record, $employee, $currentStage, $decision);
            RealtimeEventService::publish('leave_requests', 'UPDATE', $record->id, [
                'employeeId' => $record->employee_id,
                'status' => $record->status,
                'approvalStage' => $record->approval_stage,
                'stoppedAtStage' => $record->stopped_at_stage,
            ], (int) $user->id);
            RealtimeEventService::publish('leave_balances', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $user->id);

            return $record->fresh(['employee.supervisor']);
        });
    }

    private function applyCancellation(
        Request $request,
        LeaveRequest $record,
        Employee $employee,
        User $user,
        ?string $comments,
        bool $overlapsLockedPayroll = false
    ): LeaveRequest {
        $previousStatus = $record->status;
        $history = $record->approval_history ?? [];
        $history[] = [
            'actor' => $user->name,
            'actorId' => $user->id,
            'role' => $user->role,
            'stage' => $record->approval_stage,
            'decision' => 'Cancelled',
            'status' => 'Cancelled',
            'comments' => $overlapsLockedPayroll
                ? trim('[Payroll Lock Override] '.($comments ?? ''))
                : $comments,
            'timestamp' => now()->toISOString(),
        ];

        $record->update([
            'status' => 'Cancelled',
            'stopped_at_stage' => $record->approval_stage,
            'approver_comments' => $comments,
            'approval_history' => $history,
        ]);

        $this->reconcileLeaveBalance($record, $previousStatus, 'Cancelled', $record->approval_stage);
        $this->webhooks->dispatch((string) $record->id, 'cancelled', $this->webhookPayload($record));
        if ($previousStatus === 'Approved') {
            $this->clearLeaveAttendance($record);
        }
        AuditLogger::record(
            $request,
            'Leave Management',
            $overlapsLockedPayroll
                ? 'Cancelled approved leave overlapping finalized payroll (authorized override)'
                : ($previousStatus === 'Approved' ? 'Cancelled approved leave request' : 'Leave request Cancelled'),
            $record->id,
            "{$record->leave_type} for {$record->employee_name}",
            $previousStatus,
            'Cancelled',
            $overlapsLockedPayroll ? 'Warning' : 'Info'
        );
        RealtimeEventService::publish('leave_requests', 'UPDATE', $record->id, [
            'employeeId' => $record->employee_id,
            'status' => 'Cancelled',
        ], (int) $user->id);
        RealtimeEventService::publish('leave_balances', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $user->id);

        return $record->fresh(['employee.supervisor']);
    }

    /**
     * Allow requester or HR to amend and resubmit a 'Requires Correction' leave request.
     *
     * @throws ValidationException
     */
    public function resubmit(Request $request, LeaveRequest $leaveRequest, array $data): LeaveRequest
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'View-only accounts cannot resubmit leave requests.');

        return DB::transaction(function () use ($request, $user, $leaveRequest, $data) {
            $record = LeaveRequest::query()->lockForUpdate()->findOrFail($leaveRequest->id);
            $employee = Employee::query()->with(['entity', 'department', 'supervisor'])->lockForUpdate()->findOrFail($record->employee_id);

            abort_unless(
                $record->status === 'Requires Correction',
                409,
                'Only leave requests marked as Requires Correction can be amended and resubmitted.'
            );

            $actorEmployee = RoleAuthorization::resolveEmployee($user);
            $isRequester = $actorEmployee !== null && (int) $actorEmployee->id === (int) $employee->id;
            abort_unless(
                $isRequester || RoleAuthorization::isGlobalHrOrAdmin($user),
                403,
                'Only the requester or an HR administrator can resubmit this leave request.'
            );

            $leaveType = $data['leaveType'] ?? $record->leave_type;
            $startDate = $data['startDate'] ?? $record->start_date->format('Y-m-d');
            $endDate = $data['endDate'] ?? $record->end_date->format('Y-m-d');
            $start = Carbon::createFromFormat('Y-m-d', $startDate)->startOfDay();
            $end = Carbon::createFromFormat('Y-m-d', $endDate)->startOfDay();
            if ($end->lt($start)) {
                throw ValidationException::withMessages(['endDate' => ['End date must be on or after the start date.']]);
            }

            $inclusiveDays = (int) $start->diffInDays($end) + 1;
            $requestedDays = isset($data['totalDays']) ? (int) $data['totalDays'] : $inclusiveDays;
            if ($requestedDays < 1 || $requestedDays > $inclusiveDays) {
                throw ValidationException::withMessages([
                    'totalDays' => ["Total leave days ({$requestedDays}) must be between 1 and {$inclusiveDays} for the selected date range."],
                ]);
            }

            if ($this->leaves->hasOverlappingActiveLeave((int) $employee->id, $startDate, $endDate, (int) $record->id)) {
                throw ValidationException::withMessages([
                    'startDate' => ['The updated leave period overlaps with an existing leave request.'],
                ]);
            }

            $category = $this->leaves->findCategoryByName($leaveType, true);
            if ($category === null) {
                throw ValidationException::withMessages([
                    'leaveType' => ["Leave category '{$leaveType}' is not configured or is currently inactive."],
                ]);
            } else {
                $countryCode = $this->workingDays->resolveCountryCode($employee, $employee->entity);
                $effectivePolicy = $this->leaves->resolveEffectivePolicy(
                    (int) $category->id,
                    $employee->entity_id,
                    $countryCode,
                    $startDate
                );
                $this->assertEmployeeEligibleForLeave($employee, $leaveType, $effectivePolicy, ! empty($record->attachment_path));
                $countCalendarDays = (bool) ($effectivePolicy?->count_calendar_days ?? false);
                $requestedDays = $this->workingDays->countChargeableDays(
                    $startDate,
                    $endDate,
                    $employee->entity,
                    $countCalendarDays,
                    $countryCode
                );
                if ($requestedDays < 1) {
                    throw ValidationException::withMessages([
                        'startDate' => ['The updated leave dates contain zero chargeable working days (weekends/holidays only).'],
                    ]);
                }

                $yearBuckets = $this->workingDays->yearDayBuckets(
                    $startDate,
                    $endDate,
                    $employee->entity,
                    $countCalendarDays,
                    $countryCode
                );
                $lockedBalances = [];
                foreach ($yearBuckets as $bucketYear => $bucketDays) {
                    $balance = $this->leaves->findOrProvisionBalance((int) $employee->id, (int) $category->id, (int) $bucketYear);
                    if ($balance === null) {
                        throw ValidationException::withMessages([
                            'leaveType' => ["No active leave policy or balance is configured for {$leaveType} in {$bucketYear}."],
                        ]);
                    }
                    if ((float) $balance->remaining_days < (float) $bucketDays) {
                        throw ValidationException::withMessages([
                            'totalDays' => ["Insufficient leave balance for {$leaveType} in {$bucketYear}. Remaining: {$balance->remaining_days} day(s), requested: {$bucketDays} day(s)."],
                        ]);
                    }
                    $lockedBalances[$bucketYear] = ['balance' => $balance, 'days' => $bucketDays];
                }
                foreach ($lockedBalances as $entry) {
                    $balance = $entry['balance'];
                    $balance->pending_days = (float) $balance->pending_days + (float) $entry['days'];
                    $balance->remaining_days = max(0, (float) $balance->total_days - (float) $balance->used_days - (float) $balance->pending_days);
                    $balance->save();
                }
            }

            $directHrLeaveTypes = ['Exam Leave', 'Compassionate Leave'];
            $requiresDirectHrApproval = ($effectivePolicy?->approval_route === 'DIRECT_HR')
                || in_array($leaveType, $directHrLeaveTypes, true);
            $supervisor = $this->resolveEligibleStageOneSupervisor($employee, $data['managerId'] ?? null);
            $routeToManagerFirst = ! $requiresDirectHrApproval && $supervisor !== null;
            $nextStage = $routeToManagerFirst ? 'MANAGER' : 'HR';
            $nextStatus = $routeToManagerFirst ? 'Submitted' : 'Pending Review';

            $history = $record->approval_history ?? [];
            $history[] = [
                'actor' => $user->name,
                'actorId' => $user->id,
                'role' => $user->role,
                'stage' => 'RESUBMITTED',
                'decision' => 'Resubmitted',
                'status' => $nextStatus,
                'comments' => 'Amended and resubmitted after correction request.',
                'timestamp' => now()->toISOString(),
            ];

            $record->update([
                'leave_type' => $leaveType,
                'start_date' => $startDate,
                'end_date' => $endDate,
                'total_days' => $requestedDays,
                'reason' => $data['reason'] ?? $record->reason,
                'relieving_staff_id' => array_key_exists('relievingStaffId', $data) ? $data['relievingStaffId'] : $record->relieving_staff_id,
                'relieving_staff_name' => array_key_exists('relievingStaffName', $data) ? $data['relievingStaffName'] : $record->relieving_staff_name,
                'handover_colleague' => array_key_exists('handoverColleague', $data) ? $data['handoverColleague'] : $record->handover_colleague,
                'status' => $nextStatus,
                'approval_stage' => $nextStage,
                'stopped_at_stage' => null,
                'approval_history' => $history,
            ]);

            AuditLogger::record($request, 'Leave Management', 'Resubmitted leave request', $record->id, "{$record->leave_type} for {$record->employee_name}", 'Requires Correction', $nextStatus);
            $this->notifySubmission($record, $routeToManagerFirst ? $supervisor : null);
            RealtimeEventService::publish('leave_requests', 'UPDATE', $record->id, ['employeeId' => $record->employee_id, 'status' => $nextStatus], (int) $user->id);
            RealtimeEventService::publish('leave_balances', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $user->id);

            return $record->fresh(['employee.supervisor']);
        });
    }

    private function reconcileLeaveBalance(LeaveRequest $record, string $previousStatus, string $newStatus, string $nextStage): void
    {
        $category = $this->leaves->findCategoryByName($record->leave_type);
        if ($category === null) {
            return;
        }

        $employee = Employee::query()->with('entity')->find($record->employee_id);
        $countryCode = $this->workingDays->resolveCountryCode($employee, $employee?->entity);
        $effectivePolicy = $this->leaves->resolveEffectivePolicy(
            (int) $category->id,
            $employee?->entity_id,
            $countryCode,
            $record->start_date->format('Y-m-d')
        );
        $countCalendarDays = (bool) ($effectivePolicy?->count_calendar_days ?? false);

        $yearBuckets = $this->workingDays->yearDayBuckets(
            $record->start_date->format('Y-m-d'),
            $record->end_date->format('Y-m-d'),
            $employee?->entity,
            $countCalendarDays,
            $countryCode
        );
        if (array_sum($yearBuckets) !== (int) $record->total_days) {
            $yearBuckets = $this->computeYearDayBuckets(
                $record->start_date->format('Y-m-d'),
                $record->end_date->format('Y-m-d'),
                (int) $record->total_days
            );
        }

        foreach ($yearBuckets as $bucketYear => $bucketDays) {
            $balance = $this->leaves->findLockedBalance((int) $record->employee_id, (int) $category->id, (int) $bucketYear);
            if ($balance === null) {
                continue;
            }

            if ($newStatus === 'Approved' && $nextStage === 'COMPLETE') {
                $balance->pending_days = max(0, (float) $balance->pending_days - (float) $bucketDays);
                $balance->used_days = (float) $balance->used_days + (float) $bucketDays;
                $balance->remaining_days = max(0, (float) $balance->total_days - (float) $balance->used_days - (float) $balance->pending_days);
                $balance->save();
            } elseif (in_array($newStatus, ['Rejected', 'Cancelled', 'Requires Correction'], true)) {
                if ($previousStatus === 'Approved') {
                    $balance->used_days = max(0, (float) $balance->used_days - (float) $bucketDays);
                } else {
                    $balance->pending_days = max(0, (float) $balance->pending_days - (float) $bucketDays);
                }
                $balance->remaining_days = max(0, (float) $balance->total_days - (float) $balance->used_days - (float) $balance->pending_days);
                $balance->save();
            }
        }
    }

    private function webhookPayload(LeaveRequest $record): array
    {
        return [
            'leave_request_id' => (string) $record->id,
            'employee_id' => (string) $record->employee_id,
            'employee_staff_id' => $record->employee_staff_id,
            'employee_name' => $record->employee_name,
            'leave_type' => $record->leave_type,
            'start_date' => $record->start_date->format('Y-m-d'),
            'end_date' => $record->end_date->format('Y-m-d'),
            'total_days' => (int) $record->total_days,
            'status' => $record->status,
            'department_name' => $record->department_name,
            'entity_name' => $record->entity_name,
        ];
    }

    /**
     * Split requested leave days across calendar years for year-boundary spans (e.g., Dec 28 - Jan 3).
     *
     * @return array<int, int> map of calendar year => days allocated to that year
     */
    private function computeYearDayBuckets(string $startDate, string $endDate, int $requestedDays): array
    {
        $start = Carbon::createFromFormat('Y-m-d', $startDate)->startOfDay();
        $end = Carbon::createFromFormat('Y-m-d', $endDate)->startOfDay();

        if ($start->year === $end->year) {
            return [$start->year => $requestedDays];
        }

        $rawCounts = [];
        $cursor = $start->copy();
        while ($cursor->lte($end)) {
            $y = (int) $cursor->year;
            $rawCounts[$y] = ($rawCounts[$y] ?? 0) + 1;
            $cursor->addDay();
        }

        $totalInclusive = array_sum($rawCounts);
        if ($totalInclusive <= 0 || $requestedDays === $totalInclusive) {
            return $rawCounts;
        }

        $allocated = [];
        $remaining = $requestedDays;
        $years = array_keys($rawCounts);
        $lastIdx = count($years) - 1;
        foreach ($years as $idx => $y) {
            if ($idx === $lastIdx) {
                $allocated[$y] = max(0, $remaining);
            } else {
                $share = min($remaining, (int) round(($rawCounts[$y] / $totalInclusive) * $requestedDays));
                $allocated[$y] = $share;
                $remaining -= $share;
            }
        }

        return array_filter($allocated, fn (int $d) => $d > 0);
    }

    private function syncApprovedLeaveAttendance(LeaveRequest $record, Employee $employee): void
    {
        $employee->loadMissing('entity');
        $entityName = $record->entity_name ?: ($employee->entity?->name ?? '');
        $deptName = $record->department_name ?: ($employee->department()->value('name') ?? '');
        $countryCode = $this->workingDays->resolveCountryCode($employee, $employee->entity);
        $dates = $this->workingDays->workingDates(
            $record->start_date->format('Y-m-d'),
            $record->end_date->format('Y-m-d'),
            $employee->entity,
            $countryCode
        );

        foreach ($dates as $dateStr) {
            $existing = AttendanceRecord::query()
                ->where('employee_id', $employee->id)
                ->whereDate('date', $dateStr)
                ->first();

            if ($existing === null) {
                AttendanceRecord::create([
                    'employee_id' => $employee->id,
                    'employee_staff_id' => $employee->staff_id,
                    'employee_name' => $employee->full_name,
                    'entity_name' => $entityName,
                    'department_name' => $deptName,
                    'date' => $dateStr,
                    'status' => 'On Leave',
                    'verification_source' => 'Leave_Approval',
                    'notes' => "Approved {$record->leave_type} (Leave #{$record->id})",
                ]);
            }
        }
    }

    private function clearLeaveAttendance(LeaveRequest $record): void
    {
        AttendanceRecord::query()
            ->where('employee_id', $record->employee_id)
            ->where('verification_source', 'Leave_Approval')
            ->whereBetween('date', [$record->start_date->format('Y-m-d'), $record->end_date->format('Y-m-d')])
            ->delete();
    }

    private function notifySubmission(LeaveRequest $record, ?Employee $supervisor): void
    {
        if ($supervisor !== null) {
            $managerUser = User::query()->where('staff_id', $supervisor->staff_id)->first();
            if ($managerUser !== null) {
                SystemNotification::create([
                    'type' => 'Leave',
                    'category' => 'Leave',
                    'title' => 'Leave Request Awaiting Manager Approval',
                    'message' => "{$record->employee_name} requested {$record->total_days} day(s) of {$record->leave_type} ({$record->start_date->format('Y-m-d')} to {$record->end_date->format('Y-m-d')}).",
                    'target_user_id' => $managerUser->id,
                    'action_url' => '#leave',
                ]);
                RealtimeEventService::publish('notifications', 'INSERT', $managerUser->id);
            }

            return;
        }

        $this->notifyHr('Leave Request Awaiting HR Final Approval', "{$record->employee_name} requested {$record->total_days} day(s) of {$record->leave_type}.");
    }

    private function notifyTransition(LeaveRequest $record, Employee $employee, string $stage, string $decision): void
    {
        $requesterUser = User::query()->where('staff_id', $employee->staff_id)->first();
        if ($requesterUser !== null) {
            $stageLabel = $stage === 'MANAGER' ? 'Manager' : 'HR';
            $statusMsg = match ($decision) {
                'Approved' => $stage === 'MANAGER'
                    ? "Approved by {$stageLabel} ({$record->manager_actor_name}); moved to HR for final approval."
                    : "Final HR approval granted by {$record->hr_actor_name}.",
                'Requires Correction' => "Returned for correction at {$stageLabel} stage".($record->approver_comments ? ": {$record->approver_comments}" : '.'),
                default => "Rejected at {$stageLabel} stage.",
            };

            SystemNotification::create([
                'type' => 'Leave',
                'category' => 'Leave',
                'title' => "Leave Request {$decision} ({$stageLabel})",
                'message' => "{$record->leave_type} ({$record->start_date->format('Y-m-d')} to {$record->end_date->format('Y-m-d')}): {$statusMsg}",
                'target_user_id' => $requesterUser->id,
                'action_url' => '#leave',
            ]);
            RealtimeEventService::publish('notifications', 'INSERT', $requesterUser->id);
        }

        if ($decision === 'Approved' && $stage === 'MANAGER') {
            $this->notifyHr(
                'Leave Request Ready for HR Final Approval',
                "{$record->employee_name}'s {$record->leave_type} was approved by manager {$record->manager_actor_name} and awaits HR sign-off."
            );
        }
    }

    private function notifyHr(string $title, string $message): void
    {
        $hrUsers = User::query()
            ->where('is_active', true)
            ->whereIn('role', ['HR_STAFF', 'HR', 'HR_MANAGER', 'PCCM_SUPER_ADMIN', 'ADMIN', 'SYSTEM_ADMIN'])
            ->get();

        foreach ($hrUsers as $hrUser) {
            SystemNotification::create([
                'type' => 'Leave',
                'category' => 'Leave',
                'title' => $title,
                'message' => $message,
                'target_user_id' => $hrUser->id,
                'action_url' => '#leave',
            ]);
        }
        RealtimeEventService::publish('notifications', 'INSERT');
    }

    /**
     * Guard statutory, employment-status, minimum-service, and required-attachment eligibility (LVE-03).
     *
     * @throws ValidationException
     */
    private function assertEmployeeEligibleForLeave(
        Employee $employee,
        string $leaveType,
        ?LeavePolicy $policy = null,
        ?UploadedFile $uploadedAttachment = null,
        ?string $existingAttachmentPath = null
    ): void {
        $ineligibleStatuses = ['Inactive', 'Resigned', 'Terminated', 'Offboarded', 'Suspended', 'Retired'];
        if (in_array((string) $employee->status, $ineligibleStatuses, true)) {
            throw ValidationException::withMessages([
                'employeeId' => ["Employees with status '{$employee->status}' are not eligible for leave requests."],
            ]);
        }

        $normalizedType = strtolower(trim($leaveType));
        $requiresConfirmed = (bool) ($policy?->requires_confirmed ?? false)
            || ($policy === null && $normalizedType === 'annual leave');
        if ($requiresConfirmed && ((string) $employee->status === 'Probation' || ((string) $employee->contract_status === 'Probation' && $employee->confirmation_date === null))) {
            throw ValidationException::withMessages([
                'leaveType' => ["Employees on Probation are not eligible for {$leaveType} until confirmation."],
            ]);
        }

        $minMonths = (int) ($policy?->min_service_months ?? 0);
        if ($minMonths > 0) {
            $serviceMonths = $employee->employment_date !== null
                ? (int) $employee->employment_date->diffInMonths(now())
                : ((int) ($employee->years_of_service ?? 0) * 12);
            if ($serviceMonths < $minMonths) {
                throw ValidationException::withMessages([
                    'leaveType' => ["{$leaveType} requires at least {$minMonths} month(s) of service (current: {$serviceMonths} month(s))."],
                ]);
            }
        }

        if ((bool) ($policy?->requires_attachment ?? false) && $uploadedAttachment === null && empty($existingAttachmentPath)) {
            throw ValidationException::withMessages([
                'attachment' => ["{$leaveType} requires a supporting document attachment to be uploaded."],
            ]);
        }

        $gender = strtolower(trim((string) ($employee->gender ?? '')));
        if ($gender !== '') {
            if (str_contains($normalizedType, 'maternity') && $gender === 'male') {
                throw ValidationException::withMessages([
                    'leaveType' => ['Maternity Leave is only available to eligible female staff.'],
                ]);
            }
            if (str_contains($normalizedType, 'paternity') && $gender === 'female') {
                throw ValidationException::withMessages([
                    'leaveType' => ['Paternity Leave is only available to eligible male staff.'],
                ]);
            }
        }
    }

    /**
     * Persist an uploaded leave supporting document in private local storage.
     *
     * @return array{path: ?string, name: ?string, mime: ?string, size: ?int}
     */
    private function storeAttachmentFile(?UploadedFile $file, int $employeeId): array
    {
        if ($file === null) {
            return ['path' => null, 'name' => null, 'mime' => null, 'size' => null];
        }

        $ext = strtolower($file->getClientOriginalExtension() ?: $file->extension() ?: 'bin');
        $safeFilename = sprintf('leave-emp-%d-%s.%s', $employeeId, Str::random(16), $ext);
        $storedPath = Storage::disk('local')->putFileAs('leave-attachments', $file, $safeFilename);

        return [
            'path' => $storedPath ?: null,
            'name' => $file->getClientOriginalName(),
            'mime' => $file->getClientMimeType(),
            'size' => $file->getSize(),
        ];
    }

    /**
     * AUD-01: Resolve the authoritative Stage 1 reviewing manager for an employee.
     *
     * - If the employee already has a `manager_id`, always route to that supervisor (no manager-shopping).
     * - If the employee has no `manager_id` yet and explicitly selects `managerId`, enforce that the
     *   candidate is an active eligible supervisor in the same entity (or global HR/Admin), not self
     *   and not a subordinate — blocking cross-entity or peer-buddy approval bypasses.
     */
    private function resolveEligibleStageOneSupervisor(Employee $employee, mixed $requestedManagerId): ?Employee
    {
        if ($employee->manager_id !== null && is_numeric($employee->manager_id)) {
            return $this->employees->findById((int) $employee->manager_id);
        }

        if (empty($requestedManagerId) || ! is_numeric($requestedManagerId)) {
            return null;
        }

        $candidateMgrId = (int) $requestedManagerId;
        $subordinates = app(\App\Services\EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $employee->id);
        if ($candidateMgrId === (int) $employee->id || in_array($candidateMgrId, $subordinates, true)) {
            throw ValidationException::withMessages([
                'managerId' => ['Selected reviewing manager cannot be yourself or a subordinate in your reporting line.'],
            ]);
        }

        $candidate = $this->employees->findById($candidateMgrId);
        if ($candidate === null || ! in_array((string) $candidate->status, EmployeeUserSyncService::ACTIVE_EMPLOYMENT_STATUSES, true)) {
            throw ValidationException::withMessages([
                'managerId' => ['Selected reviewing manager must be an active staff member.'],
            ]);
        }

        $linkedUser = User::query()
            ->where(function ($q) use ($candidate): void {
                if (! empty($candidate->staff_id)) {
                    $q->orWhere('staff_id', $candidate->staff_id);
                }
                if (! empty($candidate->email)) {
                    $q->orWhereRaw('LOWER(email) = ?', [strtolower(trim((string) $candidate->email))]);
                }
            })
            ->first();

        $isGlobalHr = $linkedUser !== null && RoleAuthorization::isGlobalHrOrAdmin($linkedUser);
        if (! \App\Models\Entity::sameEntity($employee->entity_id, $candidate->entity_id) && ! $isGlobalHr) {
            throw ValidationException::withMessages([
                'managerId' => ['Selected reviewing manager must belong to your entity or global HR leadership.'],
            ]);
        }

        if (! $this->isEligibleSupervisor($candidate, $employee)) {
            throw ValidationException::withMessages([
                'managerId' => ['Selected reviewing manager must hold a managerial, department-head, or supervisory role.'],
            ]);
        }

        return $candidate;
    }

    /**
     * Verify that an explicitly chosen Stage 1 reviewing manager holds supervisory/management authority
     * (assigned supervisor, linked Manager/Head/HR/Admin account, supervises staff, or Department Head).
     */
    private function isEligibleSupervisor(Employee $candidate, Employee $requester): bool
    {
        if ((string) $requester->manager_id !== '' && (string) $requester->manager_id === (string) $candidate->id) {
            return true;
        }

        $linkedUser = User::query()
            ->where(function ($q) use ($candidate): void {
                if (! empty($candidate->staff_id)) {
                    $q->orWhere('staff_id', $candidate->staff_id);
                }
                if (! empty($candidate->email)) {
                    $q->orWhereRaw('LOWER(email) = ?', [strtolower(trim((string) $candidate->email))]);
                }
            })
            ->first();

        if ($linkedUser !== null) {
            $canonical = RoleAuthorization::canonical($linkedUser->role);
            if (in_array($canonical, ['ADMIN', 'HR_STAFF', 'MANAGER'], true)) {
                return true;
            }
        }

        if (\App\Models\Department::query()->where('head_of_department_id', $candidate->id)->exists()) {
            return true;
        }

        return Employee::query()->where('manager_id', (string) $candidate->id)->exists();
    }
}
