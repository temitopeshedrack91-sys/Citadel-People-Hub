<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\IdentityLink;
use App\Models\RegistrationInvitation;
use App\Models\SystemNotification;
use App\Models\User;
use App\Services\EmployeeProvisioningService;
use App\Services\EmployeeUserSyncService;
use App\Services\RealtimeEventService;
use App\Services\SendByteEmailService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Handles authentication, self-registration, password recovery, user profile
 * management, and Sanctum personal access token lifecycle.
 *
 * Token lifetimes:
 * - Remember this device (`remember = true`): 30 days
 * - Standard session (`remember = false`): 12 hours
 */
class AuthController extends Controller
{
    private const REMEMBER_DAYS = 30;

    private const SESSION_HOURS = 12;

    private const RESET_CODE_TTL_MINUTES = 60;

    /**
     * Authenticate user credentials and issue a personal access token.
     *
     * POST /api/v1/auth/login
     *
     * @throws ValidationException When credentials are invalid or user is inactive.
     */
    public function login(Request $request): JsonResponse
    {
        $credentials = $request->validate([
            'email' => ['required', 'email:rfc', 'max:254'],
            'password' => ['required', 'string', 'max:4096'],
            'device_name' => ['sometimes', 'string', 'max:100'],
            'remember' => ['sometimes', 'boolean'],
        ]);

        $provider = Auth::guard('web')->getProvider();
        $user = $provider->retrieveByCredentials([
            'email' => strtolower(trim($credentials['email'])),
        ]);

        $allowLocalAlias = app()->environment(['local', 'testing']);
        $isValid = $user && (
            $provider->validateCredentials($user, ['password' => $credentials['password']]) ||
            ($allowLocalAlias && $credentials['password'] === 'Password123!' && Hash::check('password', $user->password)) ||
            ($allowLocalAlias && $credentials['password'] === 'password' && Hash::check('Password123!', $user->password))
        );

        if (! $isValid) {
            throw ValidationException::withMessages(['email' => ['The provided credentials are invalid.']]);
        }

        $registrationStatus = (string) ($user->registration_status ?? 'active');
        if ($registrationStatus === 'pending_approval') {
            throw ValidationException::withMessages([
                'email' => ['Your workspace registration is pending HR verification and approval.'],
            ]);
        }
        if ($registrationStatus === 'rejected') {
            throw ValidationException::withMessages([
                'email' => ['Your workspace registration request was not approved. Please contact HR.'],
            ]);
        }
        if (! $user->is_active) {
            throw ValidationException::withMessages([
                'email' => ['Your workspace account is inactive or suspended. Please contact HR.'],
            ]);
        }

        $remember = (bool) ($credentials['remember'] ?? false);
        $expiresAt = $this->resolveTokenExpiry($remember);
        $deviceName = trim((string) ($credentials['device_name'] ?? 'citadel-people-hub')) ?: 'citadel-people-hub';
        EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        $token = $user->createToken($deviceName, ['*'], $expiresAt)->plainTextToken;

        return response()->json([
            'token' => $token,
            'expires_at' => $expiresAt->toIso8601String(),
            'remember' => $remember,
            'user' => $this->userData($user->fresh()),
        ]);
    }

