<?php

declare(strict_types=1);

namespace App\Domain\Payroll\ValueObjects;

enum PayRunStatus: string
{
    case Draft = 'draft';
    case InReview = 'in_review';
    case Approved = 'approved';
    case Finalized = 'finalized';
    case Disbursed = 'disbursed';

    public function isMutable(): bool
    {
        return $this === self::Draft;
    }

    public function isLocked(): bool
    {
        return match ($this) {
            self::Finalized, self::Disbursed => true,
            default => false,
        };
    }

    public function canTransitionTo(self $next): bool
    {
        return match ($this) {
            self::Draft => $next === self::InReview,
            self::InReview => $next === self::Approved || $next === self::Draft,
            self::Approved => $next === self::Finalized || $next === self::Draft,
            self::Finalized => $next === self::Disbursed,
            self::Disbursed => false,
        };
    }
}
