<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\RegistrationInvitation;
use App\Models\User;
use App\Services\EmployeeProvisioningService;
use App\Services\RealtimeEventService;
use App\Services\SendByteEmailService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * System Administrator User, Role & Granular Permission Management API.
 *
 * Strictly restricted to System Admins (`ADMIN` / `SYSTEM_ADMIN` / `SUPER_ADMIN`).
 * Enforces last-admin protection, atomic employee linkage, token revocation on
 * deactivation/password reset, and full audit logging for every privilege mutation.
 */
class UserAccessController extends Controller
{
    private const SYSTEM_ADMIN_ROLES = ['ADMIN', 'SYSTEM_ADMIN', 'SYSADMIN', 'SUPER_ADMIN'];

    /**
     * Role blueprints, permission catalog, and live seat distribution summary.
     *
     * GET /api/v1/admin/access-control/metadata
     */
    public function metadata(Request $request): JsonResponse
    {
        $this->ensureAdmin($request);

        $users = User::query()->get(['id', 'role', 'is_active', 'registration_status', 'custom_permissions']);

        $tierCounts = [
            'VIEWER' => 0,
            'EMPLOYEE' => 0,
            'MANAGER' => 0,
            'HR_STAFF' => 0,
            'ADMIN' => 0,
        ];
        $activeCount = 0;
        $inactiveCount = 0;
        $pendingCount = 0;
        $customOverridesCount = 0;

        foreach ($users as $u) {
            if (($u->registration_status ?? 'active') === 'pending_approval') {
                $pendingCount++;
                continue;
            }
            if ($u->is_active) {
                $activeCount++;
            } else {
                $inactiveCount++;
            }

            $canonical = RoleAuthorization::canonical($u->role) ?? 'EMPLOYEE';
            if (isset($tierCounts[$canonical])) {
                $tierCounts[$canonical]++;
            }

            $overrides = RoleAuthorization::normalizeCustomPermissions(
                is_array($u->custom_permissions) ? $u->custom_permissions : null,
                $u->role
            );
            if ($overrides['grant'] !== [] || $overrides['revoke'] !== []) {
                $customOverridesCount++;
            }
        }

        return response()->json([
            'data' => [
                'roles' => $this->roleBlueprints(),
                'permissions' => RoleAuthorization::PERMISSION_CATALOG,
                'summary' => [
                    'totalUsers' => $users->count(),
                    'activeUsers' => $activeCount,
                    'inactiveUsers' => $inactiveCount,
                    'pendingApprovals' => $pendingCount,
                    'customOverridesCount' => $customOverridesCount,
                    'tierCounts' => $tierCounts,
                ],
            ],
        ]);
    }

