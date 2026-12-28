<?php

/**
 * ============================================================
 * PROJECT: Citadel People Hub
 *
 * ORIGINAL AUTHOR: Vincent Agber
 * GITHUB: https://github.com/vincentagber
 * REPOSITORY: https://github.com/vincentagber/Citadel-People-Hub
 *
 * COPYRIGHT: © 2026 Vincent Agber
 * ALL RIGHTS RESERVED.
 *
 * This software is the intellectual property of Vincent Agber.
 *
 * Unauthorized reproduction, redistribution, or modification
 * of this software is prohibited except as expressly permitted
 * by the applicable licence or written authorization.
 *
 * For licensing and modification permissions, contact:
 * vincent.agber@citadel.org
 *
 * ============================================================
 */

namespace App\Support;

use App\Models\Employee;
use App\Models\User;
use App\Services\EmployeeHierarchyService;
use Illuminate\Database\Eloquent\Builder;

/**
 * Centralized server-side RBAC and organizational/hierarchy scoping.
 *
 * Enforces strict separation between:
 * - Global HR / Admin roles (all employees, all leave stages, all reporting tools)
 * - Manager / Supervisor roles (own profile + reporting team from Phase 1 hierarchy; NO HR reports or cross-team access)
 * - Employee self-service roles (own profile, leave balance, leave history)
 * - Read-only Viewer roles
 */
class RoleAuthorization
{
    public static function canonical(?string $role): ?string
    {
        return match (strtoupper(trim($role ?? ''))) {
            'ADMIN', 'SYSTEM_ADMIN', 'SYSADMIN', 'SUPER_ADMIN' => 'ADMIN',
            'HR_STAFF', 'HR', 'HR_MANAGER', 'PCCM_SUPER_ADMIN' => 'HR_STAFF',
            'MANAGER', 'BUSINESS_HEAD', 'DEPARTMENT_HEAD' => 'MANAGER',
            'EMPLOYEE', 'STAFF', 'USER' => 'EMPLOYEE',
            'VIEWER', 'AUDITOR', 'READONLY', 'GUEST' => 'VIEWER',
            default => null,
        };
    }

    /**
     * Returns true strictly for organization-wide HR and Admin roles.
     * Explicitly excludes line managers, DEPARTMENT_HEAD, BUSINESS_HEAD, EMPLOYEE, and VIEWER.
     */
    public static function isGlobalHrOrAdmin(User $user): bool
    {
        return in_array(strtoupper(trim($user->role ?? '')), [
            'ADMIN',
            'SYSTEM_ADMIN',
            'SYSADMIN',
            'SUPER_ADMIN',
            'HR_STAFF',
            'HR',
            'HR_MANAGER',
            'PCCM_SUPER_ADMIN',
        ], true);
    }

    public static function isSystemAdmin(User $user): bool
    {
        return in_array(strtoupper(trim($user->role ?? '')), [
            'ADMIN',
            'SYSTEM_ADMIN',
            'SYSADMIN',
            'SUPER_ADMIN',
        ], true);
    }

    public static function isExplicitManagerRole(User $user): bool
    {
        return in_array(strtoupper(trim($user->role ?? '')), [
            'MANAGER',
            'DEPARTMENT_HEAD',
            'BUSINESS_HEAD',
        ], true);
    }

    /**
     * Resolve the linked Employee record for an authenticated User by staff_id,
     * falling back to case-insensitive email match when staff_id is unset.
     */
    public static function resolveEmployee(User $user): ?Employee
    {
        if (! empty($user->staff_id)) {
            $emp = Employee::query()->where('staff_id', $user->staff_id)->first();
            if ($emp !== null) {
                return $emp;
            }
        }

        if (! empty($user->email)) {
            return Employee::query()
                ->whereRaw('LOWER(email) = ?', [strtolower(trim((string) $user->email))])
                ->first();
        }

        return null;
    }

    /**
     * A user acts as a manager if they hold a manager role OR have direct reports in Phase 1 hierarchy.
     */
    public static function isSupervisor(User $user): bool
    {
        if (self::isGlobalHrOrAdmin($user)) {
            return false;
        }

        if (self::isExplicitManagerRole($user)) {
            return true;
        }

        $employee = self::resolveEmployee($user);
        if ($employee === null) {
            return false;
        }

        return Employee::query()->where('manager_id', (string) $employee->id)->exists();
    }

    public static function effectiveDashboardRole(User $user): string
    {
        if (self::isGlobalHrOrAdmin($user)) {
            return 'HR';
        }
        if (self::isSupervisor($user)) {
            return 'MANAGER';
        }
        if (self::canonical($user->role) === 'VIEWER') {
            return 'VIEWER';
        }

        return 'EMPLOYEE';
    }

