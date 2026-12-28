<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Str;

class Entity extends Model
{
    public $incrementing = false;

    protected $keyType = 'string';

    protected $fillable = [
        'id', 'name', 'short_code', 'country_code', 'currency', 'timezone',
        'tax_rule_set_code', 'weekend_days', 'probation_months',
        'description', 'head_of_entity', 'is_active',
    ];

    protected function casts(): array
    {
        return [
            'is_active' => 'boolean',
            'weekend_days' => 'array',
            'probation_months' => 'integer',
        ];
    }

    public function departments(): HasMany
    {
        return $this->hasMany(Department::class);
    }

    public function employees(): HasMany
    {
        return $this->hasMany(Employee::class, 'entity_id', 'id');
    }

    /**
     * Normalize entity ID between string slug (e.g. 'entity-cgcc') and database ID ('CGCC').
     */
    public static function normalizeEntityId(?string $entityId): ?string
    {
        if (empty($entityId) || $entityId === 'all') {
            return null;
        }
        $trimmed = trim($entityId);
        $upper = strtoupper($trimmed);
        if ($upper === 'CGCC' || $upper === 'ENTITY-CGCC') return 'CGCC';
        if ($upper === 'CSOG' || $upper === 'ENTITY-CSOG') return 'CSOG';
        if ($upper === 'HOLDINGS' || $upper === 'ENTITY-HOLDINGS' || $upper === 'CH') return 'HOLDINGS';
        return $trimmed;
    }

    /**
     * Resolve an incoming entity identifier, slug, or short code to the actual persisted
     * `entities.id` stored in the database (safe whether the DB uses 'CGCC' or 'entity-cgcc').
     */
    public static function resolveStoredEntityId(?string $entityId): ?string
    {
        if (empty($entityId) || strtolower(trim($entityId)) === 'all') {
            return null;
        }

        $aliases = self::matchingEntityIds($entityId);
        if ($aliases !== []) {
            $stored = self::query()
                ->whereIn('id', $aliases)
                ->orWhereIn('short_code', $aliases)
                ->value('id');
            if ($stored !== null) {
                return (string) $stored;
            }
        }

        $needle = strtolower(trim($entityId));
        $byName = self::query()
            ->whereRaw('LOWER(name) = ? OR LOWER(short_code) = ?', [$needle, $needle])
            ->value('id');

        if ($byName !== null) {
            return (string) $byName;
        }

        return self::normalizeEntityId($entityId) ?? trim($entityId);
    }

    /**
     * Return all equivalent entity identifiers/aliases for a given entity value so
     * queries work consistently whether records store 'CGCC' or 'entity-cgcc'.
     *
     * @return array<int, string>
     */
    public static function matchingEntityIds(?string $entityId): array
    {
        $normalized = self::normalizeEntityId($entityId);
        if ($normalized === null) {
            return [];
        }

        $aliases = match ($normalized) {
            'CGCC' => ['CGCC', 'entity-cgcc', 'ENTITY-CGCC', 'cgcc'],
            'CSOG' => ['CSOG', 'entity-csog', 'ENTITY-CSOG', 'csog'],
            'HOLDINGS' => ['HOLDINGS', 'entity-holdings', 'ENTITY-HOLDINGS', 'CH', 'Holdings', 'holdings'],
            default => [$normalized],
        };

        $trimmed = trim((string) $entityId);
        if ($trimmed !== '' && ! in_array($trimmed, $aliases, true)) {
            $aliases[] = $trimmed;
        }

        return array_values(array_unique($aliases));
    }

    public static function sameEntity(?string $left, ?string $right): bool
    {
        $a = self::normalizeEntityId($left);
        $b = self::normalizeEntityId($right);
        if ($a === null || $b === null) {
            return false;
        }

        return strcasecmp($a, $b) === 0;
    }

    protected static function booted(): void
    {
        static::creating(function (self $entity) {
            if (! $entity->id) {
                $entity->id = strtoupper($entity->short_code ?: (string) Str::uuid());
            }
        });
    }
}
