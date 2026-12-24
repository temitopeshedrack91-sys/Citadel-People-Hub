<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Rules;

use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\RoundingMode;
use DateTimeImmutable;
use InvalidArgumentException;

/**
 * Jurisdiction- and year-versioned tax and statutory rule configuration.
 * Loaded from config/payroll_rules.php or JSON so tax law changes require
 * zero edits to the calculation engine.
 */
final readonly class TaxRuleSet
{
    public const RELIEF_NONE = 'none';
    public const RELIEF_NG_CRA = 'ng_cra';
    public const RELIEF_NG_RENT = 'ng_rent_relief';

    /**
     * @param  list<TaxBracket>  $brackets
     * @param  list<StatutoryContributionRule>  $statutoryRules
     * @param  array<string, mixed>  $reliefParams
     */
    public function __construct(
        public string $code,
        public string $jurisdiction,
        public string $currency,
        public DateTimeImmutable $effectiveFrom,
        public ?DateTimeImmutable $effectiveTo,
        public RoundingMode $roundingMode,
        public string $minimumTaxRate,
        public string $reliefStrategy,
        public array $reliefParams,
        public array $brackets,
        public array $statutoryRules,
        public bool $verifiedByLegal = false,
        public string $notes = '',
    ) {}

    /**
     * Hydrate a TaxRuleSet from a plain PHP config array (or decoded JSON).
     *
     * @param  array<string, mixed>  $data
     */
    public static function fromArray(array $data): self
    {
        $currency = (string) ($data['currency'] ?? 'NGN');

        $brackets = [];
        foreach (($data['brackets'] ?? []) as $row) {
            $width = isset($row['band_width_annual']) && $row['band_width_annual'] !== null
                ? Money::fromMajor((string) $row['band_width_annual'], $currency)
                : null;
            $brackets[] = new TaxBracket(
                bandWidthAnnual: $width,
                rate: (string) $row['rate'],
                label: (string) ($row['label'] ?? ''),
            );
        }

        $statutoryRules = [];
        foreach (($data['statutory_rules'] ?? []) as $row) {
            $cap = isset($row['annual_cap']) && $row['annual_cap'] !== null
                ? Money::fromMajor((string) $row['annual_cap'], $currency)
                : null;
            $statutoryRules[] = new StatutoryContributionRule(
                code: (string) $row['code'],
                name: (string) $row['name'],
                rate: (string) $row['rate'],
                base: (string) $row['base'],
                side: (string) $row['side'],
                taxDeductible: (bool) ($row['tax_deductible'] ?? false),
                optInFlag: isset($row['opt_in_flag']) ? (string) $row['opt_in_flag'] : null,
                annualCap: $cap,
            );
        }

        $effectiveFrom = new DateTimeImmutable((string) $data['effective_from']);
        $effectiveTo = ! empty($data['effective_to']) ? new DateTimeImmutable((string) $data['effective_to']) : null;

        return new self(
            code: (string) $data['code'],
            jurisdiction: (string) $data['jurisdiction'],
            currency: $currency,
            effectiveFrom: $effectiveFrom,
            effectiveTo: $effectiveTo,
            roundingMode: RoundingMode::from((string) ($data['rounding_mode'] ?? 'half_up')),
            minimumTaxRate: (string) ($data['minimum_tax_rate'] ?? '0'),
            reliefStrategy: (string) ($data['relief_strategy'] ?? self::RELIEF_NONE),
            reliefParams: (array) ($data['relief_params'] ?? []),
            brackets: $brackets,
            statutoryRules: $statutoryRules,
            verifiedByLegal: (bool) ($data['verified_by_legal'] ?? false),
            notes: (string) ($data['notes'] ?? ''),
        );
    }

    public static function fromJson(string $json): self
    {
        $decoded = json_decode($json, true);
        if (! is_array($decoded)) {
            throw new InvalidArgumentException('Invalid JSON provided for TaxRuleSet.');
        }

        return self::fromArray($decoded);
    }

    public function isEffectiveOn(DateTimeImmutable $date): bool
    {
        if ($date < $this->effectiveFrom) {
            return false;
        }
        if ($this->effectiveTo !== null && $date > $this->effectiveTo) {
            return false;
        }

        return true;
    }

    /**
     * Deterministic hash persisted on every PayslipSnapshot for audit reproducibility.
     */
    public function ruleHash(): string
    {
        return hash('sha256', serialize([
            $this->code,
            $this->jurisdiction,
            $this->currency,
            $this->effectiveFrom->format('Y-m-d'),
            $this->effectiveTo?->format('Y-m-d'),
            $this->roundingMode->value,
            $this->minimumTaxRate,
            $this->reliefStrategy,
            $this->reliefParams,
            $this->brackets,
            $this->statutoryRules,
        ]));
    }
}