    /**
     * List all workspace accounts with role, organizational scope, and permission overrides.
     *
     * GET /api/v1/admin/users
     */
    public function index(Request $request): JsonResponse
    {
        $this->ensureAdmin($request);

        $search = trim((string) $request->query('search', ''));
        $roleFilter = strtoupper(trim((string) $request->query('role', '')));
        $statusFilter = strtolower(trim((string) $request->query('status', '')));
        $entityFilter = trim((string) $request->query('entityId', ''));

        $query = User::query()
            ->with(['entity', 'department'])
            ->withCount('tokens')
            ->orderByDesc('created_at');

        if ($search !== '') {
            $like = '%'.strtolower($search).'%';
            $query->where(function ($sub) use ($like): void {
                $sub->whereRaw('LOWER(name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(email) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(COALESCE(staff_id, \'\')) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(COALESCE(job_title, \'\')) LIKE ?', [$like]);
            });
        }

        if ($entityFilter !== '' && strtolower($entityFilter) !== 'all') {
            $matchingIds = Entity::matchingEntityIds($entityFilter);
            if ($matchingIds !== []) {
                $query->whereIn('entity_id', $matchingIds);
            }
        }

        $users = $query->limit(500)->get();

        // Preload linked employees in one query to avoid N+1 lookups
        $staffIds = $users->pluck('staff_id')->filter()->unique()->values()->all();
        $emails = $users->pluck('email')->filter()->map(fn ($e) => strtolower(trim((string) $e)))->unique()->values()->all();

        $employeesByStaffId = $staffIds !== []
            ? Employee::query()->with(['entity', 'department'])->whereIn('staff_id', $staffIds)->get()->keyBy('staff_id')
            : collect();
        $employeesByEmail = $emails !== []
            ? Employee::query()->with(['entity', 'department'])
                ->whereIn(DB::raw('LOWER(email)'), $emails)
                ->get()
                ->keyBy(fn (Employee $e) => strtolower(trim((string) $e->email)))
            : collect();

        $serialized = $users->map(function (User $u) use ($employeesByStaffId, $employeesByEmail): array {
            $employee = (! empty($u->staff_id) ? $employeesByStaffId->get($u->staff_id) : null)
                ?? $employeesByEmail->get(strtolower(trim((string) $u->email)));

            return $this->serializeManagedUser($u, $employee);
        });

        if ($roleFilter !== '' && $roleFilter !== 'ALL') {
            $serialized = $serialized->filter(function (array $item) use ($roleFilter): bool {
                return strtoupper($item['role']) === $roleFilter
                    || strtoupper($item['canonicalRole']) === $roleFilter;
            })->values();
        }

        if ($statusFilter !== '' && $statusFilter !== 'all') {
            $serialized = $serialized->filter(function (array $item) use ($statusFilter): bool {
                return match ($statusFilter) {
                    'active' => $item['isActive'] && $item['registrationStatus'] === 'active',
                    'inactive', 'suspended' => ! $item['isActive'] && $item['registrationStatus'] !== 'pending_approval',
                    'pending' => $item['registrationStatus'] === 'pending_approval',
                    'custom' => count($item['customPermissions']['grant']) > 0 || count($item['customPermissions']['revoke']) > 0,
                    default => true,
                };
            })->values();
        }

        return response()->json(['data' => $serialized->values()]);
    }

