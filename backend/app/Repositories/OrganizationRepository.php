<?php

namespace App\Repositories;

use App\Models\Department;
use App\Models\Entity;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Validation\ValidationException;

/**
 * Data access layer for company entities and departments.
 */
class OrganizationRepository
{
    /** @return Collection<int, Entity> */
    public function listEntities(?string $restrictedEntityId = null): Collection
    {
        $aliases = $restrictedEntityId !== null ? Entity::matchingEntityIds($restrictedEntityId) : [];

        return Entity::query()
            ->withCount('departments')
            ->when($aliases !== [], fn ($query) => $query->whereIn('id', $aliases))
            ->orderBy('name')
            ->get();
    }

    public function findEntity(string $entityId): ?Entity
    {
        $aliases = Entity::matchingEntityIds($entityId);
        if ($aliases !== []) {
            return Entity::query()->whereIn('id', $aliases)->first();
        }

        return Entity::query()->whereKey($entityId)->first();
    }

    /** @return Collection<int, Department> */
    public function listDepartments(?string $entityId = null, bool $activeOnly = false, ?int $restrictedDepartmentId = null): Collection
    {
        $query = Department::query()->with('entity');

        if ($entityId !== null && trim($entityId) !== '' && strtolower(trim($entityId)) !== 'all') {
            $aliases = Entity::matchingEntityIds($entityId);
            if ($aliases !== []) {
                $query->whereIn('entity_id', $aliases);
            } else {
                $query->where('entity_id', trim($entityId));
            }
        }

        if ($restrictedDepartmentId !== null) {
            $query->whereKey($restrictedDepartmentId);
        }

        if ($activeOnly) {
            $query->where('is_active', true);
        }

        return $query->orderBy('name')->limit(500)->get();
    }

    public function findDepartment(int|string $departmentId): ?Department
    {
        $normalized = Department::normalizeDepartmentId($departmentId);
        if (! is_numeric($normalized)) {
            return null;
        }

        return Department::query()->with('entity')->whereKey((int) $normalized)->first();
    }

    /**
     * Enforce that a department belongs to the specified entity, failing with 422 otherwise.
     *
     * @throws ValidationException
     */
    public function assertDepartmentBelongsToEntity(int|string $departmentId, string $entityId): Department
    {
        $department = $this->findDepartment($departmentId);
        if ($department === null || ! Entity::sameEntity((string) $department->entity_id, $entityId)) {
            throw ValidationException::withMessages([
                'departmentId' => ['The selected department does not belong to the selected entity.'],
            ]);
        }

        return $department;
    }
}
