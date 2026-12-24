<?php

declare(strict_types=1);

namespace Tests\Unit\Payroll;

use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\DTO\PayrollLineItem;
use App\Domain\Payroll\DTO\RetroAdjustment;
use App\Domain\Payroll\Engine\PayrollCalculator;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use App\Domain\Payroll\ValueObjects\RoundingMode;
use DateTimeImmutable;
use PHPUnit\Framework\TestCase;

final class PayrollCalculatorTest extends TestCase
{
    private PayrollCalculator $calculator;
    private TaxRuleSet $pitaRules;
    private TaxRuleSet $nta2025Rules;

    protected function setUp(): void
    {
        parent::setUp();
        $this->calculator = new PayrollCalculator();
        $config = require dirname(__DIR__, 3) . '/config/payroll_rules.php';
        $this->pitaRules = TaxRuleSet::fromArray($config['rule_sets']['ng_pita_legacy']);
        $this->nta2025Rules = TaxRuleSet::fromArray($config['rule_sets']['ng_tax_act_2025_template']);
    }

    public function test_matches_citadel_december_2026_excel_template_and_fixes_nsitf_bug(): void
    {
        $period = new PayPeriod(
            code: '2026-12',
            startDate: new DateTimeImmutable('2026-12-01'),
            endDate: new DateTimeImmutable('2026-12-31'),
            frequency: PayFrequency::Monthly,
            prorationBasis: PayPeriod::BASIS_FIXED_30,
        );

        $comp = new EmployeeCompensation(
            employeeId: 'EMP-001',
            employeeName: 'Adaeze Okafor',
            role: 'Faculty Lead',
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            effectiveTo: null,
            hireDate: new DateTimeImmutable('2025-01-01'),
            terminationDate: null,
            basicSalary: Money::fromMajor('5.00'),
            housingAllowance: Money::fromMajor('6.00'),
            transportAllowance: Money::fromMajor('7.00'),
            benefitInKind: Money::zero(),
            otherAllowance: Money::zero(),
            annualRentPaid: Money::zero(),
            statutoryFlags: ['pension' => true, 'nhf' => false, 'nhis' => false, 'nsitf' => true],
        );

        $input = new EmployeePeriodInput(
            compensation: $comp,
            explicitDaysWorked: 30,
            overridePayeEffectiveRatePercent: '14.9071',
        );

        $snap = $this->calculator->calculate($input, $period, $this->pitaRules);

        $this->assertSame('0.60', $snap->earningPerDay->toMajorString());
        $this->assertSame('18.00', $snap->totalGross->toMajorString());
        $this->assertSame('1.44', $snap->employeePension->toMajorString()); // 8% of 18.00
        $this->assertSame('2.68', $snap->payeTax->toMajorString());         // 14.9071% of 18.00
        $this->assertSame('4.12', $snap->totalDeductions->toMajorString());
        $this->assertSame('13.88', $snap->netPay->toMajorString());
        $this->assertSame('1.80', $snap->employerPension->toMajorString()); // 10% of 18.00
        // Excel workbook had =SUM(AD6:AD7) adding 1% (0.01) to 0.18 = 0.19. Engine computes exact 0.18.
        $this->assertSame('0.18', $snap->employerNsitf->toMajorString());
        $this->assertSame('1.98', $snap->totalEmployerContributions->toMajorString());
    }

    public function test_realistic_monthly_nigerian_payroll_with_progressive_pita_and_voluntary_deductions(): void
    {
        $period = new PayPeriod(
            code: '2026-12',
            startDate: new DateTimeImmutable('2026-12-01'),
            endDate: new DateTimeImmutable('2026-12-31'),
            frequency: PayFrequency::Monthly,
            prorationBasis: PayPeriod::BASIS_CALENDAR_DAYS,
        );

        // ₦6,000,000 annual gross = ₦500,000/month (Basic 200k, Housing 150k, Transport 150k)
        $comp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-100',
            employeeName: 'Chinedu Eze',
            role: 'Senior Lecturer',
            annualGross: Money::fromMajor('6000000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2024-03-01'),
            statutoryFlags: ['pension' => true, 'nhf' => true, 'nhis' => false, 'nsitf' => true],
        );