    /**
     * Create a new workspace user account with role and optional custom permission overrides.
     *
     * POST /api/v1/admin/users
     */
    public function store(Request $request): JsonResponse
    {
        $actor = $this->ensureAdmin($request);

        $input = $request->all();
        if (! empty($input['entityId'])) {
            $input['entityId'] = Entity::resolveStoredEntityId((string) $input['entityId']) ?? $input['entityId'];
        }
        if (! empty($input['departmentId'])) {
            $input['departmentId'] = Department::normalizeDepartmentId($input['departmentId']) ?? $input['departmentId'];
        }
        $request->replace($input);

        $validPermissions = RoleAuthorization::allPermissionKeys();

        $data = $request->validate([
            'name' => ['required', 'string', 'min:2', 'max:120'],
            'email' => ['required', 'email:rfc', 'max:254'],
            'password' => [
                'required',
                'string',
                'min:8',
                'max:4096',
                'regex:/[A-Za-z]/',
                'regex:/\d/',
            ],
            'role' => ['required', 'string', Rule::in(RoleAuthorization::ASSIGNABLE_ROLES)],
            'entityId' => ['sometimes', 'nullable', 'string', 'exists:entities,id'],
            'departmentId' => ['sometimes', 'nullable', 'integer', 'exists:departments,id'],
            'jobTitle' => ['sometimes', 'nullable', 'string', 'max:180'],
            'staffId' => ['sometimes', 'nullable', 'string', 'max:60'],
            'isActive' => ['sometimes', 'boolean'],
            'provisionEmployee' => ['sometimes', 'boolean'],
            'sendWelcomeEmail' => ['sometimes', 'boolean'],
            'customPermissions' => ['sometimes', 'nullable', 'array'],
            'customPermissions.grant' => ['sometimes', 'array'],
            'customPermissions.grant.*' => ['string', Rule::in($validPermissions)],
            'customPermissions.revoke' => ['sometimes', 'array'],
            'customPermissions.revoke.*' => ['string', Rule::in($validPermissions)],
        ], [
            'password.min' => 'Password must be at least 8 characters long.',
            'password.regex' => 'Password must include at least one letter and one number.',
        ]);

        $email = strtolower(trim($data['email']));
        if (User::query()->whereRaw('LOWER(email) = ?', [$email])->exists()) {
            throw ValidationException::withMessages([
                'email' => ['A workspace user account with this email already exists.'],
            ]);
        }

        if (! empty($data['entityId']) && ! empty($data['departmentId'])) {
            $dept = Department::query()->find((int) $data['departmentId']);
            if ($dept !== null && ! Entity::sameEntity($dept->entity_id, (string) $data['entityId'])) {
                throw ValidationException::withMessages([
                    'departmentId' => ['The selected department does not belong to the chosen Citadel entity.'],
                ]);
            }
        }

        $role = strtoupper(trim($data['role']));
        $normalizedCustom = RoleAuthorization::normalizeCustomPermissions(
            $data['customPermissions'] ?? null,
            $role
        );
        $hasOverrides = $normalizedCustom['grant'] !== [] || $normalizedCustom['revoke'] !== [];

        [$createdUser, $linkedEmployee] = DB::transaction(function () use ($request, $actor, $data, $email, $role, $normalizedCustom, $hasOverrides): array {
            $requestedStaffId = ! empty($data['staffId']) ? trim((string) $data['staffId']) : null;
            if ($requestedStaffId !== null && User::query()->where('staff_id', $requestedStaffId)->exists()) {
                throw ValidationException::withMessages([
                    'staffId' => ['This Staff ID is already linked to another user account.'],
                ]);
            }

            $user = User::create([
                'name' => trim($data['name']),
                'email' => $email,
                'password' => Hash::make($data['password']),
                'role' => $role,
                'custom_permissions' => $hasOverrides ? $normalizedCustom : null,
                'staff_id' => $requestedStaffId,
                'entity_id' => $data['entityId'] ?? null,
                'department_id' => isset($data['departmentId']) ? (int) $data['departmentId'] : null,
                'job_title' => ! empty($data['jobTitle']) ? trim((string) $data['jobTitle']) : $this->defaultTitleForRole($role),
                'is_active' => array_key_exists('isActive', $data) ? (bool) $data['isActive'] : true,
                'registration_status' => 'active',
                'approved_by' => $actor->id,
                'approved_at' => now(),
                'email_verified_at' => now(),
            ]);

            $shouldProvision = array_key_exists('provisionEmployee', $data) ? (bool) $data['provisionEmployee'] : true;
            $employee = null;
            if ($shouldProvision) {
                $employee = EmployeeProvisioningService::ensureForRegisteredUser(
                    $user,
                    true,
                    $data['entityId'] ?? null,
                    isset($data['departmentId']) ? (int) $data['departmentId'] : null,
                    ! empty($data['jobTitle']) ? trim((string) $data['jobTitle']) : null,
                );
                $user->refresh();
            } else {
                $employee = RoleAuthorization::resolveEmployee($user);
            }

            $overrideSummary = $hasOverrides
                ? sprintf(' (+%d / -%d overrides)', count($normalizedCustom['grant']), count($normalizedCustom['revoke']))
                : '';

            AuditLogger::record(
                $request,
                'Access Control',
                'Created workspace user account',
                (string) $user->id,
                "{$user->name} ({$user->email})",
                null,
                "Role: {$user->role}{$overrideSummary}",
                in_array($role, ['ADMIN', 'HR_STAFF'], true) ? 'Warning' : 'Info'
            );

            return [$user->load(['entity', 'department'])->loadCount('tokens'), $employee];
        });

        RealtimeEventService::publish('users', 'INSERT', $createdUser->id);
        if ($linkedEmployee !== null) {
            RealtimeEventService::publish('employees', 'INSERT', $linkedEmployee->id);
        }

        if (! empty($data['sendWelcomeEmail'])) {
            try {
                $portalUrl = rtrim((string) config('app.frontend_url', config('app.url')), '/');
                app(SendByteEmailService::class)->sendWelcomeEmail($createdUser, (string) ($createdUser->staff_id ?: 'CGCC'), $portalUrl);
            } catch (\Throwable $e) {
                Log::warning('Admin user creation welcome email failed.', [
                    'email' => $createdUser->email,
                    'error' => $e->getMessage(),
                ]);
            }
        }

        return response()->json([
            'message' => 'Workspace user account created successfully.',
            'data' => $this->serializeManagedUser($createdUser, $linkedEmployee),
        ], 201);
    }

