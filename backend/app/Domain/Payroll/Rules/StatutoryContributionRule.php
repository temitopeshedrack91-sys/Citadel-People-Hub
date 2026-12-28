<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Rules;

use App\Domain\Payroll\ValueObjects\Money;

/**
 * Configurable statutory deduction or employer contribution rule
 * (e.g., Employee Pension 8% of BHT, Employer Pension 10% of BHT,
 * NHF 2.5% of Basic, NHIS, NSITF 1% of Gross).
 */
final readonly class StatutoryContributionRule
{
    public const BASE_BHT = 'bht';
    public const BASE_BASIC = 'basic';
    public const BASE_GROSS = 'gross';
    public const BASE_PERIOD_GROSS = 'period_gross';

    public const SIDE_EMPLOYEE = 'employee';
    public const SIDE_EMPLOYER = 'employer';

    public function __construct(
        public string $code,
        public string $name,
        public string $rate,
        public string $base,
        public string $side,
        public bool $taxDeductible = false,
        public ?string $optInFlag = null,
        public ?Money $annualCap = null,
    ) {}
}
