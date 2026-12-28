<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Engine;

use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\DTO\PayrollLineItem;
use App\Domain\Payroll\DTO\PayslipSnapshot;
use App\Domain\Payroll\Rules\StatutoryContributionRule;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\Validation\PayrollInputValidator;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayPeriod;

/**
 * Core gross-to-net payroll calculation pipeline for Citadel People Hub HR.
 *
 * Pipeline stages:
 *  1. Strict input & rule validation
 *  2. Proration (mid-period hire/termination, unpaid leave, explicit days worked)
 *  3. Earnings aggregation (prorated BHT, BIK, allowances, leave allowance, bonuses, retro deltas)
 *  4. Employee pre-tax & non-tax statutory deductions (Pension 8% BHT, NHF, NHIS)
 *  5. Progressive PAYE tax calculation (annualize -> reliefs -> brackets -> min tax -> de-annualize)
 *  6. Post-tax voluntary deductions (Loans, Development Levy, etc.) with net-pay floor protection
 *  7. Employer statutory contributions (Employer Pension 10% BHT, NSITF 1% Gross)
 *  8. Immutable PayslipSnapshot assembly
 */
final class PayrollCalculator
{
    public function __construct(
        private readonly PayrollInputValidator $validator = new PayrollInputValidator(),
        private readonly ProrationCalculator $prorationCalculator = new ProrationCalculator(),
        private readonly TaxCalculator $taxCalculator = new TaxCalculator(),
    ) {}