    /**
     * Update an existing workspace user's role, granular permissions, profile placement, status, or password.
     *
     * PATCH /api/v1/admin/users/{user}
     */
    public function update(Request $request, User $user): JsonResponse
    {
        $actor = $this->ensureAdmin($request);

        $input = $request->all();
        if (! empty($input['entityId'])) {
            $input['entityId'] = Entity::resolveStoredEntityId((string) $input['entityId']) ?? $input['entityId'];
        }
        if (! empty($input['departmentId'])) {
            $input['departmentId'] = Department::normalizeDepartmentId($input['departmentId']) ?? $input['departmentId'];
        }
        $request->replace($input);

        $validPermissions = RoleAuthorization::allPermissionKeys();

        $data = $request->validate([
            'name' => ['sometimes', 'string', 'min:2', 'max:120'],
            'email' => ['sometimes', 'email:rfc', 'max:254'],
            'role' => ['sometimes', 'string', Rule::in(RoleAuthorization::ASSIGNABLE_ROLES)],
            'entityId' => ['sometimes', 'nullable', 'string', 'exists:entities,id'],
            'departmentId' => ['sometimes', 'nullable', 'integer', 'exists:departments,id'],
            'jobTitle' => ['sometimes', 'nullable', 'string', 'max:180'],
            'isActive' => ['sometimes', 'boolean'],
            'password' => [
                'sometimes',
                'nullable',
                'string',
                'min:8',
                'max:4096',
                'regex:/[A-Za-z]/',
                'regex:/\d/',
            ],
            'customPermissions' => ['sometimes', 'nullable', 'array'],
            'customPermissions.grant' => ['sometimes', 'array'],
            'customPermissions.grant.*' => ['string', Rule::in($validPermissions)],
            'customPermissions.revoke' => ['sometimes', 'array'],
            'customPermissions.revoke.*' => ['string', Rule::in($validPermissions)],
        ], [
            'password.min' => 'Password must be at least 8 characters long.',
            'password.regex' => 'Password must include at least one letter and one number.',
        ]);

        if (isset($data['email'])) {
            $cleanEmail = strtolower(trim($data['email']));
            $taken = User::query()
                ->whereRaw('LOWER(email) = ?', [$cleanEmail])
                ->where('id', '!=', $user->id)
                ->exists();
            if ($taken) {
                throw ValidationException::withMessages([
                    'email' => ['Another workspace account is already using this email address.'],
                ]);
            }
            $data['email'] = $cleanEmail;
        }

        $targetEntityId = array_key_exists('entityId', $data) ? $data['entityId'] : $user->entity_id;
        $targetDeptId = array_key_exists('departmentId', $data) ? $data['departmentId'] : $user->department_id;
        if (! empty($targetEntityId) && ! empty($targetDeptId)) {
            $dept = Department::query()->find((int) $targetDeptId);
            if ($dept !== null && ! Entity::sameEntity($dept->entity_id, (string) $targetEntityId)) {
                throw ValidationException::withMessages([
                    'departmentId' => ['The selected department does not belong to the chosen Citadel entity.'],
                ]);
            }
        }

        [$updatedUser, $linkedEmployee] = DB::transaction(function () use ($request, $actor, $user, $data): array {
            $locked = User::query()->lockForUpdate()->findOrFail($user->id);
            $previousRole = (string) $locked->role;
            $previousActive = (bool) $locked->is_active;

            $nextRole = isset($data['role']) ? strtoupper(trim($data['role'])) : $previousRole;
            $nextActive = array_key_exists('isActive', $data) ? (bool) $data['isActive'] : $previousActive;

            // Last-Admin safety rail: never leave the organization with zero active System Admins
            $wasActiveAdmin = $previousActive
                && ($locked->registration_status ?? 'active') === 'active'
                && RoleAuthorization::isSystemAdmin($locked);
            $remainsActiveAdmin = $nextActive
                && ($locked->registration_status ?? 'active') === 'active'
                && RoleAuthorization::canonical($nextRole) === 'ADMIN';

            if ($wasActiveAdmin && ! $remainsActiveAdmin) {
                $otherActiveAdmins = User::query()
                    ->where('id', '!=', $locked->id)
                    ->where('is_active', true)
                    ->where(function ($q): void {
                        $q->whereNull('registration_status')->orWhere('registration_status', 'active');
                    })
                    ->whereIn(DB::raw('UPPER(role)'), self::SYSTEM_ADMIN_ROLES)
                    ->count();

                if ($otherActiveAdmins === 0) {
                    abort(422, 'Cannot demote or deactivate the last active System Administrator. Assign another Admin first.');
                }

                if ((int) $actor->id === (int) $locked->id && ! $nextActive) {
                    abort(422, 'You cannot deactivate your own active Administrator account.');
                }
            }

            $updates = [
                'role' => $nextRole,
                'is_active' => $nextActive,
            ];

            if (isset($data['name'])) {
                $updates['name'] = trim($data['name']);
            }
            if (isset($data['email'])) {
                $updates['email'] = $data['email'];
            }
            if (array_key_exists('entityId', $data)) {
                $updates['entity_id'] = $data['entityId'];
            }
            if (array_key_exists('departmentId', $data)) {
                $updates['department_id'] = $data['departmentId'] !== null ? (int) $data['departmentId'] : null;
            }
            if (array_key_exists('jobTitle', $data)) {
                $updates['job_title'] = $data['jobTitle'] !== null ? trim((string) $data['jobTitle']) : null;
            }

            $passwordReset = ! empty($data['password']);
            if ($passwordReset) {
                $updates['password'] = Hash::make((string) $data['password']);
                $updates['remember_token'] = Str::random(60);
            }

            $rawCustom = array_key_exists('customPermissions', $data)
                ? $data['customPermissions']
                : (is_array($locked->custom_permissions) ? $locked->custom_permissions : null);

            $normalizedCustom = RoleAuthorization::normalizeCustomPermissions($rawCustom, $nextRole);
            $hasOverrides = $normalizedCustom['grant'] !== [] || $normalizedCustom['revoke'] !== [];
            $updates['custom_permissions'] = $hasOverrides ? $normalizedCustom : null;

            $locked->forceFill($updates)->save();

            // Revoke active Sanctum sessions immediately on suspension or password reset
            if (! $nextActive || $passwordReset) {
                $locked->tokens()->delete();
            }

            // Keep linked Employee dossier in sync with basic identity/placement edits
            $employee = RoleAuthorization::resolveEmployee($locked);
            if ($employee !== null) {
                $empUpdates = [];
                if (isset($data['name']) && $employee->full_name !== trim($data['name'])) {
                    $cleanName = trim($data['name']);
                    $empUpdates['full_name'] = $cleanName;
                    $parts = preg_split('/\s+/', $cleanName, 2);
                    if (is_array($parts) && count($parts) >= 1) {
                        $empUpdates['first_name'] = $parts[0];
                        if (isset($parts[1]) && trim($parts[1]) !== '') {
                            $empUpdates['last_name'] = trim($parts[1]);
                        }
                    }
                }
                if (isset($data['email']) && strtolower((string) $employee->email) !== strtolower(trim((string) $data['email']))) {
                    $empUpdates['email'] = strtolower(trim((string) $data['email']));
                }
                if (array_key_exists('jobTitle', $data) && ! empty($data['jobTitle'])) {
                    $empUpdates['job_title'] = trim((string) $data['jobTitle']);
                }
                if (array_key_exists('entityId', $data) && ! empty($data['entityId'])) {
                    $empUpdates['entity_id'] = $data['entityId'];
                }
                if (array_key_exists('departmentId', $data) && ! empty($data['departmentId'])) {
                    $empUpdates['department_id'] = (int) $data['departmentId'];
                }
                if ($empUpdates !== []) {
                    $employee->update($empUpdates);
                    $employee->refresh();
                    RealtimeEventService::publish('employees', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $request->user()->id);
                }
            }

            $roleChanged = strtoupper($previousRole) !== strtoupper($nextRole);
            $overrideNote = $hasOverrides
                ? sprintf(' (+%d / -%d overrides)', count($normalizedCustom['grant']), count($normalizedCustom['revoke']))
                : '';

            AuditLogger::record(
                $request,
                'Access Control',
                $roleChanged ? 'Updated user role & permissions' : 'Updated user access settings',
                (string) $locked->id,
                "{$locked->name} ({$locked->email})",
                "Role: {$previousRole}, Active: ".($previousActive ? 'Yes' : 'No'),
                "Role: {$nextRole}, Active: ".($nextActive ? 'Yes' : 'No').$overrideNote,
                ($roleChanged || ! $nextActive || $passwordReset) ? 'Warning' : 'Info'
            );

            return [$locked->fresh()->load(['entity', 'department'])->loadCount('tokens'), $employee];
        });

        RealtimeEventService::publish('users', 'UPDATE', $updatedUser->id);

        return response()->json([
            'message' => 'User access profile updated successfully.',
            'data' => $this->serializeManagedUser($updatedUser, $linkedEmployee),
        ]);
    }

