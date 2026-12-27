<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\Entity;
use App\Models\LeavePolicy;
use App\Models\LeaveRequest;
use App\Models\SystemNotification;
use App\Models\User;
use App\Repositories\EmployeeRepository;
use App\Repositories\OrganizationRepository;
use App\Services\EmployeeHierarchyService;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Manages employee master directory records, supervisor hierarchy, and organizational placement.
 */
class EmployeeController extends Controller
{
    public function __construct(
        private readonly EmployeeRepository $employees,
        private readonly OrganizationRepository $organizations,
        private readonly EmployeeHierarchyService $hierarchy,
    ) {}

    /**
     * List employees matching optional filters within caller's organizational/hierarchy scope.
     *
     * GET /api/v1/employees
     */
    public function index(Request $request): JsonResponse
    {
        $query = $this->scopedQuery($request->user())
            ->with(['entity', 'department', 'supervisor', 'shift'])
            ->withCount('directReports');

        $entityFilter = $request->filled('entityId')
            ? $request->string('entityId')->toString()
            : ($request->filled('entity_id') ? $request->string('entity_id')->toString() : null);
        $departmentFilter = $request->filled('departmentId')
            ? $request->input('departmentId')
            : ($request->filled('department_id') ? $request->input('department_id') : null);

        $this->employees->applyDirectoryFilters(
            $query,
            $entityFilter,
            $departmentFilter,
            $request->filled('search') ? $request->string('search')->toString() : null
        );

        return response()->json([
            'data' => $query->orderBy('full_name')->limit(500)->get()->map(
                fn (Employee $employee) => $this->present($employee, $request)
            ),
        ]);
    }

    /**
     * Retrieve single employee profile, organizational relationships, and hierarchy counts.
     *
     * GET /api/v1/employees/{employee}
     */
    public function show(Request $request, Employee $employee): JsonResponse
    {
        abort_unless($this->scopedQuery($request->user())->whereKey($employee->id)->exists(), 404);

        $employee->load(['entity', 'department', 'supervisor', 'shift'])->loadCount('directReports');

        return response()->json(['data' => $this->present($employee, $request)]);
    }

    /**
     * Public-within-organization Staff Directory listing non-sensitive work contact
     * and organizational placement fields across all Citadel entities.
     *
     * Strictly excludes payroll, bank, pension/HMO, home address, DOB, and emergency PII.
     *
     * GET /api/v1/directory
     */
    public function directory(Request $request): JsonResponse
    {
        if ($request->user()) {
            EmployeeProvisioningService::ensureForEmployeeUserIfMissing($request->user());
        }

        $query = Employee::query()
            ->where(function (Builder $q) {
                $q->whereNull('status')->orWhereNotIn('status', ['Terminated', 'Exited']);
            })
            ->with(['entity', 'department', 'supervisor'])
            ->withCount('directReports');

        $entityFilter = $request->filled('entityId')
            ? $request->string('entityId')->toString()
            : ($request->filled('entity_id') ? $request->string('entity_id')->toString() : null);
        $departmentFilter = $request->filled('departmentId')
            ? $request->input('departmentId')
            : ($request->filled('department_id') ? $request->input('department_id') : null);

        $this->employees->applyDirectoryFilters(
            $query,
            $entityFilter,
            $departmentFilter,
            $request->filled('search') ? $request->string('search')->toString() : null
        );

        return response()->json([
            'data' => $query->orderBy('full_name')->limit(500)->get()->map(
                fn (Employee $employee) => $this->presentPublicDirectoryEntry($employee)
            ),
        ]);
    }

    /**
     * Public reporting hierarchy (upward supervisor chain & downward direct reports)
     * for any active colleague in the Staff Directory.
     *
     * GET /api/v1/directory/{employee}/hierarchy
     */
    public function directoryHierarchy(Request $request, Employee $employee): JsonResponse
    {
        abort_if(in_array((string) $employee->status, ['Terminated', 'Exited'], true), 404);

        $employee->load(['entity', 'department', 'supervisor']);
        $supervisorChain = $this->hierarchy->getSupervisorChain($employee);
        $directReports = $this->hierarchy->getDirectReports($employee)
            ->reject(fn (Employee $rep) => in_array((string) $rep->status, ['Terminated', 'Exited'], true));

        return response()->json([
            'data' => [
                'employee' => $this->presentDirectorySummary($employee),
                'supervisorChain' => array_map(fn (Employee $sup) => $this->presentDirectorySummary($sup), $supervisorChain),
                'directReports' => $directReports->map(fn (Employee $rep) => $this->presentDirectorySummary($rep))->values(),
            ],
        ]);
    }

