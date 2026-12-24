<?php

declare(strict_types=1);

namespace App\Domain\Payroll\DTO;

use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;
use DateTimeImmutable;

/**
 * Effective-dated compensation record for an employee.
 * Models Citadel People Hub HR's full emolument structure (Basic, Housing, Transport,
 * Benefit in Kind, Other Allowances, Leave Allowance, Annual Rent Paid) plus statutory opt-in flags.
 *
 * All recurring salary amounts are stored as their periodic amounts for `payFrequency`
 * (or can be constructed from an annual package via `fromAnnualPackage()`).
 */
final readonly class EmployeeCompensation
{
    /**
     * @param  array<string, bool>  $statutoryFlags  e.g. ['pension' => true, 'nhf' => false, 'nhis' => false, 'nsitf' => true]
     */
    public function __construct(
        public string $employeeId,
        public string $employeeName,
        public string $role,
        public PayFrequency $payFrequency,
        public DateTimeImmutable $effectiveFrom,
        public ?DateTimeImmutable $effectiveTo,
        public DateTimeImmutable $hireDate,
        public ?DateTimeImmutable $terminationDate,
        public Money $basicSalary,
        public Money $housingAllowance,
        public Money $transportAllowance,
        public Money $benefitInKind,
        public Money $otherAllowance,
        public Money $annualRentPaid,
        public array $statutoryFlags = [
            'pension' => true,
            'nhf' => false,
            'nhis' => false,
            'nsitf' => true,
        ],
    ) {}

    /**
     * Convenience factory for Citadel's standard 40% Basic / 30% Housing / 30% Transport split
     * from an annual gross package, normalized to the employee's pay frequency.
     *
     * @param  array<string, bool>  $statutoryFlags
     */
    public static function fromAnnualPackage(
        string $employeeId,
        string $employeeName,
        string $role,
        Money $annualGross,
        PayFrequency $payFrequency,
        DateTimeImmutable $effectiveFrom,
        DateTimeImmutable $hireDate,
        ?DateTimeImmutable $terminationDate = null,
        ?Money $annualBenefitInKind = null,
        ?Money $annualOtherAllowance = null,
        ?Money $annualRentPaid = null,
        array $statutoryFlags = ['pension' => true, 'nhf' => false, 'nhis' => false, 'nsitf' => true],
    ): self {
        $currency = $annualGross->currency;
        $periods = $payFrequency->periodsPerYear();
        $periodBase = $annualGross->divide($periods);

        $basic = $periodBase->multiply('0.40');
        $housing = $periodBase->multiply('0.30');
        // Assign remainder to transport so Basic + Housing + Transport == periodBase exactly.
        $transport = $periodBase->subtract($basic)->subtract($housing);

        return new self(
            employeeId: $employeeId,
            employeeName: $employeeName,
            role: $role,
            payFrequency: $payFrequency,
            effectiveFrom: $effectiveFrom,
            effectiveTo: null,
            hireDate: $hireDate,
            terminationDate: $terminationDate,
            basicSalary: $basic,
            housingAllowance: $housing,
            transportAllowance: $transport,
            benefitInKind: $annualBenefitInKind?->divide($periods) ?? Money::zero($currency),
            otherAllowance: $annualOtherAllowance?->divide($periods) ?? Money::zero($currency),
            annualRentPaid: $annualRentPaid ?? Money::zero($currency),
            statutoryFlags: $statutoryFlags,
        );
    }

    public function currency(): string
    {
        return $this->basicSalary->currency;
    }

    public function periodicBht(): Money
    {
        return $this->basicSalary
            ->add($this->housingAllowance)
            ->add($this->transportAllowance);
    }

    public function periodicRecurringGross(): Money
    {
        return $this->periodicBht()
            ->add($this->benefitInKind)
            ->add($this->otherAllowance);
    }

    public function hasStatutoryFlag(string $flag): bool
    {
        return (bool) ($this->statutoryFlags[$flag] ?? false);
    }
}