        $input = new EmployeePeriodInput(
            compensation: $comp,
            extraEarnings: [
                new PayrollLineItem('LEAVE_ALLOW', 'Leave Allowance', PayrollLineItem::CATEGORY_EARNING, Money::fromMajor('50000.00'), true),
            ],
            voluntaryDeductions: [
                new PayrollLineItem('LOAN', 'Staff Loan Repayment', PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION, Money::fromMajor('25000.00'), false),
                new PayrollLineItem('DEV_LEVY', 'Development Levy', PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION, Money::fromMajor('100.00'), false),
            ],
        );

        $snap = $this->calculator->calculate($input, $period, $this->pitaRules);

        $this->assertSame('550000.00', $snap->totalGross->toMajorString());
        $this->assertSame('40000.00', $snap->employeePension->toMajorString());        // 8% of 500k BHT
        $this->assertSame('5000.00', $snap->otherStatutoryDeductions->toMajorString()); // NHF 2.5% of 200k Basic
        $this->assertSame('50000.00', $snap->employerPension->toMajorString());        // 10% of 500k BHT
        $this->assertSame('5500.00', $snap->employerNsitf->toMajorString());           // 1% of 550k Gross
        $this->assertSame('25100.00', $snap->voluntaryDeductions->toMajorString());
        $this->assertTrue($snap->payeTax->isPositive());