    public static function canManageEmployeeRecords(User $user): bool
    {
        return self::isGlobalHrOrAdmin($user)
            || in_array(strtoupper(trim($user->role ?? '')), ['DEPARTMENT_HEAD', 'BUSINESS_HEAD'], true);
    }

    public static function canViewSensitiveEmployeeData(User $user): bool
    {
        return self::isGlobalHrOrAdmin($user);
    }

    /** @return Builder<Employee> */
    public static function visibleEmployees(User $user): Builder
    {
        $query = Employee::query();
        $rawRole = strtoupper(trim($user->role ?? ''));

        if (self::isGlobalHrOrAdmin($user)) {
            return $query;
        }

        $selfEmployee = self::resolveEmployee($user);

        if (in_array($rawRole, ['VIEWER', 'AUDITOR', 'READONLY', 'GUEST'], true)) {
            return $selfEmployee !== null
                ? $query->where('employees.id', $selfEmployee->id)
                : $query->whereRaw('1 = 0');
        }

        if ($rawRole === 'MANAGER' || (self::canonical($rawRole) === 'EMPLOYEE' && self::isSupervisor($user))) {
            if ($selfEmployee === null) {
                return $query->whereRaw('1 = 0');
            }
            $hierarchy = app(EmployeeHierarchyService::class);
            $allowedIds = array_values(array_unique(array_merge(
                [(int) $selfEmployee->id],
                $hierarchy->getSubtreeEmployeeIds((int) $selfEmployee->id)
            )));

            return $query->whereIn('employees.id', $allowedIds);
        }

        if ($rawRole === 'BUSINESS_HEAD') {
            $effectiveEntityId = $user->entity_id ?? $selfEmployee?->entity_id;
            $entityMatches = $effectiveEntityId !== null ? \App\Models\Entity::matchingEntityIds($effectiveEntityId) : [];
            $subtreeIds = $selfEmployee !== null
                ? array_values(array_unique(array_merge(
                    [(int) $selfEmployee->id],
                    app(EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $selfEmployee->id)
                )))
                : [];

            if ($entityMatches === [] && $subtreeIds === []) {
                return $query->whereRaw('1 = 0');
            }

            return $query->where(function ($sub) use ($entityMatches, $subtreeIds) {
                if ($entityMatches !== []) {
                    $sub->whereIn('employees.entity_id', $entityMatches);
                }
                if ($subtreeIds !== []) {
                    $sub->orWhereIn('employees.id', $subtreeIds);
                }
            });
        }

        if ($rawRole === 'DEPARTMENT_HEAD') {
            $effectiveDeptId = $user->department_id ?? $selfEmployee?->department_id;
            $subtreeIds = $selfEmployee !== null
                ? array_values(array_unique(array_merge(
                    [(int) $selfEmployee->id],
                    app(EmployeeHierarchyService::class)->getSubtreeEmployeeIds((int) $selfEmployee->id)
                )))
                : [];

            if ($effectiveDeptId === null && $subtreeIds === []) {
                return $query->whereRaw('1 = 0');
            }

            return $query->where(function ($sub) use ($effectiveDeptId, $subtreeIds) {
                if ($effectiveDeptId !== null) {
                    $sub->where('employees.department_id', $effectiveDeptId);
                }
                if ($subtreeIds !== []) {
                    $sub->orWhereIn('employees.id', $subtreeIds);
                }
            });
        }

        if (self::canonical($rawRole) === 'EMPLOYEE') {
            return $selfEmployee !== null
                ? $query->where('employees.id', (int) $selfEmployee->id)
                : $query->whereRaw('1 = 0');
        }

        return $query->whereRaw('1 = 0');
    }

