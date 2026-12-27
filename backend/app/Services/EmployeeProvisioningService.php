<?php

namespace App\Services;

use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\Entity;
use App\Models\IdentityLink;
use App\Models\LeavePolicy;
use App\Models\User;
use App\Support\RoleAuthorization;
use Illuminate\Support\Facades\DB;

/**
 * Guarantees every self-registered workspace user has an authoritative Employee
 * dossier, default entity/department placement, staff code, and leave balances
 * so self-service modules (Profile, Avatar, Claims, Leave, Attendance) work immediately.
 */
class EmployeeProvisioningService
{
    /**
     * Ensure an Employee record exists for a user registering an account.
     * Links to an existing Employee by email if present; otherwise provisions one.
     */
    public static function ensureForRegisteredUser(User $user, bool $createIdentityLink = true): Employee
    {
        return DB::transaction(function () use ($user, $createIdentityLink): Employee {
            $email = strtolower(trim((string) $user->email));
            $employee = RoleAuthorization::resolveEmployee($user);

            if ($employee === null) {
                $entity = Entity::query()
                    ->where('is_active', true)
                    ->orderByRaw("CASE WHEN UPPER(short_code) = 'CGCC' THEN 0 ELSE 1 END")
                    ->orderBy('name')
                    ->first();

                if ($entity === null) {
                    $entity = Entity::create([
                        'id' => 'entity-cgcc',
                        'name' => 'Citadel Global Community Church (CGCC)',
                        'short_code' => 'CGCC',
                        'is_active' => true,
                    ]);
                }

                $department = Department::query()
                    ->where('entity_id', $entity->id)
                    ->where('is_active', true)
                    ->orderBy('name')
                    ->first();

                if ($department === null) {
                    $department = Department::create([
                        'entity_id' => $entity->id,
                        'name' => 'General Operations',
                        'code' => strtoupper((string) $entity->short_code).'-GEN',
                        'is_active' => true,
                    ]);
                }

                $staffId = self::generateUniqueStaffId((string) ($entity->short_code ?: 'CGCC'), (int) $user->id);
                [$firstName, $lastName] = self::splitFullName((string) $user->name);

                $employee = Employee::create([
                    'staff_id' => $staffId,
                    'full_name' => trim((string) $user->name) ?: 'Citadel Staff',
                    'first_name' => $firstName,
                    'last_name' => $lastName,
                    'email' => $email,
                    'entity_id' => $entity->id,
                    'department_id' => $department->id,
                    'job_title' => $user->job_title ?: 'Staff Member',
                    'employment_type' => 'Full-Time',
                    'employment_date' => now()->toDateString(),
                    'contract_status' => 'Probation',
                    'status' => 'Active',
                ]);
            }

            $userUpdates = [];
            if (empty($user->staff_id)) {
                $userUpdates['staff_id'] = $employee->staff_id;
            }
            if (empty($user->entity_id) && ! empty($employee->entity_id)) {
                $userUpdates['entity_id'] = $employee->entity_id;
            }
            if (empty($user->department_id) && ! empty($employee->department_id)) {
                $userUpdates['department_id'] = $employee->department_id;
            }
            if (empty($user->job_title) && ! empty($employee->job_title)) {
                $userUpdates['job_title'] = $employee->job_title;
            }
            if ($userUpdates !== []) {
                $user->forceFill($userUpdates)->save();
            }

            if ($createIdentityLink) {
                IdentityLink::query()->firstOrCreate(
                    [
                        'user_id' => $user->id,
                        'provider' => 'local',
                    ],
                    [
                        'employee_id' => $employee->id,
                        'provider_user_id' => (string) $user->id,
                        'status' => IdentityLink::STATUS_VERIFIED,
                        'verification_method' => 'corporate_email_match',
                        'verification_evidence' => $email,
                        'verified_at' => now(),
                        'last_verified_at' => now(),
                    ]
                );
            }

            self::seedDefaultLeaveBalances($employee);

            return $employee;
        });
    }

    /**
     * Self-heals already-registered EMPLOYEE accounts that have no staff_id and no linked
     * Employee dossier (e.g. accounts registered prior to auto-provisioning) without touching
     * intentionally unlinked SYSTEM_ADMIN accounts or pre-linked IdentityLink fixtures.
     */
    public static function ensureForEmployeeUserIfMissing(User $user): ?Employee
    {
        $existing = RoleAuthorization::resolveEmployee($user);
        if ($existing !== null) {
            return $existing;
        }

        if (
            strtoupper(trim((string) $user->role)) === 'EMPLOYEE'
            && empty($user->staff_id)
            && $user->is_active
        ) {
            return self::ensureForRegisteredUser($user, true);
        }

        return null;
    }

    private static function generateUniqueStaffId(string $prefix, int $userId): string
    {
        $cleanPrefix = preg_replace('/[^A-Z0-9]/', '', strtoupper($prefix)) ?: 'CGCC';
        $candidate = sprintf('%s-USR-%03d', $cleanPrefix, max(1, $userId));
        $suffix = 1;
        while (Employee::query()->where('staff_id', $candidate)->exists()) {
            $candidate = sprintf('%s-USR-%03d-%d', $cleanPrefix, max(1, $userId), $suffix);
            $suffix++;
        }

        return $candidate;
    }

    /**
     * @return array{0: string, 1: string}
     */
    private static function splitFullName(string $fullName): array
    {
        $clean = trim(preg_replace('/\s+/', ' ', $fullName) ?? '');
        if ($clean === '') {
            return ['Citadel', 'Staff'];
        }
        $parts = explode(' ', $clean, 2);
        $first = $parts[0];
        $last = isset($parts[1]) && trim($parts[1]) !== '' ? trim($parts[1]) : 'Staff';

        return [$first, $last];
    }

    private static function seedDefaultLeaveBalances(Employee $employee): void
    {
        $year = (int) now()->year;
        $policies = LeavePolicy::query()->where('is_active', true)->get();
        foreach ($policies as $policy) {
            EmployeeLeaveBalance::query()->firstOrCreate(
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
}
