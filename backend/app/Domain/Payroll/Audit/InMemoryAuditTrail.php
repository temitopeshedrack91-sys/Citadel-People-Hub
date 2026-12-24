<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Audit;

use DateTimeImmutable;

final class InMemoryAuditTrail implements AuditTrailInterface
{
    /** @var list<AuditEntry> */
    private array $entries = [];

    private int $seq = 0;

    public function record(
        string $entityType,
        string $entityId,
        string $action,
        string $actorId,
        ?array $before = null,
        ?array $after = null,
        ?string $reason = null,
        array $metadata = [],
    ): AuditEntry {
        $entry = new AuditEntry(
            id: 'AUD-' . str_pad((string) (++$this->seq), 6, '0', STR_PAD_LEFT),
            entityType: $entityType,
            entityId: $entityId,
            action: $action,
            actorId: $actorId,
            occurredAt: new DateTimeImmutable(),
            before: $before,
            after: $after,
            reason: $reason,
            metadata: $metadata,
        );

        $this->entries[] = $entry;

        return $entry;
    }

    public function forEntity(string $entityType, string $entityId): array
    {
        return array_values(array_filter(
            $this->entries,
            static fn (AuditEntry $e): bool => $e->entityType === $entityType && $e->entityId === $entityId,
        ));
    }

    public function all(): array
    {
        return $this->entries;
    }
}