    /**
     * Toggle a user account's active status (suspend / reactivate).
     *
     * PATCH /api/v1/admin/users/{user}/status
     */
    public function toggleStatus(Request $request, User $user): JsonResponse
    {
        $request->validate([
            'isActive' => ['required', 'boolean'],
        ]);

        return $this->update($request, $user);
    }

    /**
     * List recent workspace invitations issued by HR/Admin.
     *
     * GET /api/v1/admin/invitations
     */
    public function invitations(Request $request): JsonResponse
    {
        $this->ensureAdmin($request);

        $invitations = RegistrationInvitation::query()
            ->latest('created_at')
            ->limit(100)
            ->get()
            ->map(function (RegistrationInvitation $inv): array {
                $status = 'pending';
                if ($inv->accepted_at !== null) {
                    $status = 'accepted';
                } elseif ($inv->expires_at !== null && $inv->expires_at->isPast()) {
                    $status = 'expired';
                }

                return [
                    'id' => (string) $inv->id,
                    'email' => $inv->email,
                    'entityId' => $inv->entity_id,
                    'departmentId' => $inv->department_id ? (string) $inv->department_id : null,
                    'role' => $inv->role,
                    'jobTitle' => $inv->job_title,
                    'status' => $status,
                    'expiresAt' => $inv->expires_at?->toISOString(),
                    'acceptedAt' => $inv->accepted_at?->toISOString(),
                    'createdAt' => $inv->created_at?->toISOString(),
                ];
            });

        return response()->json(['data' => $invitations]);
    }