    /**
     * Retrieve an employee's upward supervisor chain and downward direct reports.
     *
     * GET /api/v1/employees/{employee}/hierarchy
     */
    public function hierarchy(Request $request, Employee $employee): JsonResponse
    {
        abort_unless($this->scopedQuery($request->user())->whereKey($employee->id)->exists(), 404);

        $employee->load(['entity', 'department', 'supervisor']);
        $supervisorChain = $this->hierarchy->getSupervisorChain($employee);
        $directReports = $this->hierarchy->getDirectReports($employee);

        return response()->json([
            'data' => [
                'employee' => $this->presentDirectorySummary($employee),
                'supervisorChain' => array_map(fn (Employee $sup) => $this->presentDirectorySummary($sup), $supervisorChain),
                'directReports' => $directReports->map(fn (Employee $rep) => $this->presentDirectorySummary($rep))->values(),
            ],
        ]);
    }

    /**
     * Create an employee master record within caller's organizational scope.
     *
     * POST /api/v1/employees
     */
    public function store(Request $request): JsonResponse
    {
        $this->authorizeRole($request);
        $data = $this->validated($request);

        abort_unless(RoleAuthorization::canManageEmployeeScope(
            $request->user(),
            $data['entityId'],
            (int) $data['departmentId'],
        ), 403, 'You are not authorized to create an employee in this organization scope.');

        $employee = DB::transaction(function () use ($request, $data) {
            if (array_key_exists('managerId', $data) && $data['managerId'] !== null) {
                Employee::query()->lockForUpdate()->findOrFail((int) $data['managerId']);
                $this->hierarchy->assertNoCycle(null, (int) $data['managerId']);
            }
            $employee = Employee::create($this->toDatabase($data));
            $this->seedDefaultLeaveBalances($employee);
            AuditLogger::record($request, 'Employee Records', 'Created employee', $employee->id, $employee->full_name, null, 'Created');
            RealtimeEventService::publish('employees', 'INSERT', $employee->id, ['staffId' => $employee->staff_id], (int) $request->user()->id);

            return $employee;
        });

        $employee->load(['entity', 'department', 'supervisor', 'shift'])->loadCount('directReports');

        return response()->json(['data' => $this->present($employee, $request)], 201);
    }

