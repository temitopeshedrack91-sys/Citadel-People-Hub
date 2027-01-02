<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\EmployeeLoan;
use App\Models\EmployeeProrationRecord;
use App\Models\OffboardingRequest;
use App\Models\SystemNotification;
use App\Models\User;
use App\Services\EmployeeHierarchyService;
use App\Services\EmployeeProvisioningService;
use App\Services\EmployeeUserSyncService;
use App\Services\PayrollService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * Sequential 5-Stage Offboarding & Clearance Controller:
 * 1. Resignation Submission (SUBMITTED)
 * 2. Manager Endorsement (MANAGER_REVIEWED)
 * 3. HR Notice & Contract Verification (NOTICE_VERIFIED)
 * 4. Exit Interview Scheduling (INTERVIEW_SCHEDULED)
 * 5. Multi-Department Clearance (CLEARANCE_IN_PROGRESS) -> Final Settlement (OFFBOARDED)
 */
class OffboardingController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::canonical($user->role) !== 'VIEWER', 403, 'Unauthorized.');

        $query = OffboardingRequest::query()->with(['employee.entity', 'employee.department', 'employee.supervisor']);

        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $selfEmployee = RoleAuthorization::resolveEmployee($user);

            if (! $selfEmployee) {
                return response()->json(['data' => []]);
            }

            if (RoleAuthorization::isSupervisor($user)) {
                $teamIds = app(EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $selfEmployee->id);
                $allowedIds = array_values(array_unique(array_merge([(int) $selfEmployee->id], $teamIds)));
                $query->where(function ($q) use ($allowedIds, $selfEmployee) {
                    $q->whereIn('employee_id', $allowedIds)
                        ->orWhere('manager_id', (string) $selfEmployee->id);
                });
            } else {
                $query->where('employee_id', $selfEmployee->id);
            }
        }

        $records = $query->latest()->limit(200)->get();
        $blockingLoansByEmployee = $this->findBlockingLoansBatch($records->pluck('employee_id')->unique()->map(fn ($id) => (int) $id)->all());

        return response()->json([
            'data' => $records->map(fn (OffboardingRequest $req) => $this->present($req, $blockingLoansByEmployee[(int) $req->employee_id] ?? [])),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::canonical($user->role) !== 'VIEWER', 403, 'Read-only users cannot initiate offboarding.');

        $empInput = $request->input('employeeId');
        $hadEmployee = RoleAuthorization::resolveEmployee($user) !== null;
        $selfEmployee = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        if (
            $selfEmployee
            && (
                ! $empInput
                || (! Employee::query()->whereKey($empInput)->exists() && ((string) $empInput === (string) $user->id || ! $hadEmployee))
            )
        ) {
            $request->merge(['employeeId' => $selfEmployee->id]);
        }

        $data = $request->validate([
            'employeeId' => ['required', 'integer', 'exists:employees,id'],
            'resignationDate' => ['required', 'date_format:Y-m-d'],
            'proposedLastDay' => ['required', 'date_format:Y-m-d', 'after_or_equal:resignationDate'],
            'reason' => ['required', 'string', 'max:3000'],
            'managerId' => ['nullable', 'integer', 'exists:employees,id'],
            'managerName' => ['nullable', 'string', 'max:180'],
        ]);

        $targetEmployee = Employee::query()->with(['entity', 'department', 'supervisor'])->findOrFail($data['employeeId']);

        $isSelf = $selfEmployee && $selfEmployee->id === $targetEmployee->id;
        abort_unless(
            $isSelf || RoleAuthorization::isGlobalHrOrAdmin($user) || RoleAuthorization::canManageEmployee($user, $targetEmployee),
            403,
            'You are not authorized to initiate offboarding for this employee.'
        );

        $start = Carbon::parse($data['resignationDate']);
        $end = Carbon::parse($data['proposedLastDay']);
        $noticeDays = max(0, (int) $start->diffInDays($end));
        $isProbationStaff = strcasecmp((string) $targetEmployee->status, 'Probation') === 0
            || strcasecmp((string) $targetEmployee->contract_status, 'Probation') === 0;
        $requiredNoticeDays = $isProbationStaff ? 14 : 30;
        $noticeCompliant = $noticeDays >= $requiredNoticeDays;

        $selectedManager = null;
        if (! empty($data['managerId'])) {
            abort_if((int) $data['managerId'] === (int) $targetEmployee->id, 422, 'You cannot select yourself as your reviewing manager.');
            $selectedManager = Employee::query()->find($data['managerId']);
            abort_if(
                $selectedManager && ! $this->isEligibleSupervisor($targetEmployee, $selectedManager),
                422,
                'Selected reviewing manager must hold a supervisory, managerial, or HR authority role.'
            );
        }

        $managerId = $selectedManager
            ? (string) $selectedManager->id
            : ($targetEmployee->manager_id ? (string) $targetEmployee->manager_id : null);
        $managerName = $selectedManager?->full_name
            ?? $targetEmployee->supervisor?->full_name
            ?? $targetEmployee->manager_name
            ?? ($data['managerName'] ?? 'PCCM Manager');

        $record = DB::transaction(function () use ($request, $user, $targetEmployee, $managerId, $managerName, $data, $noticeDays, $noticeCompliant): OffboardingRequest {
            // Lock target employee row inside transaction to prevent concurrent duplicate exit submissions
            Employee::query()->lockForUpdate()->findOrFail($targetEmployee->id);
            $hasActiveExit = OffboardingRequest::query()
                ->where('employee_id', $targetEmployee->id)
                ->where('status', '!=', 'OFFBOARDED')
                ->lockForUpdate()
                ->exists();
            abort_if($hasActiveExit, 422, "{$targetEmployee->full_name} already has an active offboarding request in progress.");

            $exit = OffboardingRequest::create([
                'employee_id' => $targetEmployee->id,
                'manager_id' => $managerId,
                'manager_name' => $managerName,
                'resignation_date' => $data['resignationDate'],
                'proposed_last_day' => $data['proposedLastDay'],
                'notice_period_days' => $noticeDays,
                'notice_compliant' => $noticeCompliant,
                'reason' => trim($data['reason']),
                'manager_endorsed' => false,
                'hr_verified' => false,
                'status' => 'SUBMITTED',
                'clearances' => [
                    'it' => false,
                    'facilities' => false,
                    'finance' => false,
                    'hr' => false,
                ],
                'clearance_notes' => [],
                'created_by_user_id' => $user->id,
                'version' => 1,
            ]);

            $this->notifyManagersAndHr($targetEmployee, 'Resignation Submitted', "{$targetEmployee->full_name} submitted an exit request (Last Day: {$data['proposedLastDay']}).");
            AuditLogger::record($request, 'Offboarding', 'Submitted Resignation', $exit->id, $targetEmployee->full_name, 'Active', 'SUBMITTED');
            RealtimeEventService::publish('offboarding_requests', 'INSERT', $exit->id, [
                'employeeId' => $exit->employee_id,
                'status' => 'SUBMITTED',
            ], (int) $user->id);

            return $exit->load(['employee.entity', 'employee.department', 'employee.supervisor']);
        });

        return response()->json(['data' => $this->present($record)], 201);
    }

    public function managerEndorse(Request $request, OffboardingRequest $offboardingRequest): JsonResponse
    {
        $user = $request->user();
        $data = $request->validate([
            'managerComments' => ['nullable', 'string', 'max:2000'],
            'version' => ['sometimes', 'integer', 'min:1'],
        ]);

        $updated = DB::transaction(function () use ($request, $user, $offboardingRequest, $data): OffboardingRequest {
            $locked = OffboardingRequest::query()->with(['employee.entity', 'employee.department', 'employee.supervisor'])->lockForUpdate()->findOrFail($offboardingRequest->id);

            $this->assertVersion($locked, $data['version'] ?? null);
            $this->authorizeManagerStage($user, $locked);

            abort_unless(
                $locked->status === 'SUBMITTED' && ! $locked->manager_endorsed,
                409,
                "Cannot endorse out of order: request is in '{$locked->status}' stage and requires SUBMITTED status."
            );

            $locked->update([
                'manager_endorsed' => true,
                'manager_endorsed_by_id' => $user->id,
                'manager_endorsed_at' => now(),
                'manager_comments' => trim((string) ($data['managerComments'] ?? 'Handover plan verified by line manager and forwarded to HR.')),
                'status' => 'MANAGER_REVIEWED',
                'version' => ((int) $locked->version) + 1,
            ]);

            SystemNotification::create([
                'type' => 'info',
                'category' => 'Offboarding',
                'title' => 'Offboarding Endorsed by Manager',
                'message' => "{$locked->employee->full_name}'s resignation was endorsed by {$user->name} and awaits HR contract verification.",
                'target_user_role' => 'HR_STAFF',
                'action_url' => '/offboarding',
            ]);

            AuditLogger::record($request, 'Offboarding', 'Manager Endorsed Resignation', $locked->id, $locked->employee->full_name, 'SUBMITTED', 'MANAGER_REVIEWED');
            RealtimeEventService::publish('offboarding_requests', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'MANAGER_REVIEWED',
            ], (int) $user->id);

            return $locked->fresh(['employee.entity', 'employee.department', 'employee.supervisor']);
        });

        return response()->json(['data' => $this->present($updated)]);
    }

    public function verifyNotice(Request $request, OffboardingRequest $offboardingRequest): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($user), 403, 'Only HR/Admin can verify contract & notice period.');

        $data = $request->validate([
            'contractNotes' => ['nullable', 'string', 'max:2000'],
            'noticeCompliant' => ['sometimes', 'boolean'],
            'version' => ['sometimes', 'integer', 'min:1'],
        ]);

        $updated = DB::transaction(function () use ($request, $user, $offboardingRequest, $data): OffboardingRequest {
            $locked = OffboardingRequest::query()->with(['employee.entity', 'employee.department', 'employee.supervisor'])->lockForUpdate()->findOrFail($offboardingRequest->id);

            $this->assertVersion($locked, $data['version'] ?? null);
            abort_unless(
                $locked->manager_endorsed && $locked->status === 'MANAGER_REVIEWED',
                409,
                'Sequential stage error: Stage 2 Manager Endorsement must complete before Stage 3 HR Notice Verification.'
            );

            $locked->update([
                'hr_verified' => true,
                'hr_verified_by_id' => $user->id,
                'hr_verified_at' => now(),
                'notice_compliant' => $data['noticeCompliant'] ?? $locked->notice_compliant,
                'contract_notes' => $data['contractNotes'] ?? 'Contract notice obligations verified by HR.',
                'status' => 'NOTICE_VERIFIED',
                'version' => ((int) $locked->version) + 1,
            ]);

            AuditLogger::record($request, 'Offboarding', 'HR Verified Contract & Notice', $locked->id, $locked->employee->full_name, 'MANAGER_REVIEWED', 'NOTICE_VERIFIED');
            RealtimeEventService::publish('offboarding_requests', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'NOTICE_VERIFIED',
            ], (int) $user->id);

            return $locked->fresh(['employee.entity', 'employee.department', 'employee.supervisor']);
        });

        return response()->json(['data' => $this->present($updated)]);
    }

    public function scheduleInterview(Request $request, OffboardingRequest $offboardingRequest): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($user), 403, 'Only HR/Admin can schedule exit interviews.');

        $data = $request->validate([
            'date' => ['required', 'date_format:Y-m-d'],
            'time' => ['required', 'string', 'max:40'],
            'mode' => ['required', Rule::in(['In-Person', 'MS Teams'])],
            'interviewer' => ['required', 'string', 'max:180'],
            'feedback' => ['nullable', 'string', 'max:2000'],
            'version' => ['sometimes', 'integer', 'min:1'],
        ]);

        $updated = DB::transaction(function () use ($request, $user, $offboardingRequest, $data): OffboardingRequest {
            $locked = OffboardingRequest::query()->with(['employee.entity', 'employee.department', 'employee.supervisor'])->lockForUpdate()->findOrFail($offboardingRequest->id);

            $this->assertVersion($locked, $data['version'] ?? null);
            abort_unless(
                $locked->hr_verified && in_array($locked->status, ['NOTICE_VERIFIED', 'INTERVIEW_SCHEDULED'], true),
                409,
                'Sequential stage error: Stage 3 HR Notice Verification must complete before scheduling an Exit Interview.'
            );

            $previousStatus = $locked->status;
            $interviewPayload = [
                'date' => $data['date'],
                'time' => $data['time'],
                'mode' => $data['mode'],
                'interviewer' => trim($data['interviewer']),
                'feedback' => $data['feedback'] ?? '',
            ];

            $locked->update([
                'exit_interview' => $interviewPayload,
                'status' => 'INTERVIEW_SCHEDULED',
                'version' => ((int) $locked->version) + 1,
            ]);

            $targetUser = User::query()->where('staff_id', $locked->employee->staff_id)->first();
            SystemNotification::create([
                'type' => 'info',
                'category' => 'Offboarding',
                'title' => 'Scheduled Exit Interview',
                'message' => "Exit interview scheduled on {$data['date']} at {$data['time']} ({$data['mode']}) with {$data['interviewer']}.",
                'target_user_id' => $targetUser?->id,
                'action_url' => '/offboarding',
            ]);

            AuditLogger::record($request, 'Offboarding', 'Scheduled Exit Interview', $locked->id, $locked->employee->full_name, $previousStatus, 'INTERVIEW_SCHEDULED');
            RealtimeEventService::publish('offboarding_requests', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'INTERVIEW_SCHEDULED',
            ], (int) $user->id);
            if ($targetUser) {
                RealtimeEventService::publish('notifications', 'INSERT', $targetUser->id, [], (int) $user->id);
            }

            return $locked->fresh(['employee.entity', 'employee.department', 'employee.supervisor']);
        });

        return response()->json(['data' => $this->present($updated)]);
    }

    public function updateClearance(Request $request, OffboardingRequest $offboardingRequest): JsonResponse
    {
        $user = $request->user();
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($user) || RoleAuthorization::isSupervisor($user),
            403,
            'You are not authorized to sign off departmental clearances.'
        );

        $data = $request->validate([
            'department' => ['required', Rule::in(['it', 'facilities', 'finance', 'hr'])],
            'cleared' => ['required', 'boolean'],
            'note' => ['nullable', 'string', 'max:500'],
            'version' => ['sometimes', 'integer', 'min:1'],
        ]);

        $isFunctionalLead = false;
        if (! RoleAuthorization::isGlobalHrOrAdmin($user)) {
            $actor = RoleAuthorization::resolveEmployee($user);
            $actorDeptName = strtolower(trim((string) ($actor?->department?->name ?? '')));
            $isDeptLead = in_array(strtoupper(trim((string) $user->role)), ['DEPARTMENT_HEAD', 'BUSINESS_HEAD'], true);

            if ($data['department'] === 'hr') {
                abort(403, 'Only HR/Admin personnel can sign off HR clearance.');
            }
            if ($data['department'] === 'finance') {
                $isFinanceLead = $isDeptLead && str_contains($actorDeptName, 'finance');
                abort_unless($isFinanceLead, 403, 'Only HR/Admin or Finance-authorized leads can sign off Finance clearance.');
                $isFunctionalLead = true;
            }
            if ($data['department'] === 'it') {
                $isItLead = $isDeptLead && (bool) preg_match('/\b(it|ict|tech|technology|information\s+tech)\b/i', $actorDeptName);
                $target = Employee::query()->findOrFail($offboardingRequest->employee_id);
                $isInHierarchy = $actor !== null && collect(
                    app(\App\Services\EmployeeHierarchyService::class)->getSupervisorChain($target)
                )->contains(fn (Employee $supervisor) => (int) $supervisor->id === (int) $actor->id);
                abort_unless(
                    $isItLead || ($isInHierarchy && RoleAuthorization::isSupervisor($user)),
                    403,
                    'Only HR/Admin, an IT/ICT department lead, or a supervisor in the reporting hierarchy may sign off IT clearance.'
                );
                $isFunctionalLead = $isItLead;
            }
            if ($data['department'] === 'facilities') {
                $isFacilitiesLead = $isDeptLead && (str_contains($actorDeptName, 'facilit') || str_contains($actorDeptName, 'admin') || str_contains($actorDeptName, 'operations') || str_contains($actorDeptName, 'security'));
                $target = Employee::query()->findOrFail($offboardingRequest->employee_id);
                $isInHierarchy = $actor !== null && collect(
                    app(\App\Services\EmployeeHierarchyService::class)->getSupervisorChain($target)
                )->contains(fn (Employee $supervisor) => (int) $supervisor->id === (int) $actor->id);
                abort_unless(
                    $isFacilitiesLead || ($isInHierarchy && RoleAuthorization::isSupervisor($user)),
                    403,
                    'Only HR/Admin, a Facilities/Operations department lead, or a supervisor in the reporting hierarchy may sign off Facilities clearance.'
                );
                $isFunctionalLead = $isFacilitiesLead;
            }
        }

        $updated = DB::transaction(function () use ($request, $user, $offboardingRequest, $data, $isFunctionalLead): OffboardingRequest {
            $locked = OffboardingRequest::query()->with(['employee.entity', 'employee.department', 'employee.supervisor'])->lockForUpdate()->findOrFail($offboardingRequest->id);

            $selfEmployee = RoleAuthorization::resolveEmployee($user);
            abort_if(
                $selfEmployee !== null && (int) $selfEmployee->id === (int) $locked->employee_id,
                403,
                'You cannot sign off your own offboarding clearance.'
            );

            if (! RoleAuthorization::isGlobalHrOrAdmin($user) && ! $isFunctionalLead) {
                $targetEmployee = $locked->employee;
                $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user) ?? [];
                $inScope = $targetEmployee !== null && (
                    RoleAuthorization::canManageEmployee($user, $targetEmployee)
                    || in_array((int) $locked->employee_id, $allowedIds, true)
                );
                abort_unless($inScope, 403, 'You are not authorized to sign off clearance for an employee outside your scope.');
            }

            $this->assertVersion($locked, $data['version'] ?? null);
            abort_unless(
                $locked->manager_endorsed
                && $locked->hr_verified
                && ! empty($locked->exit_interview)
                && in_array($locked->status, ['INTERVIEW_SCHEDULED', 'CLEARANCE_IN_PROGRESS'], true),
                409,
                'Sequential stage error: Stages 1–4 (Submission, Manager Endorsement, Notice Check, Exit Interview) must complete before departmental clearances.'
            );

            // Prevent Finance sign-off while employee still carries active unsettled loans
            if ($data['department'] === 'finance' && $data['cleared']) {
                $blockingLoans = $this->findBlockingLoans($locked->employee_id);
                if ($blockingLoans !== []) {
                    abort(
                        422,
                        'Finance clearance blocked by active unsettled employee loan(s): '.implode(', ', $blockingLoans).'. Settle or close loans before clearing Finance.'
                    );
                }
            }

            $clearances = array_merge([
                'it' => false,
                'facilities' => false,
                'finance' => false,
                'hr' => false,
            ], $locked->clearances ?? []);
            $clearances[$data['department']] = $data['cleared'];

            $notes = $locked->clearance_notes ?? [];
            if (array_key_exists('note', $data)) {
                $notes[$data['department']] = $data['note'];
            }

            $locked->update([
                'clearances' => $clearances,
                'clearance_notes' => $notes,
                'status' => 'CLEARANCE_IN_PROGRESS',
                'version' => ((int) $locked->version) + 1,
            ]);

            AuditLogger::record($request, 'Offboarding', 'Updated Departmental Clearance', $locked->id, "{$locked->employee->full_name} ({$data['department']})", null, $data['cleared'] ? 'Cleared' : 'Pending');
            RealtimeEventService::publish('offboarding_requests', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'department' => $data['department'],
            ], (int) $user->id);

            return $locked->fresh(['employee.entity', 'employee.department', 'employee.supervisor']);
        });

        return response()->json(['data' => $this->present($updated)]);
    }

    public function finalize(Request $request, OffboardingRequest $offboardingRequest): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($user), 403, 'Only HR/Admin can authorize final settlement & offboarding completion.');

        $data = $request->validate([
            'settlementNotes' => ['nullable', 'string', 'max:2000'],
            'version' => ['sometimes', 'integer', 'min:1'],
        ]);

        $updated = DB::transaction(function () use ($request, $user, $offboardingRequest, $data): OffboardingRequest {
            $locked = OffboardingRequest::query()->with(['employee.entity', 'employee.department', 'employee.supervisor'])->lockForUpdate()->findOrFail($offboardingRequest->id);

            $this->assertVersion($locked, $data['version'] ?? null);
            abort_unless($locked->status !== 'OFFBOARDED', 409, 'This offboarding case is already finalized.');
            abort_unless(
                $locked->manager_endorsed
                && $locked->hr_verified
                && ! empty($locked->exit_interview)
                && in_array($locked->status, ['INTERVIEW_SCHEDULED', 'CLEARANCE_IN_PROGRESS'], true),
                409,
                'Sequential stage error: all prerequisite stages (2–4) must complete before final settlement.'
            );

            $clearances = $locked->clearances ?? [];
            $deptLabels = [
                'it' => 'IT Hardware & Email',
                'facilities' => 'Facilities & Security',
                'finance' => 'Finance & Loans',
                'hr' => 'HR Service Certificate',
            ];
            $pending = [];
            foreach ($deptLabels as $key => $label) {
                if (empty($clearances[$key])) {
                    $pending[] = $label;
                }
            }
            if ($pending !== []) {
                abort(422, 'Final settlement blocked: pending departmental clearance items in '.implode(', ', $pending).'.');
            }

            $blockingLoans = $this->findBlockingLoans($locked->employee_id);
            if ($blockingLoans !== []) {
                abort(422, 'Final settlement blocked by unsettled employee loan(s): '.implode(', ', $blockingLoans).'.');
            }

            $locked->update([
                'status' => 'OFFBOARDED',
                'final_settled_at' => now(),
                'final_settled_by_id' => $user->id,
                'settlement_notes' => trim((string) ($data['settlementNotes'] ?? 'All departmental clearances certified and final payroll settlement released.')),
                'version' => ((int) $locked->version) + 1,
            ]);

            $previousStaffId = $locked->employee->staff_id;
            $previousEmail = $locked->employee->email;
            $lastWorkingDay = $locked->proposed_last_day
                ? $locked->proposed_last_day->format('Y-m-d')
                : now()->toDateString();

            // PAY-03: Persist confirmed termination_date so final payroll prorates accurately through last working day
            $locked->employee->update([
                'status' => 'Resigned',
                'contract_status' => 'Inactive',
                'termination_date' => $lastWorkingDay,
            ]);

            // Record auditable final-pay employment-period proration snapshot for the exit month
            $exitCarbon = Carbon::parse($lastWorkingDay);
            $monthStart = $exitCarbon->copy()->startOfMonth();
            $monthEnd = $exitCarbon->copy()->endOfMonth();
            $effectiveStart = $monthStart->copy();
            if ($locked->employee->employment_date && $locked->employee->employment_date->greaterThan($effectiveStart)) {
                $effectiveStart = $locked->employee->employment_date->copy();
            }
            if ($effectiveStart->lte($exitCarbon)) {
                $existingProration = EmployeeProrationRecord::query()
                    ->where('employee_id', $locked->employee_id)
                    ->where('proration_reason', 'termination')
                    ->whereDate('period_start', $monthStart->toDateString())
                    ->whereDate('period_end', $monthEnd->toDateString())
                    ->exists();
                if (! $existingProration) {
                    app(PayrollService::class)->saveProrationRecord([
                        'employee_id' => $locked->employee_id,
                        'proration_reason' => 'termination',
                        'period_start' => $monthStart->toDateString(),
                        'period_end' => $monthEnd->toDateString(),
                        'effective_start' => $effectiveStart->toDateString(),
                        'effective_end' => $exitCarbon->toDateString(),
                        'calculation_method' => 'calendar_days',
                        'notes' => "Final pay proration from Offboarding #{$locked->id} (confirmed last working day {$lastWorkingDay}).",
                    ]);
                }
            }

            // EMP-01: Atomically deactivate linked user login accounts, revoke Sanctum tokens, and revoke IdentityLinks
            EmployeeUserSyncService::deactivateAndRevoke($locked->employee, $previousStaffId, $previousEmail);

            AuditLogger::record($request, 'Offboarding', 'Finalized Offboarding & Settlement', $locked->id, $locked->employee->full_name, 'CLEARANCE_IN_PROGRESS', 'OFFBOARDED');
            RealtimeEventService::publish('offboarding_requests', 'UPDATE', $locked->id, [
                'employeeId' => $locked->employee_id,
                'status' => 'OFFBOARDED',
            ], (int) $user->id);
            RealtimeEventService::publish('employees', 'UPDATE', $locked->employee_id, ['status' => 'Resigned'], (int) $user->id);

            return $locked->fresh(['employee.entity', 'employee.department', 'employee.supervisor']);
        });

        return response()->json(['data' => $this->present($updated)]);
    }

    private function assertVersion(OffboardingRequest $locked, mixed $expectedVersion): void
    {
        if ($expectedVersion !== null && (int) $locked->version !== (int) $expectedVersion) {
            abort(409, 'This offboarding record was updated by another user. Refresh before saving.');
        }
    }

    private function authorizeManagerStage(User $user, OffboardingRequest $exit): void
    {
        $selfEmployee = RoleAuthorization::resolveEmployee($user);

        abort_if(
            $selfEmployee && (int) $selfEmployee->id === (int) $exit->employee_id,
            403,
            'You cannot endorse your own resignation request.'
        );

        if (RoleAuthorization::isGlobalHrOrAdmin($user)) {
            return;
        }

        if ($selfEmployee && $exit->manager_id && (int) $exit->manager_id === (int) $selfEmployee->id) {
            return;
        }

        if (RoleAuthorization::canManageEmployee($user, $exit->employee)) {
            return;
        }

        abort(403, 'You are not authorized to endorse this employee\'s resignation.');
    }

    private function isEligibleSupervisor(Employee $applicant, Employee $candidate): bool
    {
        if ((int) $applicant->id === (int) $candidate->id) {
            return false;
        }

        $candidateUser = $candidate->staff_id
            ? User::query()->where('staff_id', $candidate->staff_id)->first()
            : null;
        if ($candidateUser !== null && $candidateUser->is_active && RoleAuthorization::isGlobalHrOrAdmin($candidateUser)) {
            return true;
        }

        return collect(app(\App\Services\EmployeeHierarchyService::class)->getSupervisorChain($applicant))
            ->contains(fn (Employee $supervisor) => (int) $supervisor->id === (int) $candidate->id);
    }

    /** @return array<int, array<int, string>> */
    private function findBlockingLoansBatch(array $employeeIds): array
    {
        if ($employeeIds === []) {
            return [];
        }

        $loans = EmployeeLoan::query()
            ->with('installments')
            ->whereIn('employee_id', $employeeIds)
            ->whereNotIn('status', ['paid', 'closed', 'rejected', 'cancelled'])
            ->get();

        $grouped = [];
        foreach ($loans as $loan) {
            $remaining = (float) $loan->remaining_balance;
            if ($remaining > 0.01) {
                $grouped[(int) $loan->employee_id][] = sprintf('%s (Balance: %.2f)', $loan->loan_number, $remaining);
            }
        }

        return $grouped;
    }

    /** @return array<int, string> */
    private function findBlockingLoans(int $employeeId): array
    {
        return $this->findBlockingLoansBatch([$employeeId])[$employeeId] ?? [];
    }

    private function notifyManagersAndHr(Employee $employee, string $title, string $message): void
    {
        if ($employee->manager_id) {
            $mgr = Employee::query()->find($employee->manager_id);
            $mgrUser = $mgr ? User::query()->where('staff_id', $mgr->staff_id)->first() : null;
            if ($mgrUser) {
                SystemNotification::create([
                    'type' => 'warning',
                    'category' => 'Offboarding',
                    'title' => $title,
                    'message' => $message,
                    'target_user_id' => $mgrUser->id,
                    'action_url' => '/offboarding',
                ]);
            }
        }

        SystemNotification::create([
            'type' => 'info',
            'category' => 'Offboarding',
            'title' => $title,
            'message' => $message,
            'target_user_role' => 'HR_STAFF',
            'action_url' => '/offboarding',
        ]);
    }

    private function present(OffboardingRequest $req, ?array $preloadedBlockingLoans = null): array
    {
        $blockingLoans = $preloadedBlockingLoans ?? $this->findBlockingLoans($req->employee_id);
        $clearances = array_merge([
            'it' => false,
            'facilities' => false,
            'finance' => false,
            'hr' => false,
        ], $req->clearances ?? []);

        return [
            'id' => $req->id,
            'employeeId' => (string) $req->employee_id,
            'employeeName' => $req->employee?->full_name ?? 'Staff Member',
            'staffId' => $req->employee?->staff_id ?? '',
            'departmentName' => $req->employee?->department?->name ?? '',
            'entityName' => $req->employee?->entity?->name ?? '',
            'resignationDate' => $req->resignation_date?->format('Y-m-d'),
            'proposedLastDay' => $req->proposed_last_day?->format('Y-m-d'),
            'noticePeriodDays' => (int) $req->notice_period_days,
            'noticeCompliant' => (bool) $req->notice_compliant,
            'reason' => $req->reason,
            'managerId' => $req->manager_id ? (string) $req->manager_id : null,
            'managerName' => $req->manager_name ?: ($req->employee?->supervisor?->full_name ?? ''),
            'managerEndorsed' => (bool) $req->manager_endorsed,
            'managerEndorsedAt' => $req->manager_endorsed_at?->toISOString(),
            'managerComments' => $req->manager_comments,
            'hrVerified' => (bool) $req->hr_verified,
            'hrVerifiedAt' => $req->hr_verified_at?->toISOString(),
            'contractNotes' => $req->contract_notes,
            'status' => $req->status,
            'exitInterview' => $req->exit_interview,
            'clearances' => $clearances,
            'clearanceNotes' => $req->clearance_notes ?? [],
            'blockingLoans' => $blockingLoans,
            'finalSettledAt' => $req->final_settled_at?->toISOString(),
            'settlementNotes' => $req->settlement_notes,
            'version' => (int) ($req->version ?? 1),
            'updatedAt' => $req->updated_at?->toISOString(),
        ];
    }
}