    public function calculate(
        EmployeePeriodInput $input,
        PayPeriod $period,
        TaxRuleSet $ruleSet,
    ): PayslipSnapshot {
        // 1. Validate inputs and rule set before touching any math
        $this->validator->validateTaxRuleSet($ruleSet);
        $this->validator->validateEmployeePeriodInput($input, $period, $ruleSet);

        $comp = $input->compensation;
        $currency = $ruleSet->currency;
        $mode = $ruleSet->roundingMode;

        // 2. Proration
        $proration = $this->prorationCalculator->calculate($input, $period);
        $periodDays = $proration['period_days'];
        $workedDays = $proration['worked_days'];
        $factor = $proration['factor'];

        $fullRecurringGross = $comp->periodicRecurringGross();
        $earningPerDay = $fullRecurringGross->divide($periodDays, $mode);

        // Prorate each recurring component using exact rational workedDays/periodDays
        $proratedBasic = $comp->basicSalary->multiplyRatio($workedDays, $periodDays, $mode);
        $proratedHousing = $comp->housingAllowance->multiplyRatio($workedDays, $periodDays, $mode);
        $proratedTransport = $comp->transportAllowance->multiplyRatio($workedDays, $periodDays, $mode);
        $proratedBik = $comp->benefitInKind->multiplyRatio($workedDays, $periodDays, $mode);
        $proratedOther = $comp->otherAllowance->multiplyRatio($workedDays, $periodDays, $mode);

        $proratedBht = $proratedBasic->add($proratedHousing)->add($proratedTransport);
        $proratedGross = $proratedBht->add($proratedBik)->add($proratedOther);

        // 3. Earnings lines
        $earnings = [];
        $earnings[] = new PayrollLineItem('BASIC', 'Basic Salary', PayrollLineItem::CATEGORY_EARNING, $proratedBasic, true);
        if ($proratedHousing->isPositive()) {
            $earnings[] = new PayrollLineItem('HOUSING', 'Housing Allowance', PayrollLineItem::CATEGORY_EARNING, $proratedHousing, true);
        }
        if ($proratedTransport->isPositive()) {
            $earnings[] = new PayrollLineItem('TRANSPORT', 'Transport Allowance', PayrollLineItem::CATEGORY_EARNING, $proratedTransport, true);
        }
        if ($proratedBik->isPositive()) {
            $earnings[] = new PayrollLineItem('BIK', 'Benefit in Kind', PayrollLineItem::CATEGORY_EARNING, $proratedBik, true);
        }
        if ($proratedOther->isPositive()) {
            $earnings[] = new PayrollLineItem('OTHER_ALLOWANCE', 'Other Allowance', PayrollLineItem::CATEGORY_EARNING, $proratedOther, true);
        }

        $totalGross = $proratedGross;
        $taxableGross = $proratedGross;
        $effectiveBht = $proratedBht;

        foreach ($input->extraEarnings as $extra) {
            $earnings[] = $extra;
            $totalGross = $totalGross->add($extra->amount);
            if ($extra->taxable) {
                $taxableGross = $taxableGross->add($extra->amount);
            }
        }

        // Apply retroactive adjustments (positive or negative deltas referencing prior finalized runs)
        foreach ($input->retroAdjustments as $retro) {
            $earnings[] = new PayrollLineItem(
                code: 'RETRO_' . $retro->id,
                label: "Retro Adjustment ({$retro->sourcePeriodCode}): {$retro->reason}",
                category: PayrollLineItem::CATEGORY_RETRO_ADJUSTMENT,
                amount: $retro->grossDelta,
                taxable: $retro->taxable,
                reference: $retro->sourcePayRunId,
            );
            $totalGross = $totalGross->add($retro->grossDelta);
            $effectiveBht = $effectiveBht->add($retro->bhtDelta)->clampToZero();
            if ($retro->taxable) {
                $taxableGross = $taxableGross->add($retro->grossDelta);
            }
        }

        $totalGross = $totalGross->clampToZero();
        $taxableGross = $taxableGross->clampToZero();

        // 4. Statutory deductions (employee side) & employer contributions (employer side)
        $deductions = [];
        $employerContributions = [];

        $employeePension = Money::zero($currency);
        $otherStatutoryDeductions = Money::zero($currency);
        $preTaxDeductions = Money::zero($currency);
        $employerPension = Money::zero($currency);
        $employerNsitf = Money::zero($currency);
        $totalEmployerContributions = Money::zero($currency);

        foreach ($ruleSet->statutoryRules as $rule) {
            if ($rule->optInFlag !== null && ! $comp->hasStatutoryFlag($rule->optInFlag)) {
                continue;
            }

            $baseAmount = match ($rule->base) {
                StatutoryContributionRule::BASE_BHT => $effectiveBht,
                StatutoryContributionRule::BASE_BASIC => $proratedBasic,
                StatutoryContributionRule::BASE_GROSS => $totalGross,
                StatutoryContributionRule::BASE_PERIOD_GROSS => $proratedGross,
                default => Money::zero($currency),
            };

            $amount = $baseAmount->multiply($rule->rate, $mode);

            if ($rule->annualCap !== null) {
                $periodCap = $rule->annualCap->divide($period->periodsPerYear(), $mode);
                $amount = $amount->min($periodCap);
            }

            if ($amount->isZero()) {
                continue;
            }

            if ($rule->side === StatutoryContributionRule::SIDE_EMPLOYEE) {
                $deductions[] = new PayrollLineItem(
                    code: $rule->code,
                    label: $rule->name,
                    category: PayrollLineItem::CATEGORY_STATUTORY_DEDUCTION,
                    amount: $amount,
                    taxable: ! $rule->taxDeductible,
                );

                if ($rule->code === 'PENSION_EMP') {
                    $employeePension = $employeePension->add($amount);
                } else {
                    $otherStatutoryDeductions = $otherStatutoryDeductions->add($amount);
                }

                if ($rule->taxDeductible) {
                    $preTaxDeductions = $preTaxDeductions->add($amount);
                }
            } else {
                $employerContributions[] = new PayrollLineItem(
                    code: $rule->code,
                    label: $rule->name,
                    category: PayrollLineItem::CATEGORY_EMPLOYER_CONTRIBUTION,
                    amount: $amount,
                    taxable: false,
                );

                if ($rule->code === 'PENSION_ER') {
                    $employerPension = $employerPension->add($amount);
                } elseif ($rule->code === 'NSITF') {
                    $employerNsitf = $employerNsitf->add($amount);
                }

                $totalEmployerContributions = $totalEmployerContributions->add($amount);
            }
        }

        // 5. Progressive PAYE tax calculation
        $taxResult = $this->taxCalculator->calculate(
            periodTaxableGross: $taxableGross,
            periodPreTaxDeductions: $preTaxDeductions,
            annualRentPaid: $comp->annualRentPaid,
            frequency: $period->frequency,
            ruleSet: $ruleSet,
            overrideEffectiveRatePercent: $input->overridePayeEffectiveRatePercent,
        );

        $payeTax = $taxResult['period_tax'];
        if ($payeTax->isPositive()) {
            $deductions[] = new PayrollLineItem(
                code: 'PAYE',
                label: 'PAYE Income Tax',
                category: PayrollLineItem::CATEGORY_TAX,
                amount: $payeTax,
                taxable: false,
            );
        }

        // 6. Post-tax voluntary deductions (Loan Deduction, Development Levy, etc.)
        $voluntaryTotal = Money::zero($currency);
        foreach ($input->voluntaryDeductions as $vol) {
            if ($vol->amount->isZero()) {
                continue;
            }
            $deductions[] = $vol;
            $voluntaryTotal = $voluntaryTotal->add($vol->amount);
        }

        // 7. Total deductions, net pay, and shortfall protection (net pay never goes negative)
        $statutoryAndTaxTotal = $employeePension->add($otherStatutoryDeductions)->add($payeTax);
        $rawTotalDeductions = $statutoryAndTaxTotal->add($voluntaryTotal);
        $rawNet = $totalGross->subtract($rawTotalDeductions);

        $warnings = [];
        $shortfall = Money::zero($currency);
        $effectiveTotalDeductions = $rawTotalDeductions;
        $netPay = $rawNet;

        if ($rawNet->isNegative()) {
            $shortfall = $rawNet->negate();
            $effectiveTotalDeductions = $totalGross;
            $netPay = Money::zero($currency);
            $warnings[] = "Total deductions ({$rawTotalDeductions->toMajorString()}) exceeded gross pay ({$totalGross->toMajorString()}); net pay clamped to 0.00 with {$shortfall->toMajorString()} arrears/shortfall.";
        }

        if (! $ruleSet->verifiedByLegal) {
            $warnings[] = "Tax rule set {$ruleSet->code} is marked unverified; confirm statutory brackets and reliefs with tax counsel before production filing.";
        }

        return new PayslipSnapshot(
            employeeId: $comp->employeeId,
            employeeName: $comp->employeeName,
            role: $comp->role,
            periodCode: $period->code,
            payFrequency: $period->frequency,
            periodDays: $periodDays,
            workedDays: $workedDays,
            prorationFactor: $factor,
            earningPerDay: $earningPerDay,
            proratedGross: $proratedGross,
            totalGross: $totalGross,
            annualizedGross: $taxResult['annualized_gross'],
            totalTaxReliefs: $taxResult['total_reliefs'],
            annualTaxableIncome: $taxResult['annual_taxable_income'],
            payeTax: $payeTax,
            effectiveTaxRatePercent: $taxResult['effective_tax_rate_percent'],
            employeePension: $employeePension,
            otherStatutoryDeductions: $otherStatutoryDeductions,
            voluntaryDeductions: $voluntaryTotal,
            totalDeductions: $effectiveTotalDeductions,
            netPay: $netPay,
            deductionShortfall: $shortfall,
            employerPension: $employerPension,
            employerNsitf: $employerNsitf,
            totalEmployerContributions: $totalEmployerContributions,
            earnings: $earnings,
            deductions: $deductions,
            employerContributions: $employerContributions,
            taxRuleCode: $ruleSet->code,
            taxRuleHash: $ruleSet->ruleHash(),
            warnings: $warnings,
        );
    }
}