    /**
     * Update employee details, department/entity placement, or supervisor.
     *
     * PATCH /api/v1/employees/{employee}
     */
    public function update(Request $request, Employee $employee): JsonResponse
    {
        $this->authorizeRole($request);
        abort_unless(RoleAuthorization::canManageEmployee($request->user(), $employee), 403, 'You are not authorized to update this employee.');
        $data = $this->validated($request, $employee);

        abort_unless(RoleAuthorization::canManageEmployeeScope(
            $request->user(),
            $data['entityId'] ?? $employee->entity_id,
            (int) ($data['departmentId'] ?? $employee->department_id),
        ), 403, 'You are not authorized to move an employee outside your organization scope.');

        DB::transaction(function () use ($request, $employee, $data): void {
            $lockedEmployee = Employee::query()->lockForUpdate()->findOrFail($employee->id);
            if (array_key_exists('managerId', $data)) {
                $lockedManagerId = $data['managerId'] !== null ? (int) $data['managerId'] : null;
                if ($lockedManagerId !== null) {
                    Employee::query()->lockForUpdate()->find($lockedManagerId);
                }
                $this->hierarchy->assertNoCycle($lockedEmployee->id, $lockedManagerId);
            }
            $previousStaffId = $lockedEmployee->staff_id;
            $previousName = $lockedEmployee->full_name;
            $previousManagerId = $lockedEmployee->manager_id;
            $lockedEmployee->update($this->toDatabase($data));

            if ($lockedEmployee->full_name !== $previousName) {
                Employee::query()
                    ->where('manager_id', (string) $lockedEmployee->id)
                    ->update(['manager_name' => $lockedEmployee->full_name]);

                LeaveRequest::query()
                    ->where('manager_id', (string) $lockedEmployee->id)
                    ->whereIn('status', ['Pending', 'Submitted', 'Pending Review'])
                    ->update(['manager_name' => $lockedEmployee->full_name]);
            }

            if ((string) $lockedEmployee->manager_id !== (string) $previousManagerId) {
                $newManagerId = $lockedEmployee->manager_id ? (string) $lockedEmployee->manager_id : null;
                $newManagerName = $lockedEmployee->manager_name;
                $openStageOneRequests = LeaveRequest::query()
                    ->where('employee_id', $lockedEmployee->id)
                    ->whereIn('approval_stage', ['MANAGER', 'LINE_MANAGER', 'DEPARTMENT_HEAD'])
                    ->whereIn('status', ['Pending', 'Submitted'])
                    ->lockForUpdate()
                    ->get();

                if ($openStageOneRequests->isNotEmpty()) {
                    $now = now()->toISOString();
                    foreach ($openStageOneRequests as $openRequest) {
                        $history = $openRequest->approval_history ?? [];
                        if ($newManagerId === null) {
                            $history[] = [
                                'actor' => $request->user()->name,
                                'actorId' => $request->user()->id,
                                'role' => $request->user()->role,
                                'stage' => 'MANAGER',
                                'decision' => 'Escalated to HR',
                                'status' => 'Pending Review',
                                'comments' => 'Direct supervisor cleared; open Stage 1 leave request escalated directly to HR (Stage 2).',
                                'timestamp' => $now,
                            ];
                            $openRequest->update([
                                'manager_id' => null,
                                'manager_name' => null,
                                'approval_stage' => 'HR',
                                'status' => 'Pending Review',
                                'approval_history' => $history,
                            ]);
                        } else {
                            $history[] = [
                                'actor' => $request->user()->name,
                                'actorId' => $request->user()->id,
                                'role' => $request->user()->role,
                                'stage' => 'MANAGER',
                                'decision' => 'Reassigned',
                                'status' => $openRequest->status,
                                'comments' => "Direct supervisor updated to {$newManagerName}; Stage 1 approval re-targeted.",
                                'timestamp' => $now,
                            ];
                            $openRequest->update([
                                'manager_id' => $newManagerId,
                                'manager_name' => $newManagerName,
                                'approval_history' => $history,
                            ]);
                        }
                    }

                    if ($newManagerId === null) {
                        $hrUsers = User::query()
                            ->where('is_active', true)
                            ->whereIn('role', ['HR_STAFF', 'HR', 'HR_MANAGER', 'PCCM_SUPER_ADMIN', 'ADMIN', 'SYSTEM_ADMIN', 'SYSADMIN', 'SUPER_ADMIN'])
                            ->get();
                        foreach ($hrUsers as $hrUser) {
                            SystemNotification::create([
                                'type' => 'Leave',
                                'category' => 'Leave',
                                'title' => 'Leave Request Escalated to HR',
                                'message' => "{$lockedEmployee->full_name}'s supervisor was cleared; {$openStageOneRequests->count()} open leave request(s) now await HR approval.",
                                'target_user_id' => $hrUser->id,
                                'action_url' => '#leave',
                            ]);
                        }
                        RealtimeEventService::publish('notifications', 'INSERT', null, [], (int) $request->user()->id);
                    }
                }

                RealtimeEventService::publish('leave_requests', 'UPDATE', $lockedEmployee->id, ['managerUpdated' => true], (int) $request->user()->id);
            }

            $this->syncUserAccounts($lockedEmployee, $previousStaffId);
            AuditLogger::record($request, 'Employee Records', 'Updated employee', $lockedEmployee->id, $lockedEmployee->full_name, null, 'Updated');
            RealtimeEventService::publish('employees', 'UPDATE', $lockedEmployee->id, ['staffId' => $lockedEmployee->staff_id], (int) $request->user()->id);
        });

        $fresh = $employee->fresh(['entity', 'department', 'supervisor'])->loadCount('directReports');

        return response()->json(['data' => $this->present($fresh, $request)]);
    }

