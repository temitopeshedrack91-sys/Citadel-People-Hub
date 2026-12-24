<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Rules;

use App\Domain\Payroll\ValueObjects\Money;

/**
 * A single progressive annual tax band.
 * Band width is expressed as annual taxable income slice (`bandWidthAnnual`),
 * or null for the open-ended top bracket.
 */
final readonly class TaxBracket
{
    public function __construct(
        public ?Money $bandWidthAnnual,
        public string $rate, // Decimal string e.g. "0.07" for 7%
        public string $label = '',
    ) {}
}
