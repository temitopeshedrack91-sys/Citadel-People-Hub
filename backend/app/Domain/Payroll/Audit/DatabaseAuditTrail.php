<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Audit;

use DateTimeImmutable;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Laravel database-backed append-only audit trail writing to `payroll_audit_logs`.
 */
final class DatabaseAuditTrail implements AuditTrailInterface
{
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
        $id = (string) Str::uuid();
        $now = new DateTimeImmutable();

        DB::table('payroll_audit_logs')->insert([
            'id' => $id,
            'entity_type' => $entityType,
            'entity_id' => $entityId,
            'action' => $action,
            'actor_id' => $actorId,
            'before_state' => $before !== null ? json_encode($before, JSON_THROW_ON_ERROR) : null,
            'after_state' => $after !== null ? json_encode($after, JSON_THROW_ON_ERROR) : null,
            'reason' => $reason,
            'metadata' => json_encode($metadata, JSON_THROW_ON_ERROR),
            'occurred_at' => $now->format('Y-m-d H:i:s'),
        ]);

        return new AuditEntry(
            id: $id,
            entityType: $entityType,
            entityId: $entityId,
            action: $action,
            actorId: $actorId,
            occurredAt: $now,
            before: $before,
            after: $after,
            reason: $reason,
            metadata: $metadata,
        );
    }

    public function forEntity(string $entityType, string $entityId): array
    {
        $rows = DB::table('payroll_audit_logs')
            ->where('entity_type', $entityType)
            ->where('entity_id', $entityId)
            ->orderBy('occurred_at')
            ->get();

        return $rows->map(fn ($r) => $this->hydrate($r))->all();
    }

    public function all(): array
    {
        $rows = DB::table('payroll_audit_logs')
            ->orderBy('occurred_at')
            ->get();

        return $rows->map(fn ($r) => $this->hydrate($r))->all();
    }

    private function hydrate(object $row): AuditEntry
    {
        return new AuditEntry(
            id: (string) $row->id,
            entityType: (string) $row->entity_type,
            entityId: (string) $row->entity_id,
            action: (string) $row->action,
            actorId: (string) $row->actor_id,
            occurredAt: new DateTimeImmutable((string) $row->occurred_at),
            before: $row->before_state !== null ? json_decode((string) $row->before_state, true, 512, JSON_THROW_ON_ERROR) : null,
            after: $row->after_state !== null ? json_decode((string) $row->after_state, true, 512, JSON_THROW_ON_ERROR) : null,
            reason: $row->reason !== null ? (string) $row->reason : null,
            metadata: $row->metadata !== null ? json_decode((string) $row->metadata, true, 512, JSON_THROW_ON_ERROR) : [],
        );
    }
}
