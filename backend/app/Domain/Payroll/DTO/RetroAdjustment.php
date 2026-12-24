<?php

declare(strict_types=1);

namespace App\Domain\Payroll\DTO;

use App\Domain\Payroll\ValueObjects\Money;

/**
 * Auditable retroactive correction referencing a prior finalized pay run.
 * Finalized runs are never overwritten; deltas are applied in a subsequent regular
 * or off-cycle adjustment run with full traceability back to `sourcePayRunId`.
 */
final readonly class RetroAdjustment
{
    public function __construct(
        public string $id,
        public string $employeeId,
        public string $sourcePayRunId,
        public string $sourcePeriodCode,
        public string $reason,
        public Money $grossDelta,
        public Money $bhtDelta,
        public bool $taxable,
        public string $createdBy,
    ) {}
}
