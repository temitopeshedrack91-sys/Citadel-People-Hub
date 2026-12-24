<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Audit;

interface AuditTrailInterface
{
    /**
     * @param  array<string, mixed>|null  $before
     * @param  array<string, mixed>|null  $after
     * @param  array<string, mixed>  $metadata
     */
    public function record(
        string $entityType,
        string $entityId,
        string $action,
        string $actorId,
        ?array $before = null,
        ?array $after = null,
        ?string $reason = null,
        array $metadata = [],
    ): AuditEntry;

    /**
     * @return list<AuditEntry>
     */
    public function forEntity(string $entityType, string $entityId): array;

    /**
     * @return list<AuditEntry>
     */
    public function all(): array;
}