    /**
     * Resolve employee IDs whose leave balances/requests/calendar are visible to $user.
     * Returns null when caller has global HR/Admin visibility.
     *
     * @return array<int, int>|null
     */
    public static function visibleLeaveEmployeeIds(User $user): ?array
    {
        if (self::isGlobalHrOrAdmin($user)) {
            return null;
        }

        if (self::canonical($user->role) === 'VIEWER') {
            return [];
        }

        $selfEmployee = self::resolveEmployee($user);

        if (self::isSupervisor($user)) {
            if ($selfEmployee !== null) {
                $hierarchy = app(EmployeeHierarchyService::class);
                $teamIds = $hierarchy->getSubtreeEmployeeIds((int) $selfEmployee->id);

                if ($teamIds !== [] || strtoupper(trim($user->role ?? '')) === 'MANAGER') {
                    return array_values(array_unique(array_merge([(int) $selfEmployee->id], $teamIds)));
                }
            }

            $ancestorIds = $selfEmployee !== null ? self::ancestorEmployeeIds($selfEmployee) : [];

            $rawRole = strtoupper(trim($user->role ?? ''));
            if ($rawRole === 'DEPARTMENT_HEAD') {
                $effectiveDeptId = $user->department_id ?? $selfEmployee?->department_id;
                $ids = $effectiveDeptId !== null
                    ? Employee::query()
                        ->where('department_id', $effectiveDeptId)
                        ->when($ancestorIds !== [], fn ($q) => $q->whereNotIn('id', $ancestorIds))
                        ->pluck('id')
                        ->map(fn ($id) => (int) $id)
                        ->all()
                    : [];
                if ($selfEmployee !== null) {
                    $ids[] = (int) $selfEmployee->id;
                }

                return array_values(array_unique($ids));
            }
            if ($rawRole === 'BUSINESS_HEAD') {
                $effectiveEntityId = $user->entity_id ?? $selfEmployee?->entity_id;
                $entityMatches = $effectiveEntityId !== null ? \App\Models\Entity::matchingEntityIds($effectiveEntityId) : [];
                $ids = $entityMatches === []
                    ? []
                    : Employee::query()
                        ->whereIn('entity_id', $entityMatches)
                        ->when($ancestorIds !== [], fn ($q) => $q->whereNotIn('id', $ancestorIds))
                        ->pluck('id')
                        ->map(fn ($id) => (int) $id)
                        ->all();
                if ($selfEmployee !== null) {
                    $ids[] = (int) $selfEmployee->id;
                }

                return array_values(array_unique($ids));
            }

            return $selfEmployee !== null ? [(int) $selfEmployee->id] : [];
        }

        return $selfEmployee !== null ? [(int) $selfEmployee->id] : [];
    }

    /**
     * Collect upward reporting-chain ancestor IDs for an employee to prevent supervisory actions on superiors.
     *
     * @return array<int, int>
     */
    private static function ancestorEmployeeIds(Employee $employee): array
    {
        $ancestors = [];
        $currentManagerId = $employee->manager_id;
        $depth = 0;

        while ($currentManagerId !== null && $currentManagerId !== '' && is_numeric($currentManagerId) && $depth < 20) {
            $mgrId = (int) $currentManagerId;
            if ($mgrId === (int) $employee->id || in_array($mgrId, $ancestors, true)) {
                break;
            }
            $ancestors[] = $mgrId;
            $parent = Employee::query()->select(['id', 'manager_id'])->find($mgrId);
            $currentManagerId = $parent?->manager_id;
            $depth++;
        }

        return $ancestors;
    }

    public static function canManageEmployee(User $user, Employee $employee): bool
    {
        if (! self::canManageEmployeeRecords($user)) {
            return false;
        }

        if (! self::isGlobalHrOrAdmin($user)) {
            $selfEmployee = self::resolveEmployee($user);
            if ($selfEmployee !== null && in_array((int) $employee->id, self::ancestorEmployeeIds($selfEmployee), true)) {
                return false;
            }
        }

        $selfEmployee = self::resolveEmployee($user);

        return match (strtoupper(trim($user->role ?? ''))) {
            'BUSINESS_HEAD' => ($user->entity_id ?? $selfEmployee?->entity_id) !== null
                && \App\Models\Entity::sameEntity($employee->entity_id, $user->entity_id ?? $selfEmployee?->entity_id),
            'DEPARTMENT_HEAD' => ($user->department_id ?? $selfEmployee?->department_id) !== null
                && $employee->department_id !== null
                && (int) $employee->department_id === (int) ($user->department_id ?? $selfEmployee?->department_id),
            default => true,
        };
    }

    public static function canManageEmployeeScope(User $user, ?string $entityId, ?int $departmentId): bool
    {
        if (! self::canManageEmployeeRecords($user)) {
            return false;
        }

        $selfEmployee = self::resolveEmployee($user);

        return match (strtoupper(trim($user->role ?? ''))) {
            'BUSINESS_HEAD' => ($user->entity_id ?? $selfEmployee?->entity_id) !== null
                && $entityId !== null
                && \App\Models\Entity::sameEntity($entityId, $user->entity_id ?? $selfEmployee?->entity_id),
            'DEPARTMENT_HEAD' => ($user->department_id ?? $selfEmployee?->department_id) !== null
                && $departmentId !== null
                && (int) $departmentId === (int) ($user->department_id ?? $selfEmployee?->department_id),
            default => true,
        };
    }
}
