<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Validation;

use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\Exceptions\PayrollValidationException;
use App\Domain\Payroll\Rules\StatutoryContributionRule;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\PayPeriod;

/**
 * Strict pre-calculation validator. Rejects corrupt, inconsistent, or out-of-range
 * payroll inputs before they ever enter a pay run or touch a ledger.
 */
final class PayrollInputValidator
{
    public function validateTaxRuleSet(TaxRuleSet $ruleSet): void
    {
        $errors = [];

        if (trim($ruleSet->code) === '') {
            $errors['rule_set.code'][] = 'Tax rule set code is required.';
        }

        if ($ruleSet->effectiveTo !== null && $ruleSet->effectiveTo < $ruleSet->effectiveFrom) {
            $errors['rule_set.effective_to'][] = 'Rule set effective_to cannot precede effective_from.';
        }

        if (! preg_match('/^\d+(\.\d+)?$/', $ruleSet->minimumTaxRate) || bccomp($ruleSet->minimumTaxRate, '1', 6) > 0) {
            $errors['rule_set.minimum_tax_rate'][] = 'Minimum tax rate must be a decimal between 0 and 1.';
        }

        if ($ruleSet->brackets === []) {
            $errors['rule_set.brackets'][] = 'At least one tax bracket is required.';
        }

        $lastIndex = count($ruleSet->brackets) - 1;
        foreach ($ruleSet->brackets as $i => $bracket) {
            if (! preg_match('/^\d+(\.\d+)?$/', $bracket->rate) || bccomp($bracket->rate, '1', 6) > 0) {
                $errors["rule_set.brackets.{$i}.rate"][] = 'Bracket rate must be a decimal between 0 and 1.';
            }

            if ($bracket->bandWidthAnnual === null && $i !== $lastIndex) {
                $errors["rule_set.brackets.{$i}.band_width_annual"][] = 'Only the final tax bracket may be open-ended (null width).';
            }

            if ($bracket->bandWidthAnnual !== null) {
                if ($bracket->bandWidthAnnual->currency !== $ruleSet->currency) {
                    $errors["rule_set.brackets.{$i}.currency"][] = "Bracket currency {$bracket->bandWidthAnnual->currency} does not match rule set currency {$ruleSet->currency}.";
                }
                if (! $bracket->bandWidthAnnual->isPositive()) {
                    $errors["rule_set.brackets.{$i}.band_width_annual"][] = 'Bracket width must be positive.';
                }
            }
        }

        foreach ($ruleSet->statutoryRules as $i => $rule) {
            if (! preg_match('/^\d+(\.\d+)?$/', $rule->rate) || bccomp($rule->rate, '1', 6) > 0) {
                $errors["rule_set.statutory_rules.{$i}.rate"][] = "Statutory rule {$rule->code} rate must be between 0 and 1.";
            }
            if (! in_array($rule->base, [StatutoryContributionRule::BASE_BHT, StatutoryContributionRule::BASE_BASIC, StatutoryContributionRule::BASE_GROSS, StatutoryContributionRule::BASE_PERIOD_GROSS], true)) {
                $errors["rule_set.statutory_rules.{$i}.base"][] = "Unsupported statutory base: {$rule->base}.";
            }
            if (! in_array($rule->side, [StatutoryContributionRule::SIDE_EMPLOYEE, StatutoryContributionRule::SIDE_EMPLOYER], true)) {
                $errors["rule_set.statutory_rules.{$i}.side"][] = "Unsupported statutory side: {$rule->side}.";
            }
        }

        if ($errors !== []) {
            throw new PayrollValidationException($errors, 'Invalid tax rule configuration.');
        }
    }

