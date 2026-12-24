<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Audit;

use DateTimeImmutable;

final readonly class AuditEntry
{
    /**
     * @param  array<string, mixed>|null  $before
     * @param  array<string, mixed>|null  $after
     * @param  array<string, mixed>  $metadata
     */
    public function __construct(
        public string $id,
        public string $entityType,
        public string $entityId,
        public string $action,
        public string $actorId,
        public DateTimeImmutable $occurredAt,
        public ?array $before = null,
        public ?array $after = null,
        public ?string $reason = null,
        public array $metadata = [],
    ) {}
}