    /**
     * Upload and persist an employee's profile avatar image (PNG, JPG, WebP, max 2MB).
     * Accessible to HR/Admin/Managers within scope OR the employee themselves.
     *
     * POST /api/v1/employees/{employee}/avatar
     */
    public function uploadAvatar(Request $request, Employee $employee): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only accounts cannot upload profile photos.');

        $resolvedSelf = RoleAuthorization::resolveEmployee($user);
        $isSelf = ($resolvedSelf !== null && (int) $resolvedSelf->id === (int) $employee->id)
            || (! empty($user->staff_id) && strcasecmp((string) $user->staff_id, (string) $employee->staff_id) === 0)
            || (! empty($user->email) && ! empty($employee->email) && strcasecmp((string) $user->email, (string) $employee->email) === 0);

        $canManage = RoleAuthorization::canManageEmployeeRecords($user)
            && RoleAuthorization::canManageEmployee($user, $employee);

        abort_unless($isSelf || $canManage, 403, 'You are not authorized to upload a profile photo for this employee.');

        $request->validate([
            'file' => ['required', 'file', 'image', 'mimes:jpg,jpeg,png,webp', 'max:2048'],
        ]);

        $file = $request->file('file');
        $ext = strtolower($file->getClientOriginalExtension() ?: $file->extension() ?: 'jpg');
        $filename = sprintf('emp-%d-%s.%s', $employee->id, Str::random(12), $ext);
        $storedPath = Storage::disk('public')->putFileAs('avatars', $file, $filename);
        abort_unless(is_string($storedPath) && $storedPath !== '', 500, 'Unable to store profile photo.');

        $baseUrl = rtrim((string) config('app.url'), '/');
        $url = ($baseUrl !== '' ? $baseUrl : '').'/storage/'.ltrim($storedPath, '/');

        $employee->update(['profile_photo' => $url]);
        AuditLogger::record($request, 'Employee Records', 'Uploaded profile photo', (string) $employee->id, $employee->full_name, null, $url);
        RealtimeEventService::publish('employees', 'UPDATE', $employee->id, ['profilePhoto' => $url], (int) $user->id);

