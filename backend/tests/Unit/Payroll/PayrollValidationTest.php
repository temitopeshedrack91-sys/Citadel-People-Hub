<?php

declare(strict_types=1);

namespace Tests\Unit\Payroll;

use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\DTO\RetroAdjustment;
use App\Domain\Payroll\Engine\PayrollCalculator;
use App\Domain\Payroll\Exceptions\PayrollValidationException;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\Validation\PayrollInputValidator;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use DateTimeImmutable;
use PHPUnit\Framework\TestCase;

final class PayrollValidationTest extends TestCase
{
    private PayrollCalculator $calculator;
    private PayrollInputValidator $validator;
    private TaxRuleSet $rules;
    private PayPeriod $period;

    protected function setUp(): void
    {
        parent::setUp();
        $this->calculator = new PayrollCalculator();
        $this->validator = new PayrollInputValidator();
        $config = require dirname(__DIR__, 3) . '/config/payroll_rules.php';
        $this->rules = TaxRuleSet::fromArray($config['rule_sets']['ng_pita_legacy']);
        $this->period = new PayPeriod('2026-12', new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-31'));
    }

    public function test_rejects_negative_salary_and_excess_worked_days(): void
    {
        $badComp = new EmployeeCompensation(
            employeeId: 'EMP-BAD',
            employeeName: 'Bad Data',
            role: 'Staff',
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            effectiveTo: null,
            hireDate: new DateTimeImmutable('2025-01-01'),
            terminationDate: null,
            basicSalary: Money::fromMajor('-1000.00'),
            housingAllowance: Money::zero(),
            transportAllowance: Money::zero(),
            benefitInKind: Money::zero(),
            otherAllowance: Money::zero(),
            annualRentPaid: Money::zero(),
        );

        $input = new EmployeePeriodInput($badComp, explicitDaysWorked: 40);

        try {
            $this->calculator->calculate($input, $this->period, $this->rules);
            $this->fail('Expected PayrollValidationException was not thrown.');
        } catch (PayrollValidationException $e) {
            $this->assertArrayHasKey('basic_salary', $e->errors);
            $this->assertArrayHasKey('explicit_days_worked', $e->errors);
        }
    }

    public function test_rejects_termination_before_hire_and_frequency_mismatch(): void
    {
        $badComp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-DATES',
            employeeName: 'Invalid Dates',
            role: 'Staff',
            annualGross: Money::fromMajor('2400000.00'),
            payFrequency: PayFrequency::BiWeekly, // Period is Monthly!
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2026-06-01'),
            terminationDate: new DateTimeImmutable('2026-05-01'),
        );

        try {
            $this->calculator->calculate(new EmployeePeriodInput($badComp), $this->period, $this->rules);
            $this->fail('Expected PayrollValidationException was not thrown.');
        } catch (PayrollValidationException $e) {
            $this->assertArrayHasKey('termination_date', $e->errors);
            $this->assertArrayHasKey('pay_frequency', $e->errors);
        }
    }

    public function test_rejects_invalid_tax_rule_bracket_ordering(): void
    {
        $badRules = TaxRuleSet::fromArray([
            'code' => 'BAD-RULES',
            'jurisdiction' => 'NG',
            'currency' => 'NGN',
            'effective_from' => '2026-01-01',
            'brackets' => [
                ['band_width_annual' => null, 'rate' => '0.10'], // Illegal: open-ended bracket before last
                ['band_width_annual' => '500000', 'rate' => '0.20'],
            ],
            'statutory_rules' => [],
        ]);

        $this->expectException(PayrollValidationException::class);
        $this->validator->validateTaxRuleSet($badRules);
    }

    public function test_rejects_overlapping_compensation_records(): void
    {
        $r1 = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-OV',
            employeeName: 'Overlap Employee',
            role: 'Staff',
            annualGross: Money::fromMajor('2400000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2025-01-01'),
        ); // effectiveTo is null (open-ended)

        $r2 = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-OV',
            employeeName: 'Overlap Employee',
            role: 'Staff',
            annualGross: Money::fromMajor('3000000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-07-01'),
            hireDate: new DateTimeImmutable('2025-01-01'),
        );

        $this->expectException(PayrollValidationException::class);
        $this->validator->validateNoOverlappingCompensation([$r1, $r2]);
    }

    public function test_rejects_retro_adjustment_without_source_run_or_reason(): void
    {
        $comp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-1',
            employeeName: 'Valid Staff',
            role: 'Staff',
            annualGross: Money::fromMajor('2400000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2025-01-01'),
        );

        $badRetro = new RetroAdjustment(
            id: 'R1',
            employeeId: 'EMP-1',
            sourcePayRunId: '',
            sourcePeriodCode: '2026-11',
            reason: '   ',
            grossDelta: Money::fromMajor('10000.00'),
            bhtDelta: Money::zero(),
            taxable: true,
            createdBy: 'hr_1',
        );

        try {
            $this->calculator->calculate(new EmployeePeriodInput($comp, retroAdjustments: [$badRetro]), $this->period, $this->rules);
            $this->fail('Expected PayrollValidationException was not thrown.');
        } catch (PayrollValidationException $e) {
            $this->assertArrayHasKey('retro_adjustments.0.source_pay_run_id', $e->errors);
            $this->assertArrayHasKey('retro_adjustments.0.reason', $e->errors);
        }
    }
}
