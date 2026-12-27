<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\LeaveRequest as LeaveRecord;
use App\Repositories\EmployeeRepository;
use App\Repositories\LeaveRepository;
use App\Services\EmployeeProvisioningService;
use App\Services\LeaveWorkflowService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Manages leave requests, balances, categories, team calendar, and two-stage approval workflow.
 */
class LeaveController extends Controller
{
    public function __construct(
        private readonly LeaveRepository $leaves,
        private readonly EmployeeRepository $employees,
        private readonly LeaveWorkflowService $workflow,
    ) {}

    /**
     * List leave requests visible to the authenticated user based on Phase 1 hierarchy & role.
     *
     * GET /api/v1/leave-requests
     */
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::canonical($user->role) !== 'VIEWER', 403, 'You are not authorized to access leave requests.');

        $filters = $request->validate([
            'limit' => ['sometimes', 'integer', 'min:1', 'max:500'],
            'cursor' => ['sometimes', 'integer', 'min:1'],
            'status' => ['sometimes', 'string', Rule::in([
                'all', 'pending', 'manager_stage', 'hr_stage', 'approved', 'rejected',
                'Submitted', 'Pending', 'Pending Review', 'Approved', 'Rejected', 'Cancelled',
            ])],
            'search' => ['sometimes', 'nullable', 'string', 'max:120'],
        ]);
        $limit = (int) ($filters['limit'] ?? 200);
        $cursor = isset($filters['cursor']) ? (int) $filters['cursor'] : null;
        $statusFilter = $filters['status'] ?? null;
        $search = $filters['search'] ?? null;

        $selfEmp = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        if ($selfEmp !== null) {
            $user->refresh();
        }
        $allowedEmployeeIds = RoleAuthorization::visibleLeaveEmployeeIds($user);
        $viewerId = $selfEmp ? (int) $selfEmp->id : null;
        $rows = $this->leaves->listScopedRequests($allowedEmployeeIds, $limit + 1, $viewerId, $cursor, $statusFilter, $search);
        $hasMore = $rows->count() > $limit;
        $records = $hasMore ? $rows->slice(0, $limit)->values() : $rows;
        $nextCursor = $hasMore && $records->isNotEmpty() ? (int) $records->last()->id : null;
        $counts = $this->leaves->countScopedByBucket($allowedEmployeeIds, $viewerId, $search);

        return response()->json([
            'data' => $records->map(fn (LeaveRecord $record) => $this->present($record)),
            'meta' => [
                'limit' => $limit,
                'has_more' => $hasMore,
                'next_cursor' => $nextCursor,
                'counts' => $counts,
            ],
        ]);
    }

    /**
     * Retrieve leave history for a specific employee (strictly scoped by hierarchy/HR).
     *
     * GET /api/v1/employees/{employeeId}/leave-requests
     */
    public function forEmployee(Request $request, string $employeeId): JsonResponse
    {
        $employee = $this->employees->findById($employeeId) ?? abort(404, 'Employee not found.');
        $this->ensureCanViewEmployeeLeave($request, $employee);

        $records = LeaveRecord::query()
            ->with(['employee.supervisor'])
            ->where('employee_id', $employee->id)
            ->latest('applied_date')
            ->get();

        return response()->json([
            'data' => $records->map(fn (LeaveRecord $record) => $this->present($record)),
        ]);
    }

    /**
     * Submit a new leave application.
     *
     * POST /api/v1/leave-requests
     */
    public function store(Request $request): JsonResponse
    {
        $empId = $request->input('employeeId');
        $resolvedEmp = null;
        if ($empId === null || $empId === '') {
            $staffId = $request->input('employeeStaffId') ?? $request->user()->staff_id;
            $resolvedEmp = $staffId
                ? Employee::query()->where('staff_id', $staffId)->first()
                : Employee::query()->whereRaw('LOWER(email) = ?', [strtolower((string) $request->user()->email)])->first();
            if ($resolvedEmp === null && ! RoleAuthorization::isGlobalHrOrAdmin($request->user())) {
                $resolvedEmp = EmployeeProvisioningService::ensureForEmployeeUserIfMissing($request->user());
            }
            if ($resolvedEmp) {
                $request->merge(['employeeId' => $resolvedEmp->id]);
            }
        } elseif (! is_numeric($empId)) {
            $resolvedEmp = Employee::query()->where('staff_id', (string) $empId)->first();
            if ($resolvedEmp === null && ! RoleAuthorization::isGlobalHrOrAdmin($request->user())) {
                $resolvedEmp = RoleAuthorization::resolveEmployee($request->user())
                    ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($request->user());
            }
            if ($resolvedEmp) {
                $request->merge(['employeeId' => $resolvedEmp->id]);
            }
        } else {
            $resolvedEmp = Employee::query()->find($empId);
            if (
                $resolvedEmp === null
                && ! RoleAuthorization::isGlobalHrOrAdmin($request->user())
                && ((string) $empId === (string) $request->user()->id || RoleAuthorization::resolveEmployee($request->user()) === null)
            ) {
                $resolvedEmp = RoleAuthorization::resolveEmployee($request->user())
                    ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($request->user());
                if ($resolvedEmp !== null) {
                    $request->merge(['employeeId' => $resolvedEmp->id]);
                }
            }
        }

        if ($resolvedEmp) {
            $resolvedEmp->loadMissing(['entity', 'department']);
            if (! $request->filled('employeeStaffId')) {
                $request->merge(['employeeStaffId' => $resolvedEmp->staff_id]);
            }
            if (! $request->filled('employeeName')) {
                $request->merge(['employeeName' => $resolvedEmp->full_name]);
            }
            if (! $request->filled('entityName')) {
                $request->merge(['entityName' => $resolvedEmp->entity?->name ?? 'Citadel']);
            }
            if (! $request->filled('departmentName')) {
                $request->merge(['departmentName' => $resolvedEmp->department?->name ?? 'General Operations']);
            }
        }

        if ($resolvedEmp && $request->filled('managerId') && (string) $request->input('managerId') === (string) $resolvedEmp->id) {
            throw ValidationException::withMessages([
                'managerId' => ['An employee cannot select themselves as the reviewing manager.'],
            ]);
        }

        $allowedTypes = array_values(array_unique(array_merge(
            ['Annual Leave', 'Sick Leave', 'Maternity Leave', 'Paternity Leave', 'Exam Leave', 'Compassionate Leave', 'Casual Leave'],
            LeaveCategory::query()->where('is_active', true)->pluck('name')->all()
        )));

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
            'employeeStaffId' => ['sometimes', 'nullable', 'string', 'max:50'],
            'employeeName' => ['sometimes', 'nullable', 'string', 'max:180'],
            'entityName' => ['sometimes', 'nullable', 'string', 'max:180'],
            'departmentName' => ['sometimes', 'nullable', 'string', 'max:180'],
            'leaveType' => ['required', Rule::in($allowedTypes)],
            'startDate' => ['required', 'date_format:Y-m-d'],
            'endDate' => ['required', 'date_format:Y-m-d', 'after_or_equal:startDate'],
            'totalDays' => ['sometimes', 'integer', 'min:1', 'max:366'],
            'reason' => ['required', 'string', 'max:3000'],
            'relievingStaffId' => ['nullable', 'string', 'max:50'],
            'relievingStaffName' => ['nullable', 'string', 'max:180'],
            'handoverColleague' => ['nullable', 'string', 'max:180'],
            'managerName' => ['nullable', 'string', 'max:180'],
        ]);

        if (! isset($data['totalDays'])) {
            $data['totalDays'] = (int) Carbon::parse($data['startDate'])->diffInDays(Carbon::parse($data['endDate'])) + 1;
        }
        $data['employeeStaffId'] = $data['employeeStaffId'] ?: ($resolvedEmp?->staff_id ?? '');
        $data['employeeName'] = $data['employeeName'] ?: ($resolvedEmp?->full_name ?? $request->user()->name);
        $data['entityName'] = $data['entityName'] ?: ($resolvedEmp?->entity?->name ?? 'Citadel');
        $data['departmentName'] = $data['departmentName'] ?: ($resolvedEmp?->department?->name ?? 'General Operations');

        $record = $this->workflow->submit($request, $data);

        return response()->json(['data' => $this->present($record)], 201);
    }

    /**
     * Advance two-stage approval (Manager -> HR), reject, or cancel a leave request.
     *
     * PATCH /api/v1/leave-requests/{leaveRequest}/status
     */
    public function updateStatus(Request $request, LeaveRecord $leaveRequest): JsonResponse
    {
        $data = $request->validate([
            'status' => ['required', Rule::in(['Approved', 'Rejected', 'Cancelled', 'Requires Correction'])],
            'comments' => ['nullable', 'string', 'max:2000'],
        ]);

        $updated = $this->workflow->transition($request, $leaveRequest, $data['status'], $data['comments'] ?? null);

        return response()->json(['data' => $this->present($updated)]);
    }

    /**
     * Edit and resubmit a leave request that was returned with 'Requires Correction'.
     *
     * PATCH /api/v1/leave-requests/{leaveRequest}
     */
    public function resubmit(Request $request, LeaveRecord $leaveRequest): JsonResponse
    {
        $allowedTypes = array_values(array_unique(array_merge(
            ['Annual Leave', 'Sick Leave', 'Maternity Leave', 'Paternity Leave', 'Exam Leave', 'Compassionate Leave', 'Casual Leave'],
            LeaveCategory::query()->where('is_active', true)->pluck('name')->all()
        )));

        $data = $request->validate([
            'leaveType' => ['sometimes', Rule::in($allowedTypes)],
            'startDate' => ['sometimes', 'date_format:Y-m-d'],
            'endDate' => ['sometimes', 'date_format:Y-m-d'],
            'totalDays' => ['sometimes', 'integer', 'min:1', 'max:366'],
            'reason' => ['sometimes', 'string', 'max:3000'],
            'relievingStaffId' => ['nullable', 'string', 'max:50'],
            'relievingStaffName' => ['nullable', 'string', 'max:180'],
            'handoverColleague' => ['nullable', 'string', 'max:180'],
        ]);

        $updated = $this->workflow->resubmit($request, $leaveRequest, $data);

        return response()->json(['data' => $this->present($updated)]);
    }

    /**
     * Retrieve team leave calendar entries for Managers (reporting team only) and HR (all staff).
     *
     * GET /api/v1/leave/team-calendar
     */
    public function teamCalendar(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($user) || RoleAuthorization::isSupervisor($user),
            403,
            'Only managers and HR can access the team leave calendar.'
        );

        $data = $request->validate([
            'startDate' => ['nullable', 'date_format:Y-m-d'],
            'endDate' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:startDate'],
        ]);

        $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user);
        $records = $this->leaves->listCalendarLeaves(
            $allowedIds,
            $data['startDate'] ?? null,
            $data['endDate'] ?? null
        );

        return response()->json([
            'data' => $records->map(fn (LeaveRecord $record) => [
                'id' => $record->id,
                'employeeId' => $record->employee_id,
                'employeeStaffId' => $record->employee_staff_id,
                'employeeName' => $record->employee_name,
                'departmentName' => $record->department_name,
                'entityName' => $record->entity_name,
                'leaveType' => $record->leave_type,
                'startDate' => $record->start_date->format('Y-m-d'),
                'endDate' => $record->end_date->format('Y-m-d'),
                'totalDays' => $record->total_days,
                'status' => $record->status,
                'approvalStage' => $record->approval_stage,
            ]),
        ]);
    }

    /**
     * Allocate or adjust leave entitlement for an employee (HR/Admin only).
     *
     * POST /api/v1/leave/entitlements
     */
    public function storeEntitlement(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'You are not authorized to assign leave entitlements.');

        $data = $request->validate([
            'employeeId' => ['required', 'exists:employees,id'],
            'leaveCategoryId' => ['required', 'exists:leave_categories,id'],
            'year' => ['required', 'integer', 'min:2020', 'max:2050'],
            'totalDays' => ['required', 'numeric', 'min:0', 'max:366'],
        ]);

        $balance = DB::transaction(function () use ($request, $data) {
            Employee::query()->lockForUpdate()->findOrFail($data['employeeId']);
            $balance = EmployeeLeaveBalance::query()
                ->where('employee_id', $data['employeeId'])
                ->where('leave_category_id', $data['leaveCategoryId'])
                ->where('year', $data['year'])
                ->lockForUpdate()
                ->first();

            if ($balance === null) {
                $balance = new EmployeeLeaveBalance([
                    'employee_id' => $data['employeeId'],
                    'leave_category_id' => $data['leaveCategoryId'],
                    'year' => $data['year'],
                ]);
            }

            $balance->total_days = (float) $data['totalDays'];
            $balance->used_days = $balance->used_days ?? 0;
            $balance->pending_days = $balance->pending_days ?? 0;
            $balance->remaining_days = max(0, $balance->total_days - $balance->used_days - $balance->pending_days);
            $balance->save();

            AuditLogger::record($request, 'Leave Management', 'Assigned leave entitlement', (string) $balance->id, "Employee {$data['employeeId']} Category {$data['leaveCategoryId']}", null, (string) $data['totalDays']);
            RealtimeEventService::publish('leave_balances', 'UPDATE', $data['employeeId'], ['employeeId' => $data['employeeId']], (int) $request->user()->id);

            return $balance->load(['category', 'employee:id,staff_id,full_name']);
        });

        return response()->json(['data' => $balance], 201);
    }

    /**
     * List active statutory and organizational leave categories and policies.
     *
     * GET /api/v1/leave/categories
     */
    public function categories(): JsonResponse
    {
        $categories = LeaveCategory::query()
            ->where('is_active', true)
            ->with(['policies' => fn ($q) => $q->where('is_active', true)])
            ->orderBy('name')
            ->get()
            ->map(fn (LeaveCategory $cat) => $this->presentCategory($cat));

        return response()->json(['data' => $categories]);
    }

    public function storeCategory(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can create leave types.');

        $input = $this->normalizeCategoryInput($request);
        $request->replace($input);

        $data = $request->validate([
            'name' => ['required', 'string', 'max:120', Rule::unique('leave_categories', 'name')->where(fn ($q) => $q->where('is_active', true))],
            'code' => ['sometimes', 'nullable', 'string', 'max:20'],
            'is_paid' => ['sometimes', 'boolean'],
            'annual_quota' => ['nullable', 'integer', 'min:0', 'max:366'],
            'encashable' => ['required', 'boolean'],
            'carry_forward_limit' => ['nullable', 'integer', 'min:0', 'max:366'],
            'description' => ['sometimes', 'nullable', 'string', 'max:500'],
        ]);

        $category = DB::transaction(function () use ($request, $data): LeaveCategory {
            $code = trim((string) ($data['code'] ?? ''));
            if ($code === '') {
                $words = preg_split('/\s+/', strtoupper(trim($data['name']))) ?: [];
                $code = substr(implode('', array_map(fn ($w) => substr($w, 0, 1), $words)) ?: 'LV', 0, 10);
            }
            $isPaid = array_key_exists('is_paid', $data) ? (bool) $data['is_paid'] : (bool) $data['encashable'];
            $quota = array_key_exists('annual_quota', $data) && $data['annual_quota'] !== null ? (int) $data['annual_quota'] : null;
            $carry = array_key_exists('carry_forward_limit', $data) && $data['carry_forward_limit'] !== null ? (int) $data['carry_forward_limit'] : 0;

            $category = LeaveCategory::query()->where('name', trim($data['name']))->first();
            if ($category) {
                $category->update([
                    'code' => $code,
                    'is_paid' => $isPaid,
                    'annual_quota' => $quota,
                    'encashable' => (bool) $data['encashable'],
                    'carry_forward_limit' => $carry,
                    'description' => $data['description'] ?? $category->description,
                    'is_active' => true,
                ]);
            } else {
                $category = LeaveCategory::create([
                    'name' => trim($data['name']),
                    'code' => $code,
                    'is_paid' => $isPaid,
                    'annual_quota' => $quota,
                    'encashable' => (bool) $data['encashable'],
                    'carry_forward_limit' => $carry,
                    'description' => $data['description'] ?? null,
                    'is_active' => true,
                ]);
            }

            $year = (int) date('Y');
            LeavePolicy::updateOrCreate(
                ['leave_category_id' => $category->id, 'effective_year' => $year],
                [
                    'name' => "Standard {$category->name} {$year}",
                    'days_allowed' => $quota ?? 0,
                    'carry_forward_days' => $carry,
                    'is_active' => true,
                ]
            );

            AuditLogger::record($request, 'Leave Management', 'Created leave type', (string) $category->id, $category->name, null, 'Quota '.($quota ?? 0).'d');
            RealtimeEventService::publish('leave_categories', 'INSERT', $category->id, ['name' => $category->name], (int) $request->user()->id);

            return $category->load(['policies' => fn ($q) => $q->where('is_active', true)]);
        });

        return response()->json(['data' => $this->presentCategory($category)], 201);
    }

    public function updateCategory(Request $request, LeaveCategory $leaveCategory): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can update leave types.');

        $input = $this->normalizeCategoryInput($request);
        $request->replace($input);

        $data = $request->validate([
            'name' => ['sometimes', 'string', 'max:120', Rule::unique('leave_categories', 'name')->ignore($leaveCategory->id)->where(fn ($q) => $q->where('is_active', true))],
            'code' => ['sometimes', 'nullable', 'string', 'max:20'],
            'is_paid' => ['sometimes', 'boolean'],
            'annual_quota' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:366'],
            'encashable' => ['sometimes', 'boolean'],
            'carry_forward_limit' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:366'],
            'description' => ['sometimes', 'nullable', 'string', 'max:500'],
        ]);

        $updated = DB::transaction(function () use ($request, $leaveCategory, $data): LeaveCategory {
            $locked = LeaveCategory::query()->lockForUpdate()->findOrFail($leaveCategory->id);
            $encashable = array_key_exists('encashable', $data) ? (bool) $data['encashable'] : (bool) ($locked->encashable ?? $locked->is_paid);
            $isPaid = array_key_exists('is_paid', $data)
                ? (bool) $data['is_paid']
                : (array_key_exists('encashable', $data) ? $encashable : (bool) $locked->is_paid);
            $quota = array_key_exists('annual_quota', $data)
                ? ($data['annual_quota'] !== null ? (int) $data['annual_quota'] : null)
                : $locked->annual_quota;
            $policyDays = $quota ?? ($locked->policies()->where('is_active', true)->orderByDesc('effective_year')->value('days_allowed') ?? 0);
            $carry = array_key_exists('carry_forward_limit', $data) && $data['carry_forward_limit'] !== null
                ? (int) $data['carry_forward_limit']
                : (int) ($locked->carry_forward_limit ?? 0);

            $locked->update([
                'name' => isset($data['name']) ? trim($data['name']) : $locked->name,
                'code' => array_key_exists('code', $data) && $data['code'] !== null ? trim($data['code']) : $locked->code,
                'is_paid' => $isPaid,
                'annual_quota' => $quota,
                'encashable' => $encashable,
                'carry_forward_limit' => $carry,
                'description' => array_key_exists('description', $data) ? $data['description'] : $locked->description,
            ]);

            $year = (int) date('Y');
            LeavePolicy::updateOrCreate(
                ['leave_category_id' => $locked->id, 'effective_year' => $year],
                [
                    'name' => "Standard {$locked->name} {$year}",
                    'days_allowed' => (int) $policyDays,
                    'carry_forward_days' => $carry,
                    'is_active' => true,
                ]
            );

            // Propagate updated quota to existing current & future year employee balances for this category
            if (array_key_exists('annual_quota', $data) && $quota !== null) {
                $existingBalances = EmployeeLeaveBalance::query()
                    ->where('leave_category_id', $locked->id)
                    ->where('year', '>=', $year)
                    ->lockForUpdate()
                    ->get();

                foreach ($existingBalances as $bal) {
                    $bal->total_days = $quota;
                    $bal->remaining_days = max(0, (float) $quota - (float) $bal->used_days - (float) $bal->pending_days);
                    $bal->save();
                }

                RealtimeEventService::publish('leave_balances', 'UPDATE', $locked->id, ['leaveCategoryId' => $locked->id], (int) $request->user()->id);
            }

            AuditLogger::record($request, 'Leave Management', 'Updated leave type', (string) $locked->id, $locked->name);
            RealtimeEventService::publish('leave_categories', 'UPDATE', $locked->id, ['name' => $locked->name], (int) $request->user()->id);

            return $locked->load(['policies' => fn ($q) => $q->where('is_active', true)]);
        });

        return response()->json(['data' => $this->presentCategory($updated)]);
    }

    public function destroyCategory(Request $request, LeaveCategory $leaveCategory): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can delete leave types.');

        DB::transaction(function () use ($request, $leaveCategory): void {
            $locked = LeaveCategory::query()->lockForUpdate()->findOrFail($leaveCategory->id);
            $locked->update(['is_active' => false]);
            LeavePolicy::query()->where('leave_category_id', $locked->id)->update(['is_active' => false]);

            AuditLogger::record($request, 'Leave Management', 'Deactivated leave type', (string) $locked->id, $locked->name);
            RealtimeEventService::publish('leave_categories', 'DELETE', $locked->id, ['name' => $locked->name], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Leave type deleted successfully.']);
    }

    /**
     * Retrieve accrued, used, and remaining leave balances within caller's scope.
     *
     * GET /api/v1/leave/balances
     * GET /api/v1/employees/{employeeId}/leave-balances
     */
    public function balances(Request $request, ?string $employeeId = null): JsonResponse
    {
        $user = $request->user();
        abort_unless(RoleAuthorization::canonical($user->role) !== 'VIEWER', 403, 'You are not authorized to access leave balances.');

        $selfEmp = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        if ($selfEmp !== null) {
            $user->refresh();
        }

        $query = EmployeeLeaveBalance::query()->with(['category', 'employee:id,staff_id,full_name']);

        if ($employeeId !== null) {
            $employee = $this->employees->findById($employeeId);
            if ($employee === null && $selfEmp !== null && ! RoleAuthorization::isGlobalHrOrAdmin($user) && (string) $employeeId === (string) $user->id) {
                $employee = $selfEmp;
            }
            if ($employee === null) {
                abort(404, 'Employee not found.');
            }
            $this->ensureCanViewEmployeeLeave($request, $employee);

            return response()->json(['data' => $query->where('employee_id', $employee->id)->get()]);
        }

        $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($user);
        if ($allowedIds !== null) {
            if ($allowedIds === []) {
                return response()->json(['data' => []]);
            }
            $query->whereIn('employee_id', $allowedIds);
        }

        return response()->json(['data' => $query->get()]);
    }

    private function ensureCanViewEmployeeLeave(Request $request, Employee $employee): void
    {
        $allowedIds = RoleAuthorization::visibleLeaveEmployeeIds($request->user());
        $allowed = $allowedIds === null || in_array((int) $employee->id, $allowedIds, true);
        abort_unless($allowed, 403, 'You are not authorized to access this employee record.');
    }

    private function normalizeCategoryInput(Request $request): array
    {
        $input = $request->all();
        if (array_key_exists('annualQuota', $input) && ! array_key_exists('annual_quota', $input)) {
            $input['annual_quota'] = $input['annualQuota'];
        }
        if (array_key_exists('carryForwardLimit', $input) && ! array_key_exists('carry_forward_limit', $input)) {
            $input['carry_forward_limit'] = $input['carryForwardLimit'];
        }
        if (array_key_exists('isPaid', $input) && ! array_key_exists('is_paid', $input)) {
            $input['is_paid'] = $input['isPaid'];
        }
        if (array_key_exists('isPaid', $input) && ! array_key_exists('encashable', $input)) {
            $input['encashable'] = $input['isPaid'];
        }

        return $input;
    }

    private function presentCategory(LeaveCategory $category): array
    {
        $activePolicy = $category->policies->first();
        $annualQuota = (int) ($category->annual_quota ?? ($activePolicy?->days_allowed ?? 0));
        $carryForward = (int) ($category->carry_forward_limit ?? ($activePolicy?->carry_forward_days ?? 0));

        return [
            'id' => $category->id,
            'name' => $category->name,
            'code' => $category->code,
            'is_paid' => (bool) $category->is_paid,
            'isPaid' => (bool) $category->is_paid,
            'annualQuota' => $annualQuota,
            'annual_quota' => $annualQuota,
            'encashable' => (bool) ($category->encashable ?? $category->is_paid),
            'carryForwardLimit' => $carryForward,
            'carry_forward_limit' => $carryForward,
            'description' => $category->description,
            'is_active' => (bool) $category->is_active,
            'policies' => $category->policies,
        ];
    }

    private function present(LeaveRecord $record): array
    {
        $record->loadMissing(['employee.supervisor']);
        $supervisorName = $record->manager_name ?? $record->employee?->supervisor?->full_name ?? $record->employee?->manager_name;
        $supervisorId = $record->manager_id ?? ($record->employee?->manager_id ? (string) $record->employee->manager_id : null);

        return [
            'id' => $record->id,
            'employeeId' => $record->employee_id,
            'employeeStaffId' => $record->employee_staff_id,
            'employeeName' => $record->employee_name,
            'entityName' => $record->entity_name,
            'departmentName' => $record->department_name,
            'leaveType' => $record->leave_type,
            'startDate' => $record->start_date->format('Y-m-d'),
            'endDate' => $record->end_date->format('Y-m-d'),
            'totalDays' => $record->total_days,
            'reason' => $record->reason,
            'relievingStaffId' => $record->relieving_staff_id,
            'relievingStaffName' => $record->relieving_staff_name,
            'handoverColleague' => $record->handover_colleague,
            'managerId' => $supervisorId,
            'managerName' => $supervisorName,
            'status' => $record->status,
            'approvalStage' => $record->approval_stage,
            'stoppedAtStage' => $record->stopped_at_stage,
            'managerActorName' => $record->manager_actor_name,
            'managerActedAt' => $record->manager_acted_at?->toISOString(),
            'hrActorName' => $record->hr_actor_name,
            'hrActedAt' => $record->hr_acted_at?->toISOString(),
            'appliedDate' => $record->applied_date->toISOString(),
            'approverComments' => $record->approver_comments,
            'approvalHistory' => $record->approval_history ?? [],
        ];
    }
}
