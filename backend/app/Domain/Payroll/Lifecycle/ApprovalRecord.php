<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Lifecycle;

use DateTimeImmutable;

final readonly class ApprovalRecord
{
    public const DECISION_APPROVED = 'approved';
    public const DECISION_REJECTED = 'rejected';

    public function __construct(
        public int $stepOrder,
        public string $approverId,
        public string $approverRole,
        public string $decision,
        public DateTimeImmutable $decidedAt,
        public ?string $comment = null,
    ) {}
}
