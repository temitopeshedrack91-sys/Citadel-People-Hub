<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Engine;

use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;

/**
 * Config-driven progressive PAYE tax calculator.
 * Annualizes periodic taxable gross based on pay frequency, subtracts configured
 * statutory reliefs and pre-tax deductions, evaluates progressive tax brackets,
 * enforces minimum tax if configured, and de-annualizes back to the pay period.
 */
final class TaxCalculator
{
    /**
     * @return array{
     *   annualized_gross: Money,
     *   relief_allowance: Money,
     *   total_reliefs: Money,
     *   annual_taxable_income: Money,
     *   annual_tax: Money,
     *   period_tax: Money,
     *   effective_tax_rate_percent: string
     * }
     */
    public function calculate(
        Money $periodTaxableGross,
        Money $periodPreTaxDeductions,
        Money $annualRentPaid,
        PayFrequency $frequency,
        TaxRuleSet $ruleSet,
        ?string $overrideEffectiveRatePercent = null,
    ): array {
        $currency = $ruleSet->currency;
        $mode = $ruleSet->roundingMode;
        $periods = $frequency->periodsPerYear();

        $annualizedGross = $periodTaxableGross->multiply((string) $periods, $mode);
        $annualPreTaxDeductions = $periodPreTaxDeductions->multiply((string) $periods, $mode);

        // Optional explicit effective tax rate override (matches Citadel's PAYE ETR column if finance supplies an ETR)
        if ($overrideEffectiveRatePercent !== null) {
            $rateDecimal = bcdiv($overrideEffectiveRatePercent, '100', 8);
            $periodTax = $periodTaxableGross->multiply($rateDecimal, $mode)->clampToZero();

            return [
                'annualized_gross' => $annualizedGross,
                'relief_allowance' => Money::zero($currency),
                'total_reliefs' => $annualPreTaxDeductions,
                'annual_taxable_income' => $annualizedGross->subtract($annualPreTaxDeductions)->clampToZero(),
                'annual_tax' => $periodTax->multiply((string) $periods, $mode),
                'period_tax' => $periodTax,
                'effective_tax_rate_percent' => number_format((float) $overrideEffectiveRatePercent, 4, '.', ''),
            ];
        }

        // Compute configured relief allowance (CRA, Rent Relief, or None)
        $reliefAllowance = $this->computeReliefAllowance($annualizedGross, $annualPreTaxDeductions, $annualRentPaid, $ruleSet);
        $totalReliefs = $annualPreTaxDeductions->add($reliefAllowance);
        $annualTaxableIncome = $annualizedGross->subtract($totalReliefs)->clampToZero();

        // Evaluate progressive annual brackets
        $remaining = $annualTaxableIncome->minorUnits;
        $annualTaxMinor = 0;

        foreach ($ruleSet->brackets as $bracket) {
            if ($remaining <= 0) {
                break;
            }

            $slice = $bracket->bandWidthAnnual === null
                ? $remaining
                : min($remaining, $bracket->bandWidthAnnual->minorUnits);

            $sliceMoney = new Money($slice, $currency);
            $bandTax = $sliceMoney->multiply($bracket->rate, $mode);
            $annualTaxMinor += $bandTax->minorUnits;
            $remaining -= $slice;
        }

        $annualTax = new Money($annualTaxMinor, $currency);

        // Enforce minimum tax rule if configured (e.g., 1% of gross under PITA when computed tax is lower)
        if (bccomp($ruleSet->minimumTaxRate, '0', 6) > 0 && $annualizedGross->isPositive()) {
            $minimumAnnualTax = $annualizedGross->multiply($ruleSet->minimumTaxRate, $mode);
            if ($annualTax->lessThan($minimumAnnualTax)) {
                $annualTax = $minimumAnnualTax;
            }
        }

        $periodTax = $annualTax->divide($periods, $mode)->clampToZero();

        $etr = '0.0000';
        if ($periodTaxableGross->isPositive()) {
            $ratio = bcdiv((string) ($periodTax->minorUnits * 100), (string) $periodTaxableGross->minorUnits, 6);
            $etr = number_format((float) $ratio, 4, '.', '');
        }

        return [
            'annualized_gross' => $annualizedGross,
            'relief_allowance' => $reliefAllowance,
            'total_reliefs' => $totalReliefs,
            'annual_taxable_income' => $annualTaxableIncome,
            'annual_tax' => $annualTax,
            'period_tax' => $periodTax,
            'effective_tax_rate_percent' => $etr,
        ];
    }

    private function computeReliefAllowance(
        Money $annualizedGross,
        Money $annualPreTaxDeductions,
        Money $annualRentPaid,
        TaxRuleSet $ruleSet,
    ): Money {
        $currency = $ruleSet->currency;
        $mode = $ruleSet->roundingMode;

        return match ($ruleSet->reliefStrategy) {
            // Legacy Nigeria PITA 2011 (as amended by Finance Act 2020):
            // CRA = max(200,000, 1% of Gross) + 20% of (Gross - Tax-Exempt Deductions)
            TaxRuleSet::RELIEF_NG_CRA => (function () use ($annualizedGross, $annualPreTaxDeductions, $ruleSet, $currency, $mode): Money {
                $fixedFloor = Money::fromMajor((string) ($ruleSet->reliefParams['fixed_floor_annual'] ?? '200000'), $currency, $mode);
                $floorRate = (string) ($ruleSet->reliefParams['floor_percent'] ?? '0.01');
                $variableRate = (string) ($ruleSet->reliefParams['variable_percent'] ?? '0.20');

                $grossAfterExempt = $annualizedGross->subtract($annualPreTaxDeductions)->clampToZero();
                $higherFloor = $fixedFloor->max($grossAfterExempt->multiply($floorRate, $mode));
                $variable = $grossAfterExempt->multiply($variableRate, $mode);

                return $higherFloor->add($variable);
            })(),

            // Nigeria Tax Act 2025 style Rent Relief:
            // min(cap, rate * annualRentPaid), e.g., min(NGN 500,000, 20% of annual rent paid)
            TaxRuleSet::RELIEF_NG_RENT => (function () use ($annualRentPaid, $ruleSet, $currency, $mode): Money {
                if (! $annualRentPaid->isPositive()) {
                    return Money::zero($currency);
                }
                $rate = (string) ($ruleSet->reliefParams['rent_percent'] ?? '0.20');
                $cap = Money::fromMajor((string) ($ruleSet->reliefParams['rent_cap_annual'] ?? '500000'), $currency, $mode);

                return $annualRentPaid->multiply($rate, $mode)->min($cap);
            })(),

            default => Money::zero($currency),
        };
    }
}