    private function ensureAdmin(Request $request): User
    {
        $actor = $request->user();
        abort_unless(
            $actor !== null && RoleAuthorization::isSystemAdmin($actor),
            403,
            'Only System Administrators may manage users, roles, and access permissions.'
        );

        return $actor;
    }

    private function defaultTitleForRole(string $role): string
    {
        return match ($role) {
            'ADMIN' => 'System Administrator',
            'HR_STAFF' => 'HR & PCCM Specialist',
            'BUSINESS_HEAD' => 'Entity Business Head',
            'DEPARTMENT_HEAD' => 'Head of Department',
            'MANAGER' => 'Line Manager',
            'VIEWER' => 'Compliance Auditor',
            default => 'Staff Member',
        };
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function roleBlueprints(): array
    {
        return [
            [
                'role' => 'VIEWER',
                'canonicalRole' => 'VIEWER',
                'tierLevel' => 0,
                'title' => 'Read-Only Auditor',
                'shortLabel' => 'Viewer',
                'summary' => 'Compliance inspection across directory, reports, and documents with zero write access.',
                'scope' => 'Read-Only Across Workspace',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('VIEWER'),
            ],
            [
                'role' => 'EMPLOYEE',
                'canonicalRole' => 'EMPLOYEE',
                'tierLevel' => 1,
                'title' => 'Normal Employee',
                'shortLabel' => 'Employee',
                'summary' => 'Self-service access for personal leave, attendance check-in, payslips, claims, and projects.',
                'scope' => 'Self-Service & Own Department',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('EMPLOYEE'),
            ],
            [
                'role' => 'MANAGER',
                'canonicalRole' => 'MANAGER',
                'tierLevel' => 2,
                'title' => 'Line Manager',
                'shortLabel' => 'Manager',
                'summary' => 'Direct report oversight, Stage 1 leave approvals, team performance appraisals, and recruitment.',
                'scope' => 'Direct Reports & Team Subtree',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('MANAGER'),
            ],
            [
                'role' => 'DEPARTMENT_HEAD',
                'canonicalRole' => 'MANAGER',
                'tierLevel' => 2,
                'title' => 'Department Head (HOD)',
                'shortLabel' => 'Dept Head',
                'summary' => 'Full departmental roster oversight, Stage 1 leave approvals, and department operational reports.',
                'scope' => 'Assigned Department Scope',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('DEPARTMENT_HEAD'),
            ],
            [
                'role' => 'BUSINESS_HEAD',
                'canonicalRole' => 'MANAGER',
                'tierLevel' => 2,
                'title' => 'Entity Business Head',
                'shortLabel' => 'Business Head',
                'summary' => 'Executive leadership across an entire Citadel entity (CGCC, CSOG, or Holdings).',
                'scope' => 'Assigned Entity Scope',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('BUSINESS_HEAD'),
            ],
            [
                'role' => 'HR_STAFF',
                'canonicalRole' => 'HR_STAFF',
                'tierLevel' => 3,
                'title' => 'HR / PCCM Staff',
                'shortLabel' => 'HR Staff',
                'summary' => 'Cross-entity employee records, Stage 2 HR leave approval, payroll operations, onboarding, and talent.',
                'scope' => 'Organization-Wide HR Operations',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('HR_STAFF'),
            ],
            [
                'role' => 'ADMIN',
                'canonicalRole' => 'ADMIN',
                'tierLevel' => 4,
                'title' => 'System Admin (Full Access)',
                'shortLabel' => 'Full Admin',
                'summary' => 'Unrestricted control across every HR module, organization architecture, integrations, audit trail, and user RBAC.',
                'scope' => 'Full Platform Sovereignty',
                'defaultPermissions' => RoleAuthorization::defaultPermissionsForRole('ADMIN'),
            ],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeManagedUser(User $user, ?Employee $employee = null): array
    {
        $custom = RoleAuthorization::normalizeCustomPermissions(
            is_array($user->custom_permissions) ? $user->custom_permissions : null,
            $user->role
        );
        $effective = RoleAuthorization::effectivePermissions($user);
        $canonical = RoleAuthorization::canonical($user->role) ?? 'EMPLOYEE';

        return [
            'id' => (string) $user->id,
            'userId' => (string) $user->id,
            'employeeId' => $employee?->id !== null ? (string) $employee->id : null,
            'staffId' => $user->staff_id ?? $employee?->staff_id ?? '',
            'name' => $user->name,
            'email' => $user->email,
            'role' => $user->role,
            'canonicalRole' => $canonical,
            'entityId' => $user->entity_id ?? $employee?->entity_id ?? '',
            'entityName' => $user->entity?->name ?? $employee?->entity?->name ?? '',
            'departmentId' => ($user->department_id ?? $employee?->department_id) !== null
                ? (string) ($user->department_id ?? $employee?->department_id)
                : '',
            'departmentName' => $user->department?->name ?? $employee?->department?->name ?? '',
            'jobTitle' => $user->job_title ?? $employee?->job_title ?? 'Staff Member',
            'avatarUrl' => $employee?->profile_photo ?? '',
            'isActive' => (bool) ($user->is_active ?? true),
            'registrationStatus' => (string) ($user->registration_status ?? 'active'),
            'permissions' => $effective,
            'customPermissions' => $custom,
            'activeSessionsCount' => (int) ($user->tokens_count ?? 0),
            'createdAt' => $user->created_at?->toISOString(),
            'updatedAt' => $user->updated_at?->toISOString(),
        ];
    }
}