        // Identity invariant: totalGross - totalDeductions == netPay
        $this->assertSame(
            $snap->netPay->minorUnits,
            $snap->totalGross->subtract($snap->totalDeductions)->minorUnits,
        );
    }

    public function test_mid_period_hire_proration_on_calendar_and_working_days(): void
    {
        // December 2026: 31 calendar days. Hired Dec 16 -> Dec 16..31 = 16 calendar days.
        $calendarPeriod = new PayPeriod(
            code: '2026-12',
            startDate: new DateTimeImmutable('2026-12-01'),
            endDate: new DateTimeImmutable('2026-12-31'),
            frequency: PayFrequency::Monthly,
            prorationBasis: PayPeriod::BASIS_CALENDAR_DAYS,
        );

        $comp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-HIRE',
            employeeName: 'Tunde Bakare',
            role: 'Analyst',
            annualGross: Money::fromMajor('3720000.00'), // 310,000/month -> 10,000/day
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-12-16'),
            hireDate: new DateTimeImmutable('2026-12-16'),
        );

        $snapCal = $this->calculator->calculate(new EmployeePeriodInput($comp), $calendarPeriod, $this->pitaRules);
        $this->assertSame(31, $snapCal->periodDays);
        $this->assertSame(16, $snapCal->workedDays);
        $this->assertSame('160000.00', $snapCal->proratedGross->toMajorString());

        // Working days basis in Dec 2026 (23 weekdays total; Dec 16..31 has 12 weekdays)
        $workingPeriod = new PayPeriod(
            code: '2026-12-WD',
            startDate: new DateTimeImmutable('2026-12-01'),
            endDate: new DateTimeImmutable('2026-12-31'),
            frequency: PayFrequency::Monthly,
            prorationBasis: PayPeriod::BASIS_WORKING_DAYS,
        );
        $snapWd = $this->calculator->calculate(new EmployeePeriodInput($comp), $workingPeriod, $this->pitaRules);
        $this->assertSame(23, $snapWd->periodDays);
        $this->assertSame(12, $snapWd->workedDays);
        $this->assertTrue($snapWd->proratedGross->greaterThan($snapCal->proratedGross));
    }

    public function test_mid_period_termination_and_same_period_hire_and_exit(): void
    {
        $period = new PayPeriod(
            code: '2026-11',
            startDate: new DateTimeImmutable('2026-11-01'),
            endDate: new DateTimeImmutable('2026-11-30'),
            frequency: PayFrequency::Monthly,
            prorationBasis: PayPeriod::BASIS_CALENDAR_DAYS,
        );

        // Terminated Nov 15 -> 15 of 30 days = exactly 50%
        $exiting = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-EXIT',
            employeeName: 'Bola Adeyemi',
            role: 'Coordinator',
            annualGross: Money::fromMajor('3600000.00'), // 300,000/month
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2024-01-01'),
            terminationDate: new DateTimeImmutable('2026-11-15'),
        );

        $exitSnap = $this->calculator->calculate(new EmployeePeriodInput($exiting), $period, $this->pitaRules);
        $this->assertSame(15, $exitSnap->workedDays);
        $this->assertSame('150000.00', $exitSnap->proratedGross->toMajorString());

        // Hired Nov 10 and terminated Nov 19 -> 10 of 30 days = 1/3
        $shortTenure = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-SHORT',
            employeeName: 'Ibrahim Musa',
            role: 'Temp Staff',
            annualGross: Money::fromMajor('3600000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-11-10'),
            hireDate: new DateTimeImmutable('2026-11-10'),
            terminationDate: new DateTimeImmutable('2026-11-19'),
        );

        $shortSnap = $this->calculator->calculate(new EmployeePeriodInput($shortTenure), $period, $this->pitaRules);
        $this->assertSame(10, $shortSnap->workedDays);
        $this->assertSame('100000.00', $shortSnap->proratedGross->toMajorString());
    }

    public function test_unpaid_leave_reduces_payable_days(): void
    {
        $period = new PayPeriod(
            code: '2026-11',
            startDate: new DateTimeImmutable('2026-11-01'),
            endDate: new DateTimeImmutable('2026-11-30'),
            frequency: PayFrequency::Monthly,
        );

        $comp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-LEAVE',
            employeeName: 'Ngozi Umeh',
            role: 'Admin Officer',
            annualGross: Money::fromMajor('3600000.00'), // 300k/mo -> 10k/day
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2025-01-01'),
        );

        $snap = $this->calculator->calculate(new EmployeePeriodInput($comp, unpaidLeaveDays: 6), $period, $this->pitaRules);
        $this->assertSame(24, $snap->workedDays);
        $this->assertSame('240000.00', $snap->proratedGross->toMajorString());
    }

    public function test_multiple_pay_frequencies_produce_consistent_annual_tax(): void
    {
        $annualGross = Money::fromMajor('6240000.00'); // Divisible cleanly by 12, 24, 26, and 52!

        $annualTaxes = [];
        foreach ([
            [PayFrequency::Monthly, '2026-12-01', '2026-12-31'],
            [PayFrequency::SemiMonthly, '2026-12-01', '2026-12-15'],
            [PayFrequency::BiWeekly, '2026-12-01', '2026-12-14'],
            [PayFrequency::Weekly, '2026-12-01', '2026-12-07'],
        ] as [$freq, $start, $end]) {
            $period = new PayPeriod("2026-{$freq->value}", new DateTimeImmutable($start), new DateTimeImmutable($end), $freq);
            $comp = EmployeeCompensation::fromAnnualPackage(
                employeeId: "EMP-{$freq->value}",
                employeeName: 'Frequency Parity Employee',
                role: 'Engineer',
                annualGross: $annualGross,
                payFrequency: $freq,
                effectiveFrom: new DateTimeImmutable('2026-01-01'),
                hireDate: new DateTimeImmutable('2025-01-01'),
            );

            $snap = $this->calculator->calculate(new EmployeePeriodInput($comp), $period, $this->pitaRules);
            $annualizedPaye = $snap->payeTax->multiply((string) $freq->periodsPerYear());
            $annualTaxes[$freq->value] = $annualizedPaye->minorUnits;
        }

        // Across 12, 24, 26, and 52 periods per year, annualized PAYE stays within <= ₦1.00 rounding tolerance
        $max = max($annualTaxes);
        $min = min($annualTaxes);
        $this->assertLessThanOrEqual(100, $max - $min, 'Annualized PAYE across pay frequencies drifted by more than ₦1.00');
    }

    public function test_rounding_modes_are_exact_without_floating_point_drift(): void
    {
        // ₦10.05 * 0.5 = 5.025 -> in minor units: 1005 * 0.5 = 502.5
        $money = Money::fromMajor('10.05');

        $this->assertSame('5.03', $money->multiply('0.5', RoundingMode::HalfUp)->toMajorString());
        $this->assertSame('5.02', $money->multiply('0.5', RoundingMode::HalfEven)->toMajorString());
        $this->assertSame('5.02', $money->multiply('0.5', RoundingMode::Floor)->toMajorString());
        $this->assertSame('5.03', $money->multiply('0.5', RoundingMode::Ceil)->toMajorString());

        // Classic float failure: 0.1 + 0.2 == 0.30 exactly
        $sum = Money::fromMajor('0.10')->add(Money::fromMajor('0.20'));
        $this->assertSame(30, $sum->minorUnits);
        $this->assertSame('0.30', $sum->toMajorString());
    }

    public function test_swapping_tax_rule_config_changes_tax_without_code_changes(): void
    {
        $period = new PayPeriod('2026-12', new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-31'));

        $comp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-RENT',
            employeeName: 'Kemi Adebayo',
            role: 'Director',
            annualGross: Money::fromMajor('12000000.00'), // ₦1M/month
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2024-01-01'),
            annualRentPaid: Money::fromMajor('2000000.00'), // 20% = 400k <= 500k cap
        );

        $pitaSnap = $this->calculator->calculate(new EmployeePeriodInput($comp), $period, $this->pitaRules);
        $ntaSnap = $this->calculator->calculate(new EmployeePeriodInput($comp), $period, $this->nta2025Rules);

        $this->assertSame('NG-PITA-2020', $pitaSnap->taxRuleCode);
        $this->assertSame('NG-NTA-2026-DRAFT', $ntaSnap->taxRuleCode);
        $this->assertNotSame($pitaSnap->taxRuleHash, $ntaSnap->taxRuleHash);
        $this->assertNotSame($pitaSnap->payeTax->minorUnits, $ntaSnap->payeTax->minorUnits);
        $this->assertNotEmpty($ntaSnap->warnings); // Flags unverified legal status
    }

    public function test_retroactive_adjustment_and_net_pay_floor_protection(): void
    {
        $period = new PayPeriod('2026-12', new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-31'));

        $comp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-RETRO',
            employeeName: 'Samuel Okon',
            role: 'Officer',
            annualGross: Money::fromMajor('2400000.00'), // ₦200,000/month
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2025-01-01'),
        );

        // Retroactive +₦50,000 back-pay from finalized November run
        $retro = new RetroAdjustment(
            id: 'RET-01',
            employeeId: 'EMP-RETRO',
            sourcePayRunId: 'RUN-2026-11',
            sourcePeriodCode: '2026-11',
            reason: 'Promotion back-pay effective Nov 1',
            grossDelta: Money::fromMajor('50000.00'),
            bhtDelta: Money::fromMajor('50000.00'),
            taxable: true,
            createdBy: 'hr_admin_1',
        );

        $snapRetro = $this->calculator->calculate(
            new EmployeePeriodInput($comp, retroAdjustments: [$retro]),
            $period,
            $this->pitaRules,
        );

        $this->assertSame('250000.00', $snapRetro->totalGross->toMajorString());
        $this->assertSame('20000.00', $snapRetro->employeePension->toMajorString()); // 8% of (200k + 50k)

        // Excessive voluntary deduction must clamp net pay to 0.00 and report shortfall
        $snapClamped = $this->calculator->calculate(
            new EmployeePeriodInput(
                compensation: $comp,
                voluntaryDeductions: [
                    new PayrollLineItem('LOAN', 'Full Loan Payoff', PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION, Money::fromMajor('300000.00'), false),
                ],
            ),
            $period,
            $this->pitaRules,
        );

        $this->assertSame('0.00', $snapClamped->netPay->toMajorString());
        $this->assertTrue($snapClamped->deductionShortfall->isPositive());
    }
}
