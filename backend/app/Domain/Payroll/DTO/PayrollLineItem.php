<?php

declare(strict_types=1);

namespace App\Domain\Payroll\DTO;

use App\Domain\Payroll\ValueObjects\Money;

final readonly class PayrollLineItem
{
    public const CATEGORY_EARNING = 'earning';
    public const CATEGORY_STATUTORY_DEDUCTION = 'statutory_deduction';
    public const CATEGORY_TAX = 'tax';
    public const CATEGORY_VOLUNTARY_DEDUCTION = 'voluntary_deduction';
    public const CATEGORY_EMPLOYER_CONTRIBUTION = 'employer_contribution';
    public const CATEGORY_RETRO_ADJUSTMENT = 'retro_adjustment';

    public function __construct(
        public string $code,
        public string $label,
        public string $category,
        public Money $amount,
        public bool $taxable = true,
        public ?string $reference = null,
    ) {}
}