        return response()->json([
            'data' => [
                'url' => $url,
                'profilePhoto' => $url,
            ],
        ], 201);
    }

    /**
     * Mark an employee record as Inactive and disable linked system login accounts.
     *
     * DELETE /api/v1/employees/{employee}
     */
    public function destroy(Request $request, Employee $employee): JsonResponse
    {
        $this->authorizeRole($request);
        abort_unless(RoleAuthorization::canManageEmployee($request->user(), $employee), 403, 'You are not authorized to deactivate this employee.');
        DB::transaction(function () use ($request, $employee): void {
            $lockedEmployee = Employee::query()->lockForUpdate()->findOrFail($employee->id);
            $lockedEmployee->update(['status' => 'Inactive']);
            $this->deactivateUserAccounts($lockedEmployee->staff_id);
            AuditLogger::record($request, 'Employee Records', 'Deactivated employee', $lockedEmployee->id, $lockedEmployee->full_name, 'Active', 'Inactive', 'Warning');
            RealtimeEventService::publish('employees', 'UPDATE', $lockedEmployee->id, ['status' => 'Inactive'], (int) $request->user()->id);
        });

        return response()->json(['message' => 'Employee deactivated.']);
    }

    private function scopedQuery($user): Builder
    {
        return RoleAuthorization::visibleEmployees($user);
    }

    private function authorizeRole(Request $request): void
    {
        abort_unless(RoleAuthorization::canManageEmployeeRecords($request->user()), 403, 'You are not authorized to manage employee records.');
    }

    private function syncUserAccounts(Employee $employee, string $previousStaffId): void
    {
        $accounts = User::query()->where('staff_id', $previousStaffId)->get();
        foreach ($accounts as $account) {
            $account->forceFill([
                'staff_id' => $employee->staff_id,
                'entity_id' => $employee->entity_id,
                'department_id' => $employee->department_id,
                'job_title' => $employee->job_title,
            ])->save();
        }

        if (! in_array($employee->status, ['Active', 'Probation', 'Confirmed', 'On Leave'], true)) {
            $this->deactivateUserAccounts($employee->staff_id);
        }
    }

    private function deactivateUserAccounts(string $staffId): void
    {
        User::query()->where('staff_id', $staffId)->get()->each(function (User $user): void {
            $user->forceFill(['is_active' => false])->save();
            $user->tokens()->delete();
        });
    }

    private function seedDefaultLeaveBalances(Employee $employee): void
    {
        $year = (int) date('Y');
        $policies = LeavePolicy::query()
            ->where('is_active', true)
            ->orderByDesc('effective_year')
            ->get()
            ->unique('leave_category_id');

        foreach ($policies as $policy) {
            EmployeeLeaveBalance::firstOrCreate(
                [
                    'employee_id' => $employee->id,
                    'leave_category_id' => $policy->leave_category_id,
                    'year' => $year,
                ],
                [
                    'total_days' => (float) $policy->days_allowed,
                    'used_days' => 0,
                    'pending_days' => 0,
                    'remaining_days' => (float) $policy->days_allowed,
                ]
            );
        }
    }

    private function validated(Request $request, ?Employee $employee = null): array
    {
        $input = $request->all();
        if (array_key_exists('entityId', $input) && $input['entityId'] !== null && $input['entityId'] !== '') {
            $input['entityId'] = Entity::normalizeEntityId((string) $input['entityId']) ?? $input['entityId'];
        }
        if (array_key_exists('departmentId', $input) && $input['departmentId'] !== null && $input['departmentId'] !== '') {
            $input['departmentId'] = Department::normalizeDepartmentId($input['departmentId']) ?? $input['departmentId'];
        }
        if (array_key_exists('managerId', $input) && ($input['managerId'] === '' || $input['managerId'] === 'none')) {
            $input['managerId'] = null;
        }
        if (array_key_exists('shiftId', $input) && ($input['shiftId'] === '' || $input['shiftId'] === 'none')) {
            $input['shiftId'] = null;
        }
        $request->replace($input);

        $required = $employee ? 'sometimes' : 'required';
        $data = $request->validate([
            'staffId' => [$required, 'string', 'max:50', Rule::unique('employees', 'staff_id')->ignore($employee?->id)],
            'biometricDeviceId' => ['nullable', 'string', 'max:100', Rule::unique('employees', 'biometric_device_id')->ignore($employee?->id)],
            'fullName' => [$required, 'string', 'max:180'],
            'firstName' => [$required, 'string', 'max:100'],
            'lastName' => [$required, 'string', 'max:100'],
            'profilePhoto' => [
                'nullable',
                'string',
                'max:2097152',
                function (string $attribute, mixed $value, \Closure $fail): void {
                    if ($value === null || $value === '') {
                        return;
                    }
                    $str = (string) $value;
                    $isHttpUrl = filter_var($str, FILTER_VALIDATE_URL) !== false && preg_match('/^https?:\/\//i', $str) === 1;
                    $isRelativeStorage = str_starts_with($str, '/storage/') || str_starts_with($str, '/uploads/');
                    $isSafeDataImage = preg_match('/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+\/=]+$/i', $str) === 1;
                    if (! $isHttpUrl && ! $isRelativeStorage && ! $isSafeDataImage) {
                        $fail('Profile photo must be an HTTPS URL, storage path, or valid PNG/JPEG/WEBP image upload.');
                    }
                },
            ],
            'dateOfBirth' => ['nullable', 'date_format:Y-m-d'],
            'gender' => ['nullable', Rule::in(['Male', 'Female'])],
            'phone' => ['nullable', 'string', 'max:40'],
            'email' => ['nullable', 'email:rfc', 'max:254'],
            'address' => ['nullable', 'string', 'max:2000'],
            'emergencyContact' => ['nullable', 'array'],
            'nextOfKin' => ['nullable', 'array'],
            'entityId' => [$required, 'string', 'exists:entities,id'],
            'departmentId' => [$required, 'exists:departments,id'],
            'shiftId' => ['nullable', 'integer', 'exists:shifts,id'],
            'jobTitle' => [$required, 'string', 'max:180'],
            'gradeLevel' => ['nullable', 'string', 'max:80'],
            'employmentType' => ['nullable', 'string', 'max:50'],
            'employmentDate' => ['nullable', 'date_format:Y-m-d'],
            'confirmationDate' => ['nullable', 'date_format:Y-m-d'],
            'managerId' => ['nullable', 'integer', 'exists:employees,id'],
            'managerName' => ['nullable', 'string', 'max:180'],
            'contractStatus' => ['nullable', 'string', 'max:50'],
            'yearsOfService' => ['sometimes', 'integer', 'min:0', 'max:80'],
            'qualifications' => ['nullable', 'array'],
            'certifications' => ['nullable', 'array'],
            'bankPayroll' => ['nullable', 'array'],
            'pensionHmo' => ['nullable', 'array'],
            'status' => ['sometimes', Rule::in(['Active', 'Probation', 'Confirmed', 'On Leave', 'Suspended', 'Resigned', 'Terminated', 'Retired', 'Inactive'])],
            'notes' => ['nullable', 'string', 'max:5000'],
        ]);

        // Enforce Entity <-> Department consistency via OrganizationRepository
        $departmentId = $data['departmentId'] ?? $employee?->department_id;
        $entityId = $data['entityId'] ?? $employee?->entity_id;
        if ($departmentId !== null && $entityId !== null) {
            $this->organizations->assertDepartmentBelongsToEntity($departmentId, (string) $entityId);
        }

        // Enforce acyclic supervisor hierarchy and sync supervisor name from Phase 1 record
        if (array_key_exists('managerId', $data)) {
            $managerId = $data['managerId'] !== null ? (int) $data['managerId'] : null;
            if ($managerId !== null) {
                $supervisor = $this->employees->findById($managerId);
                $data['managerId'] = (string) $managerId;
                $data['managerName'] = $supervisor?->full_name;
            } else {
                $data['managerId'] = null;
                $data['managerName'] = null;
            }
        }

        return $data;
    }

    private function toDatabase(array $data): array
    {
        $map = [
            'staffId' => 'staff_id', 'biometricDeviceId' => 'biometric_device_id', 'fullName' => 'full_name', 'firstName' => 'first_name',
            'lastName' => 'last_name', 'profilePhoto' => 'profile_photo', 'dateOfBirth' => 'date_of_birth',
            'emergencyContact' => 'emergency_contact', 'nextOfKin' => 'next_of_kin', 'entityId' => 'entity_id',
            'departmentId' => 'department_id', 'shiftId' => 'shift_id', 'jobTitle' => 'job_title', 'gradeLevel' => 'grade_level',
            'employmentType' => 'employment_type', 'employmentDate' => 'employment_date',
            'confirmationDate' => 'confirmation_date', 'managerId' => 'manager_id', 'managerName' => 'manager_name',
            'contractStatus' => 'contract_status', 'yearsOfService' => 'years_of_service',
            'bankPayroll' => 'bank_payroll', 'pensionHmo' => 'pension_hmo',
        ];
        $result = [];
        foreach ($data as $key => $value) {
            $result[$map[$key] ?? $key] = $value;
        }

        return $result;
    }

    private function presentPublicDirectoryEntry(Employee $employee): array
    {
        $employee->loadMissing(['entity', 'department', 'supervisor']);
        $supervisorName = $employee->supervisor?->full_name ?? $employee->manager_name;

        return [
            'id' => (string) $employee->id,
            'staffId' => $employee->staff_id,
            'fullName' => $employee->full_name,
            'firstName' => $employee->first_name,
            'lastName' => $employee->last_name,
            'profilePhoto' => $employee->profile_photo,
            'jobTitle' => $employee->job_title,
            'entityId' => $employee->entity_id,
            'entityName' => $employee->entity?->name,
            'departmentId' => $employee->department_id ? (string) $employee->department_id : null,
            'departmentName' => $employee->department?->name,
            'email' => $employee->email,
            'phone' => $employee->phone,
            'employmentType' => $employee->employment_type,
            'employmentDate' => $employee->employment_date?->format('Y-m-d'),
            'managerId' => $employee->manager_id ? (string) $employee->manager_id : null,
            'managerName' => $supervisorName,
            'directReportsCount' => (int) ($employee->direct_reports_count ?? $employee->directReports()->count()),
            'status' => $employee->status,
        ];
    }

    private function presentDirectorySummary(Employee $employee): array
    {
        $employee->loadMissing(['entity', 'department']);

        return [
            'id' => (string) $employee->id,
            'staffId' => $employee->staff_id,
            'fullName' => $employee->full_name,
            'firstName' => $employee->first_name,
            'lastName' => $employee->last_name,
            'jobTitle' => $employee->job_title,
            'entityId' => $employee->entity_id,
            'entityName' => $employee->entity?->name,
            'departmentId' => $employee->department_id ? (string) $employee->department_id : null,
            'departmentName' => $employee->department?->name,
            'email' => $employee->email,
            'phone' => $employee->phone,
            'managerId' => $employee->manager_id ? (string) $employee->manager_id : null,
            'managerName' => $employee->manager_name,
            'status' => $employee->status,
        ];
    }

    private function present(Employee $employee, Request $request): array
    {
        $employee->loadMissing(['entity', 'department', 'supervisor', 'shift']);
        $supervisorName = $employee->supervisor?->full_name ?? $employee->manager_name;
        $data = [
            'id' => $employee->id,
            'staffId' => $employee->staff_id,
            'fullName' => $employee->full_name,
            'firstName' => $employee->first_name,
            'lastName' => $employee->last_name,
            'profilePhoto' => $employee->profile_photo,
            'gender' => $employee->gender,
            'phone' => $employee->phone,
            'email' => $employee->email,
            'address' => '',
            'emergencyContact' => ['name' => '', 'relationship' => '', 'phone' => ''],
            'nextOfKin' => ['name' => '', 'relationship' => '', 'phone' => '', 'address' => ''],
            'entityId' => $employee->entity_id,
            'entityName' => $employee->entity?->name,
            'departmentId' => $employee->department_id ? (string) $employee->department_id : null,
            'departmentName' => $employee->department?->name,
            'shiftId' => $employee->shift_id ? (string) $employee->shift_id : null,
            'shiftName' => $employee->shift?->name,
            'jobTitle' => $employee->job_title,
            'gradeLevel' => $employee->grade_level,
            'employmentType' => $employee->employment_type,
            'employmentDate' => $employee->employment_date?->format('Y-m-d'),
            'confirmationDate' => $employee->confirmation_date?->format('Y-m-d'),
            'managerId' => $employee->manager_id ? (string) $employee->manager_id : null,
            'managerName' => $supervisorName,
            'directReportsCount' => (int) ($employee->direct_reports_count ?? $employee->directReports()->count()),
            'contractStatus' => $employee->contract_status,
            'yearsOfService' => $employee->years_of_service,
            'qualifications' => $employee->qualifications ?? [],
            'certifications' => $employee->certifications ?? [],
            'bankPayroll' => ['bankName' => '', 'accountNumber' => '', 'accountName' => '', 'salaryGrade' => '', 'currency' => 'NGN'],
            'pensionHmo' => ['pfaName' => '', 'rsaPin' => '', 'hmoProvider' => '', 'hmoPlan' => '', 'hmoIdNumber' => ''],
            'status' => $employee->status,
            'notes' => $employee->notes,
        ];

        $isSelf = $request->user()?->staff_id !== null
            && strcasecmp((string) $request->user()->staff_id, (string) $employee->staff_id) === 0;

        if (RoleAuthorization::canViewSensitiveEmployeeData($request->user()) || $isSelf) {
            $data = array_merge($data, [
                'dateOfBirth' => $employee->date_of_birth?->format('Y-m-d'),
                'biometricDeviceId' => $employee->biometric_device_id,
                'address' => $employee->address,
                'emergencyContact' => $employee->emergency_contact,
                'nextOfKin' => $employee->next_of_kin,
                'bankPayroll' => $employee->bank_payroll,
                'pensionHmo' => $employee->pension_hmo,
            ]);
        }

        return $data;
    }
}