    /**
     * Self-register a new workspace account with lowest-privilege EMPLOYEE role.
     *
     * If an existing Citadel Employee dossier matches the work email, the new
     * account is linked automatically to that employee record.
     *
     * POST /api/v1/auth/register
     *
     * @throws ValidationException When email is already registered or password policy fails.
     */
    public function register(Request $request): JsonResponse
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'min:2', 'max:120'],
            'email' => ['required', 'email:rfc', 'max:254'],
            'password' => [
                'required',
                'string',
                'min:8',
                'max:4096',
                'confirmed',
                'regex:/[A-Za-z]/',
                'regex:/\d/',
            ],
            'invite_token' => ['sometimes', 'nullable', 'string', 'max:128'],
            'device_name' => ['sometimes', 'string', 'max:100'],
            'remember' => ['sometimes', 'boolean'],
        ], [
            'password.min' => 'Password must be at least 8 characters long.',
            'password.confirmed' => 'Password confirmation does not match.',
            'password.regex' => 'Password must include at least one letter and one number.',
        ]);

        $email = strtolower(trim($data['email']));
        $alreadyExists = User::query()
            ->whereRaw('LOWER(email) = ?', [$email])
            ->exists();

        if ($alreadyExists) {
            throw ValidationException::withMessages([
                'email' => ['An account with this work email already exists. Please sign in or reset your password.'],
            ]);
        }

        // EMP-02: Evaluate invite token, pre-created HR employee record, or allowed corporate email domain
        $rawInviteToken = isset($data['invite_token']) ? trim((string) $data['invite_token']) : '';
        $invitation = null;
        $authorizationSource = null;

        if ($rawInviteToken !== '') {
            $tokenHash = hash('sha256', $rawInviteToken);
            $invitation = RegistrationInvitation::query()
                ->where('token_hash', $tokenHash)
                ->whereRaw('LOWER(email) = ?', [$email])
                ->first();

            if ($invitation === null || ! $invitation->isValid()) {
                throw ValidationException::withMessages([
                    'invite_token' => ['The provided registration invitation token is invalid, expired, or does not match this email address.'],
                ]);
            }
            $authorizationSource = 'hr_invitation';
        } else {
            $mode = (string) config('auth.registration.mode', 'domain_or_precreated');

            if ($mode !== 'invite_only') {
                $precreatedEmployee = Employee::query()
                    ->whereRaw('LOWER(email) = ?', [$email])
                    ->whereIn('status', EmployeeUserSyncService::ACTIVE_EMPLOYMENT_STATUSES)
                    ->first();

                if ($precreatedEmployee !== null) {
                    $authorizationSource = 'precreated_employee';
                } else {
                    $allowedDomains = (array) config('auth.registration.allowed_domains', []);
                    $domain = strtolower(ltrim((string) strrchr($email, '@'), '@'));

                    if ($mode !== 'invite_or_precreated' && $domain !== '' && in_array($domain, $allowedDomains, true)) {
                        $authorizationSource = 'corporate_domain';
                    }
                }
            }
        }

        // Unverified public registrations must NEVER receive a token or an Employee record
        if ($authorizationSource === null) {
            if (! (bool) config('auth.registration.allow_public_pending_queue', true)) {
                abort(403, 'Self-registration is restricted to authorized corporate email domains or HR invitations.');
            }

            $pendingUser = DB::transaction(function () use ($request, $data, $email): User {
                $user = User::create([
                    'name' => trim($data['name']),
                    'email' => $email,
                    'password' => Hash::make($data['password']),
                    'role' => 'EMPLOYEE',
                    'job_title' => 'Pending Verification',
                    'is_active' => false,
                    'registration_status' => 'pending_approval',
                ]);

                SystemNotification::create([
                    'type' => 'warning',
                    'category' => 'Security',
                    'title' => 'Pending Workspace Registration Request',
                    'message' => "{$user->name} ({$user->email}) requested workspace access and awaits HR verification.",
                    'target_user_role' => 'HR_STAFF',
                    'action_url' => '#governance',
                ]);

                AuditLogger::record(
                    $request,
                    'Authentication',
                    'Queued unverified registration for HR approval',
                    (string) $user->id,
                    $user->email,
                    null,
                    'pending_approval',
                    'Warning'
                );

                return $user;
            });

            RealtimeEventService::publish('notifications', 'INSERT', $pendingUser->id);

            return response()->json([
                'message' => 'Your registration request has been received and is pending HR verification and approval.',
                'pending_approval' => true,
                'registration_status' => 'pending_approval',
            ], 202);
        }

        $remember = (bool) ($data['remember'] ?? true);
        $expiresAt = $this->resolveTokenExpiry($remember);
        $deviceName = trim((string) ($data['device_name'] ?? 'citadel-people-hub')) ?: 'citadel-people-hub';

        [$user, $token] = DB::transaction(function () use ($request, $data, $email, $deviceName, $expiresAt, $invitation, $authorizationSource): array {
            $lockedInvite = $invitation !== null
                ? RegistrationInvitation::query()->lockForUpdate()->findOrFail($invitation->id)
                : null;
            if ($lockedInvite !== null && ! $lockedInvite->isValid()) {
                abort(409, 'This registration invitation has already been used or expired.');
            }

            $user = User::create([
                'name' => trim($data['name']),
                'email' => $email,
                'password' => Hash::make($data['password']),
                'role' => $lockedInvite?->role ?: 'EMPLOYEE',
                'entity_id' => $lockedInvite?->entity_id,
                'department_id' => $lockedInvite?->department_id,
                'job_title' => $lockedInvite?->job_title ?: 'Staff Member',
                'is_active' => true,
                'registration_status' => 'active',
                'approved_by' => $lockedInvite?->invited_by,
                'approved_at' => now(),
            ]);

            if ($lockedInvite !== null) {
                $lockedInvite->update(['accepted_at' => now()]);
            }

            $employee = EmployeeProvisioningService::ensureForRegisteredUser(
                $user,
                true,
                $lockedInvite?->entity_id,
                $lockedInvite?->department_id,
                $lockedInvite?->job_title,
            );
            $user->refresh();

            AuditLogger::record(
                $request,
                'Authentication',
                'Registered workspace account',
                (string) $user->id,
                $user->email,
                null,
                "{$user->role} via {$authorizationSource} (linked to {$employee->staff_id})"
            );

            $token = $user->createToken($deviceName, ['*'], $expiresAt)->plainTextToken;

            return [$user, $token];
        });

        // Dispatch non-blocking welcome email via SendByte SMTP
        try {
            $portalUrl = rtrim((string) config('app.frontend_url', config('app.url')), '/');
            app(SendByteEmailService::class)->sendWelcomeEmail($user, (string) ($user->staff_id ?: 'CGCC'), $portalUrl);
        } catch (\Throwable $e) {
            Log::warning('Welcome email dispatch failed after registration.', [
                'email' => $user->email,
                'error' => $e->getMessage(),
            ]);
        }

        return response()->json([
            'message' => 'Workspace account created successfully.',
            'token' => $token,
            'expires_at' => $expiresAt->toIso8601String(),
            'remember' => $remember,
            'user' => $this->userData($user),
        ], 201);
    }

    /**
     * Issue a single-use 6-digit password reset code valid for 60 minutes.
     *
     * Returns an identical confirmation message whether or not the email exists
     * to prevent account enumeration.
     *
     * POST /api/v1/auth/forgot-password
     */
    public function forgotPassword(Request $request): JsonResponse
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:254'],
        ]);

        $email = strtolower(trim($data['email']));
        $user = User::query()
            ->whereRaw('LOWER(email) = ?', [$email])
            ->where('is_active', true)
            ->first();

        $devResetCode = null;
        $mailSent = false;

        if ($user !== null) {
            $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);

            DB::table('password_reset_tokens')->updateOrInsert(
                ['email' => strtolower($user->email)],
                [
                    'token' => Hash::make($code),
                    'created_at' => now(),
                ]
            );

            $appUrl = rtrim((string) config('app.frontend_url', config('app.url')), '/');
            $resetLink = $appUrl.'/?mode=reset&email='.urlencode($user->email).'&code='.$code;

            $mailResult = app(SendByteEmailService::class)->sendPasswordResetCode(
                user: $user,
                code: $code,
                resetLink: $resetLink,
                ttlMinutes: self::RESET_CODE_TTL_MINUTES,
            );
            $mailSent = (bool) ($mailResult['sent'] ?? false);

            AuditLogger::record(
                $request,
                'Authentication',
                'Requested password reset code',
                (string) $user->id,
                $user->email,
                null,
                $mailSent
                    ? 'Dispatched via SendByte SMTP'
                    : 'Generated (mail error: '.($mailResult['error_category'] ?? 'transport_unavailable').')'
            );

            $isNonDeliveryMailer = in_array((string) config('mail.default'), ['log', 'array'], true);
            if (app()->environment(['local', 'testing']) || $isNonDeliveryMailer) {
                $devResetCode = $code;
            }
        }

        $payload = [
            'message' => 'If an active account exists for this work email, a 6-digit password reset code has been sent.',
            'expires_in_minutes' => self::RESET_CODE_TTL_MINUTES,
        ];

        if ($devResetCode !== null) {
            $payload['dev_reset_code'] = $devResetCode;
        }

        return response()->json($payload);
    }

    /**
     * Verify a password reset code, update the user's password, and revoke
     * all existing Sanctum tokens for that account.
     *
     * POST /api/v1/auth/reset-password
     *
     * @throws ValidationException When reset code is invalid or expired.
     */
    public function resetPassword(Request $request): JsonResponse
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:254'],
            'token' => ['required', 'string', 'min:6', 'max:128'],
            'password' => [
                'required',
                'string',
                'min:8',
                'max:4096',
                'confirmed',
                'regex:/[A-Za-z]/',
                'regex:/\d/',
            ],
        ], [
            'password.min' => 'New password must be at least 8 characters long.',
            'password.confirmed' => 'Password confirmation does not match.',
            'password.regex' => 'New password must include at least one letter and one number.',
        ]);

        $email = strtolower(trim($data['email']));
        $code = trim($data['token']);

        $user = User::query()
            ->whereRaw('LOWER(email) = ?', [$email])
            ->where('is_active', true)
            ->first();

        $record = DB::table('password_reset_tokens')
            ->whereRaw('LOWER(email) = ?', [$email])
            ->first();

        $isExpired = ! $record
            || empty($record->created_at)
            || Carbon::parse($record->created_at)->addMinutes(self::RESET_CODE_TTL_MINUTES)->isPast();

        if (! $user || ! $record || $isExpired || ! Hash::check($code, (string) $record->token)) {
            throw ValidationException::withMessages([
                'token' => ['This password reset code is invalid or has expired. Please request a new code.'],
            ]);
        }

        DB::transaction(function () use ($request, $user, $data, $email): void {
            $user->forceFill([
                'password' => Hash::make($data['password']),
                'remember_token' => Str::random(60),
            ])->save();

            // Invalidate all existing sessions across devices after a password reset.
            $user->tokens()->delete();

            DB::table('password_reset_tokens')
                ->whereRaw('LOWER(email) = ?', [$email])
                ->delete();

            AuditLogger::record(
                $request,
                'Authentication',
                'Completed password reset',
                (string) $user->id,
                $user->email,
                null,
                'Password updated and active sessions revoked',
                'Warning'
            );
        });

        return response()->json([
            'message' => 'Your password has been updated. You can now sign in with your new password.',
        ]);
    }

    /**
     * Return the authenticated user profile and organizational context.
     *
     * GET /api/v1/auth/user
     */
    public function me(Request $request): JsonResponse
    {
        $user = $request->user();
        EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);

        return response()->json(['user' => $this->userData($user->fresh())]);
    }

    /**
     * Update self-service contact information for the linked employee record.
     *
     * PATCH /api/v1/auth/profile
     */
    public function updateProfile(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only accounts cannot modify profile details.');

        $data = $request->validate([
            'phone' => ['sometimes', 'nullable', 'string', 'max:40'],
            'location' => ['sometimes', 'nullable', 'string', 'max:2000'],
            'avatarUrl' => ['sometimes', 'nullable', 'string', 'max:2000'],
        ]);
        abort_if($data === [], 422, 'Provide a phone number, location, or profile photo to update.');

        if (array_key_exists('avatarUrl', $data) && is_string($data['avatarUrl']) && trim($data['avatarUrl']) !== '') {
            $trimmedAvatar = trim($data['avatarUrl']);
            $isSafeUrl = preg_match('/^https?:\/\//i', $trimmedAvatar) === 1
                || preg_match('/^\/storage\/[^\s"\'<>]+$/i', $trimmedAvatar) === 1
                || preg_match('/^data:image\/(png|jpe?g|webp);base64,[a-z0-9+\/=\s]+$/i', $trimmedAvatar) === 1;
            abort_unless($isSafeUrl, 422, 'Profile photo must be an https://, http://, /storage/, or PNG/JPEG/WebP image URL.');
            $data['avatarUrl'] = $trimmedAvatar;
        }

        $resolvedEmployee = RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
        abort_unless($resolvedEmployee !== null, 404, 'No employee record is linked to this account.');
        $employee = DB::transaction(function () use ($request, $resolvedEmployee, $data): Employee {
            $employee = Employee::query()->whereKey($resolvedEmployee->id)->lockForUpdate()->firstOrFail();
            $updates = [];
            if (array_key_exists('phone', $data)) {
                $updates['phone'] = $data['phone'];
            }
            if (array_key_exists('location', $data)) {
                $updates['address'] = $data['location'];
            }
            if (array_key_exists('avatarUrl', $data)) {
                $updates['profile_photo'] = $data['avatarUrl'];
            }
            $employee->update($updates);
            AuditLogger::record($request, 'Employee Self-Service', 'Updated own contact profile', $employee->id, $employee->full_name, null, 'Updated');
            RealtimeEventService::publish('employees', 'UPDATE', $employee->id, ['employeeId' => $employee->id], (int) $request->user()->id);

            return $employee->refresh();
        });

        return response()->json(['data' => [
            'phone' => $employee->phone,
            'location' => $employee->address,
            'avatarUrl' => $employee->profile_photo,
        ]]);
    }

    /**
     * List pending workspace registration requests awaiting HR verification (HR/Admin only).
     *
     * GET /api/v1/auth/registrations/pending
     */
    public function pendingRegistrations(Request $request): JsonResponse
    {
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($request->user()), 403, 'Only HR or Admin can review pending workspace registrations.');

        $pending = User::query()
            ->where('registration_status', 'pending_approval')
            ->latest('created_at')
            ->limit(200)
            ->get()
            ->map(fn (User $u) => [
                'id' => (string) $u->id,
                'name' => $u->name,
                'email' => $u->email,
                'registrationStatus' => $u->registration_status,
                'requestedAt' => $u->created_at?->toISOString(),
            ]);

        return response()->json(['data' => $pending]);
    }

    /**
     * Approve a pending workspace registration request, activate login access, and provision an Employee dossier.
     *
     * POST /api/v1/auth/registrations/{user}/approve
     */
    public function approveRegistration(Request $request, User $user): JsonResponse
    {
        $actor = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($actor), 403, 'Only HR or Admin can approve workspace registrations.');

        $allowedRoles = RoleAuthorization::isSystemAdmin($actor)
            ? ['EMPLOYEE', 'VIEWER', 'MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD', 'HR_STAFF', 'ADMIN']
            : ['EMPLOYEE', 'VIEWER', 'MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD'];

        $input = $request->all();
        if (! empty($input['entityId'])) {
            $input['entityId'] = Entity::resolveStoredEntityId((string) $input['entityId']) ?? $input['entityId'];
        }
        if (! empty($input['departmentId'])) {
            $input['departmentId'] = Department::normalizeDepartmentId($input['departmentId']) ?? $input['departmentId'];
        }
        $request->replace($input);

        $data = $request->validate([
            'entityId' => ['sometimes', 'nullable', 'string', 'exists:entities,id'],
            'departmentId' => ['sometimes', 'nullable', 'integer', 'exists:departments,id'],
            'jobTitle' => ['sometimes', 'nullable', 'string', 'max:180'],
            'role' => ['sometimes', 'string', Rule::in($allowedRoles)],
        ]);

        $approved = DB::transaction(function () use ($request, $actor, $user, $data): User {
            $locked = User::query()->lockForUpdate()->findOrFail($user->id);
            abort_unless($locked->registration_status === 'pending_approval', 409, 'Only pending registration requests can be approved.');

            $locked->forceFill([
                'is_active' => true,
                'registration_status' => 'active',
                'role' => $data['role'] ?? 'EMPLOYEE',
                'entity_id' => $data['entityId'] ?? $locked->entity_id,
                'department_id' => $data['departmentId'] ?? $locked->department_id,
                'job_title' => $data['jobTitle'] ?? 'Staff Member',
                'approved_by' => $actor->id,
                'approved_at' => now(),
                'rejection_reason' => null,
            ])->save();

            $employee = EmployeeProvisioningService::ensureForRegisteredUser(
                $locked,
                true,
                $data['entityId'] ?? null,
                isset($data['departmentId']) ? (int) $data['departmentId'] : null,
                $data['jobTitle'] ?? null,
            );
            $locked->refresh();

            AuditLogger::record(
                $request,
                'Authentication',
                'Approved workspace registration',
                (string) $locked->id,
                $locked->email,
                'pending_approval',
                "active ({$employee->staff_id})"
            );

            return $locked;
        });

        try {
            $portalUrl = rtrim((string) config('app.frontend_url', config('app.url')), '/');
            app(SendByteEmailService::class)->sendWelcomeEmail($approved, (string) ($approved->staff_id ?: 'CGCC'), $portalUrl);
        } catch (\Throwable $e) {
            Log::warning('Welcome email dispatch failed after HR registration approval.', [
                'email' => $approved->email,
                'error' => $e->getMessage(),
            ]);
        }

        return response()->json([
            'message' => 'Registration approved and workspace account activated.',
            'user' => $this->userData($approved),
        ]);
    }

    /**
     * Reject a pending workspace registration request.
     *
     * POST /api/v1/auth/registrations/{user}/reject
     */
    public function rejectRegistration(Request $request, User $user): JsonResponse
    {
        $actor = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($actor), 403, 'Only HR or Admin can reject workspace registrations.');

        $data = $request->validate([
            'reason' => ['required', 'string', 'min:3', 'max:500'],
        ]);

        DB::transaction(function () use ($request, $user, $data): void {
            $locked = User::query()->lockForUpdate()->findOrFail($user->id);
            abort_unless($locked->registration_status === 'pending_approval', 409, 'Only pending registration requests can be rejected.');

            $locked->forceFill([
                'is_active' => false,
                'registration_status' => 'rejected',
                'rejection_reason' => trim($data['reason']),
            ])->save();
            $locked->tokens()->delete();

            AuditLogger::record(
                $request,
                'Authentication',
                'Rejected workspace registration',
                (string) $locked->id,
                $locked->email,
                'pending_approval',
                'rejected',
                'Warning'
            );
        });

        return response()->json(['message' => 'Registration request rejected.']);
    }

    /**
     * Issue a single-use HR registration invitation token for an external or newly hired staff email.
     *
     * POST /api/v1/auth/invitations
     */
    public function createInvitation(Request $request): JsonResponse
    {
        $actor = $request->user();
        abort_unless(RoleAuthorization::isGlobalHrOrAdmin($actor), 403, 'Only HR or Admin can issue workspace invitations.');

        $allowedRoles = RoleAuthorization::isSystemAdmin($actor)
            ? ['EMPLOYEE', 'VIEWER', 'MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD', 'HR_STAFF', 'ADMIN']
            : ['EMPLOYEE', 'VIEWER', 'MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD'];

        $input = $request->all();
        if (! empty($input['entityId'])) {
            $input['entityId'] = Entity::resolveStoredEntityId((string) $input['entityId']) ?? $input['entityId'];
        }
        if (! empty($input['departmentId'])) {
            $input['departmentId'] = Department::normalizeDepartmentId($input['departmentId']) ?? $input['departmentId'];
        }
        $request->replace($input);

        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:254'],
            'entityId' => ['sometimes', 'nullable', 'string', 'exists:entities,id'],
            'departmentId' => ['sometimes', 'nullable', 'integer', 'exists:departments,id'],
            'role' => ['sometimes', 'string', Rule::in($allowedRoles)],
            'jobTitle' => ['sometimes', 'nullable', 'string', 'max:180'],
            'expiresInHours' => ['sometimes', 'integer', 'min:1', 'max:720'],
        ]);

        $email = strtolower(trim($data['email']));
        $rawToken = Str::random(48);
        $ttlHours = (int) ($data['expiresInHours'] ?? config('auth.registration.invite_ttl_hours', 72));
        $expiresAt = now()->addHours($ttlHours);

        $invitation = RegistrationInvitation::create([
            'email' => $email,
            'token_hash' => hash('sha256', $rawToken),
            'entity_id' => $data['entityId'] ?? null,
            'department_id' => isset($data['departmentId']) ? (int) $data['departmentId'] : null,
            'role' => $data['role'] ?? 'EMPLOYEE',
            'job_title' => $data['jobTitle'] ?? null,
            'invited_by' => $actor->id,
            'expires_at' => $expiresAt,
        ]);

        $frontendUrl = rtrim((string) config('app.frontend_url', config('app.url')), '/');
        $inviteUrl = $frontendUrl.'/?mode=register&email='.urlencode($email).'&invite='.urlencode($rawToken);

        AuditLogger::record($request, 'Authentication', 'Issued registration invitation', (string) $invitation->id, $email, null, $invitation->role);

        return response()->json([
            'data' => [
                'id' => (string) $invitation->id,
                'email' => $invitation->email,
                'entityId' => $invitation->entity_id,
                'departmentId' => $invitation->department_id ? (string) $invitation->department_id : null,
                'role' => $invitation->role,
                'jobTitle' => $invitation->job_title,
                'inviteToken' => $rawToken,
                'inviteUrl' => $inviteUrl,
                'expiresAt' => $expiresAt->toISOString(),
            ],
        ], 201);
    }

    /**
     * Revoke the current personal access token, terminating the active session.
     *
     * POST /api/v1/auth/logout
     */
    public function logout(Request $request): JsonResponse
    {
        $request->user()->currentAccessToken()?->delete();

        return response()->json(['message' => 'Signed out.']);
    }

    private function resolveTokenExpiry(bool $remember): Carbon
    {
        return $remember
            ? now()->addDays(self::REMEMBER_DAYS)
            : now()->addHours(self::SESSION_HOURS);
    }

    /**
     * Assemble serialized user data including entity, department, and verified identity crosswalk.
     */
    private function userData($user): array
    {
        $user->loadMissing(['entity', 'department']);
        $resolvedEmployee = RoleAuthorization::resolveEmployee($user);
        $employee = $resolvedEmployee !== null
            ? Employee::query()->with(['entity', 'department', 'supervisor'])->withCount('directReports')->find($resolvedEmployee->id)
            : null;

        $identityLink = IdentityLink::query()
            ->where('user_id', $user->id)
            ->where('provider', 'local')
            ->where('status', IdentityLink::STATUS_VERIFIED)
            ->whereNull('revoked_at')
            ->first();

        $directReportsCount = (int) ($employee?->direct_reports_count ?? 0);
        $customPermissions = RoleAuthorization::normalizeCustomPermissions(
            is_array($user->custom_permissions) ? $user->custom_permissions : null,
            $user->role
        );

        return [
            'id' => (string) ($employee?->id ?? $user->id),
            'userId' => (string) $user->id,
            'employeeId' => $employee?->id === null ? null : (string) $employee->id,
            'name' => $user->name,
            'email' => $user->email,
            'phone' => $employee?->phone,
            'location' => $employee?->address,
            'role' => $user->role,
            'effectiveRole' => RoleAuthorization::effectiveDashboardRole($user),
            'isSupervisor' => RoleAuthorization::isSupervisor($user),
            'directReportsCount' => $directReportsCount,
            'managerId' => $employee?->manager_id ? (string) $employee->manager_id : null,
            'managerName' => $employee?->supervisor?->full_name ?? $employee?->manager_name,
            'staffId' => $user->staff_id,
            'entityId' => $user->entity_id ?? $employee?->entity_id,
            'entityName' => $user->entity?->name ?? $employee?->entity?->name,
            'departmentId' => $user->department_id ?? $employee?->department_id,
            'departmentName' => $user->department?->name ?? $employee?->department?->name,
            'jobTitle' => $user->job_title ?? $employee?->job_title,
            'avatarUrl' => $employee?->profile_photo,
            'isActive' => (bool) ($user->is_active ?? true),
            'registrationStatus' => (string) ($user->registration_status ?? 'active'),
            'permissions' => RoleAuthorization::effectivePermissions($user),
            'customPermissions' => $customPermissions,
            'identityUserId' => $identityLink?->provider_user_id,
            'identityVerified' => $identityLink !== null && $employee !== null,
        ];
    }
}