    public function validateEmployeePeriodInput(
        EmployeePeriodInput $input,
        PayPeriod $period,
        TaxRuleSet $ruleSet,
    ): void {
        $errors = [];
        $comp = $input->compensation;

        if (! $ruleSet->isEffectiveOn($period->endDate)) {
            $errors['tax_rule_set'][] = "Tax rule set {$ruleSet->code} is not effective on period end date {$period->endDate->format('Y-m-d')}.";
        }

        if ($comp->currency() !== $ruleSet->currency) {
            $errors['currency'][] = "Employee currency {$comp->currency()} does not match rule set currency {$ruleSet->currency}.";
        }

        if ($comp->payFrequency !== $period->frequency) {
            $errors['pay_frequency'][] = "Employee frequency ({$comp->payFrequency->value}) does not match pay period frequency ({$period->frequency->value}).";
        }

        if ($comp->effectiveTo !== null && $comp->effectiveTo < $comp->effectiveFrom) {
            $errors['effective_to'][] = 'Compensation effective_to cannot precede effective_from.';
        }

        if ($comp->terminationDate !== null && $comp->terminationDate < $comp->hireDate) {
            $errors['termination_date'][] = 'Termination date cannot precede hire date.';
        }

        if ($comp->hireDate > $period->endDate) {
            $errors['hire_date'][] = "Employee {$comp->employeeId} hire date ({$comp->hireDate->format('Y-m-d')}) is after pay period end ({$period->endDate->format('Y-m-d')}).";
        }

        if ($comp->terminationDate !== null && $comp->terminationDate < $period->startDate) {
            $errors['termination_date'][] = "Employee {$comp->employeeId} was terminated ({$comp->terminationDate->format('Y-m-d')}) before pay period start ({$period->startDate->format('Y-m-d')}).";
        }

        foreach ([
            'basic_salary' => $comp->basicSalary,
            'housing_allowance' => $comp->housingAllowance,
            'transport_allowance' => $comp->transportAllowance,
            'benefit_in_kind' => $comp->benefitInKind,
            'other_allowance' => $comp->otherAllowance,
            'annual_rent_paid' => $comp->annualRentPaid,
        ] as $field => $money) {
            if ($money->isNegative()) {
                $errors[$field][] = 'Amount cannot be negative.';
            }
            if ($money->currency !== $ruleSet->currency) {
                $errors[$field][] = "Currency mismatch ({$money->currency} vs {$ruleSet->currency}).";
            }
        }

        if ($input->unpaidLeaveDays < 0) {
            $errors['unpaid_leave_days'][] = 'Unpaid leave days cannot be negative.';
        }

        $maxDays = $period->denominatorDays();
        if ($input->explicitDaysWorked !== null) {
            if ($input->explicitDaysWorked < 0 || $input->explicitDaysWorked > $maxDays) {
                $errors['explicit_days_worked'][] = "Days worked ({$input->explicitDaysWorked}) must be between 0 and {$maxDays}.";
            }
        }

        if ($input->overridePayeEffectiveRatePercent !== null) {
            if (! preg_match('/^\d+(\.\d+)?$/', $input->overridePayeEffectiveRatePercent)
                || bccomp($input->overridePayeEffectiveRatePercent, '100', 6) > 0) {
                $errors['override_paye_effective_rate_percent'][] = 'Override PAYE effective rate must be between 0 and 100.';
            }
        }

        foreach ($input->extraEarnings as $i => $line) {
            if ($line->amount->isNegative()) {
                $errors["extra_earnings.{$i}.amount"][] = "Extra earning {$line->code} cannot be negative.";
            }
            if ($line->amount->currency !== $ruleSet->currency) {
                $errors["extra_earnings.{$i}.currency"][] = "Currency mismatch on extra earning {$line->code}.";
            }
        }

        foreach ($input->voluntaryDeductions as $i => $line) {
            if ($line->amount->isNegative()) {
                $errors["voluntary_deductions.{$i}.amount"][] = "Voluntary deduction {$line->code} cannot be negative.";
            }
            if ($line->amount->currency !== $ruleSet->currency) {
                $errors["voluntary_deductions.{$i}.currency"][] = "Currency mismatch on voluntary deduction {$line->code}.";
            }
        }

        foreach ($input->retroAdjustments as $i => $retro) {
            if (trim($retro->sourcePayRunId) === '') {
                $errors["retro_adjustments.{$i}.source_pay_run_id"][] = 'Retro adjustment must reference a finalized source pay run ID.';
            }
            if (trim($retro->reason) === '') {
                $errors["retro_adjustments.{$i}.reason"][] = 'Retro adjustment must include an audit reason.';
            }
            if ($retro->grossDelta->currency !== $ruleSet->currency || $retro->bhtDelta->currency !== $ruleSet->currency) {
                $errors["retro_adjustments.{$i}.currency"][] = 'Retro adjustment currency must match rule set currency.';
            }
        }

        if ($errors !== []) {
            throw new PayrollValidationException($errors, "Payroll input validation failed for employee {$comp->employeeId}.");
        }
    }

    /**
     * Validate that a set of compensation records for the same employee do not overlap.
     *
     * @param  list<EmployeeCompensation>  $records
     */
    public function validateNoOverlappingCompensation(array $records): void
    {
        if (count($records) < 2) {
            return;
        }

        usort($records, static fn (EmployeeCompensation $a, EmployeeCompensation $b): int => $a->effectiveFrom <=> $b->effectiveFrom);

        $errors = [];
        for ($i = 1, $n = count($records); $i < $n; $i++) {
            $prev = $records[$i - 1];
            $curr = $records[$i];
            if ($prev->effectiveTo === null || $prev->effectiveTo >= $curr->effectiveFrom) {
                $errors["compensation.{$i}"][] = sprintf(
                    'Compensation record starting %s overlaps prior record (%s to %s).',
                    $curr->effectiveFrom->format('Y-m-d'),
                    $prev->effectiveFrom->format('Y-m-d'),
                    $prev->effectiveTo?->format('Y-m-d') ?? 'open-ended',
                );
            }
        }

        if ($errors !== []) {
            throw new PayrollValidationException($errors, 'Overlapping compensation records detected.');
        }
    }
}
