<?php

namespace App\Services;

use App\Models\Employee;
use App\Models\IdentityLink;
use App\Models\User;
use Illuminate\Support\Facades\DB;

/**
 * EMP-01: Authoritative Employee -> User synchronization service.
 *
 * Ensures every mutation to an Employee master record (HR direct update, Governance
 * transfer/promotion/suspension/profile change approval, or Offboarding finalization)
 * keeps linked login accounts (`users`), organizational placement, email, active state,
 * and Sanctum personal access tokens atomically synchronized.
 */
class EmployeeUserSyncService
{
    /** @var array<int, string> */
    public const ACTIVE_EMPLOYMENT_STATUSES = [
        'Active',
        'Confirmed',
        'Probation',
        'On Leave',
    ];

    /** @var array<int, string> */
    public const REVOKING_EMPLOYMENT_STATUSES = [
        'Suspended',
        'Inactive',
        'Resigned',
        'Terminated',
        'Offboarded',
        'Retired',
    ];

    /**
     * Synchronize all linked User accounts from an updated Employee dossier.
     * Must be called inside (or wraps itself in) a database transaction.
     *
     * @return int Number of User accounts synchronized.
     */
    public static function syncFromEmployee(
        Employee $employee,
        ?string $previousStaffId = null,
        ?string $previousEmail = null,
        bool $reactivateIfActive = false,
    ): int {
        return DB::transaction(function () use ($employee, $previousStaffId, $previousEmail, $reactivateIfActive): int {
            $staffIds = array_values(array_unique(array_filter([
                $previousStaffId ? trim($previousStaffId) : null,
                $employee->staff_id ? trim((string) $employee->staff_id) : null,
            ])));

            $emails = array_values(array_unique(array_filter([
                $previousEmail ? strtolower(trim($previousEmail)) : null,
                $employee->email ? strtolower(trim((string) $employee->email)) : null,
            ])));

            $linkedUserIdsFromIdentity = IdentityLink::query()
                ->where('employee_id', $employee->id)
                ->whereNull('revoked_at')
                ->pluck('user_id')
                ->map(fn ($id) => (int) $id)
                ->all();

            if ($staffIds === [] && $emails === [] && $linkedUserIdsFromIdentity === []) {
                return 0;
            }

            $users = User::query()
                ->where(function ($query) use ($staffIds, $emails, $linkedUserIdsFromIdentity): void {
                    if ($staffIds !== []) {
                        $query->orWhereIn('staff_id', $staffIds);
                    }
                    foreach ($emails as $email) {
                        $query->orWhereRaw('LOWER(email) = ?', [$email]);
                    }
                    if ($linkedUserIdsFromIdentity !== []) {
                        $query->orWhereIn('id', $linkedUserIdsFromIdentity);
                    }
                })
                ->lockForUpdate()
                ->get();

            $status = trim((string) $employee->status);
            $shouldDeactivate = ! in_array($status, self::ACTIVE_EMPLOYMENT_STATUSES, true);
            $newEmail = $employee->email ? strtolower(trim((string) $employee->email)) : null;

            foreach ($users as $user) {
                $updates = [
                    'staff_id' => $employee->staff_id,
                    'entity_id' => $employee->entity_id,
                    'department_id' => $employee->department_id,
                    'job_title' => $employee->job_title,
                ];

                if (! empty($employee->full_name)) {
                    $updates['name'] = $employee->full_name;
                }

                // Safely synchronize email without colliding with a different user account
                if ($newEmail !== null && $newEmail !== '' && strtolower((string) $user->email) !== $newEmail) {
                    $emailTaken = User::query()
                        ->whereRaw('LOWER(email) = ?', [$newEmail])
                        ->where('id', '!=', $user->id)
                        ->exists();
                    if (! $emailTaken) {
                        $updates['email'] = $newEmail;
                    }
                }

                if ($shouldDeactivate) {
                    $updates['is_active'] = false;
                } elseif ($reactivateIfActive && ($user->registration_status ?? 'active') === 'active') {
                    $updates['is_active'] = true;
                }

                $user->forceFill($updates)->save();

                if ($shouldDeactivate) {
                    $user->tokens()->delete();
                }
            }

            // Revoke verified identity links on permanent separation (keep link intact on temporary suspension)
            if (in_array($status, ['Inactive', 'Resigned', 'Terminated', 'Offboarded', 'Retired'], true)) {
                IdentityLink::query()
                    ->where('employee_id', $employee->id)
                    ->whereNull('revoked_at')
                    ->update(['revoked_at' => now()]);
            }

            return $users->count();
        });
    }

    /**
     * Immediately deactivate linked user accounts and revoke all Sanctum tokens for an employee.
     */
    public static function deactivateAndRevoke(Employee $employee, ?string $previousStaffId = null, ?string $previousEmail = null): int
    {
        return self::syncFromEmployee($employee, $previousStaffId, $previousEmail, false);
    }
}
