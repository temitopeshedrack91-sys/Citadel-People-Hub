<?php

declare(strict_types=1);

namespace Tests\Unit\Payroll;

use App\Domain\Payroll\Audit\InMemoryAuditTrail;
use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\Engine\PayrollCalculator;
use App\Domain\Payroll\Exceptions\ImmutablePayRunException;
use App\Domain\Payroll\Exceptions\InvalidPayRunTransitionException;
use App\Domain\Payroll\Lifecycle\PayRun;
use App\Domain\Payroll\Lifecycle\PayRunManager;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use App\Domain\Payroll\ValueObjects\PayRunStatus;
use DateTimeImmutable;
use PHPUnit\Framework\TestCase;

final class PayRunLifecycleAndAuditTest extends TestCase
{
    private InMemoryAuditTrail $audit;
    private PayRunManager $manager;
    private TaxRuleSet $rules;

    protected function setUp(): void
    {
        parent::setUp();
        $this->audit = new InMemoryAuditTrail();
        $this->manager = new PayRunManager(new PayrollCalculator(), $this->audit);
        $config = require dirname(__DIR__, 3) . '/config/payroll_rules.php';
        $this->rules = TaxRuleSet::fromArray($config['rule_sets']['ng_pita_legacy']);
    }

    public function test_full_pay_run_lifecycle_multi_step_approval_and_immutability(): void
    {
        $period = new PayPeriod('2026-12', new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-31'));
        $emp = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-1',
            employeeName: 'Adaeze Okafor',
            role: 'Faculty Lead',
            annualGross: Money::fromMajor('4800000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2024-01-01'),
        );

        $run = $this->manager->createDraftRun('RUN-2026-12', $period, $this->rules, [new EmployeePeriodInput($emp)], 'payroll_officer_1');
        $this->assertSame(PayRunStatus::Draft, $run->status());

        // Submit for review -> reject back to draft -> re-submit
        $this->manager->submitForReview($run, 'payroll_officer_1');
        $this->assertSame(PayRunStatus::InReview, $run->status());

        $this->manager->reject($run, 'hr_mgr_1', 'hr_manager', 'Missing December leave allowance');
        $this->assertSame(PayRunStatus::Draft, $run->status());

        // Re-submit and test wrong role order is blocked
        $this->manager->submitForReview($run, 'payroll_officer_1');
        try {
            $this->manager->approve($run, 'fin_ctrl_1', 'finance_controller');
            $this->fail('Finance controller should not approve before HR manager.');
        } catch (InvalidPayRunTransitionException) {
            $this->assertSame(PayRunStatus::InReview, $run->status());
        }

        // Proper two-stage approval -> Approved -> Finalized -> Disbursed
        $this->manager->approve($run, 'hr_mgr_1', 'hr_manager', 'Verified headcount and attendance');
        $this->assertSame(PayRunStatus::InReview, $run->status());

        $this->manager->approve($run, 'fin_ctrl_1', 'finance_controller', 'Verified tax and cashflow');
        $this->assertSame(PayRunStatus::Approved, $run->status());

        $this->manager->finalize($run, 'fin_ctrl_1');
        $this->assertSame(PayRunStatus::Finalized, $run->status());
        $this->assertNotNull($run->lockHash());

        // Any attempt to overwrite or mutate a finalized run must throw ImmutablePayRunException
        $this->expectException(ImmutablePayRunException::class);
        $this->manager->recalculateEmployee($run, new EmployeePeriodInput($emp), $this->rules, 'payroll_officer_1', 'Silent overwrite attempt');
    }

    public function test_auditable_adjustment_run_for_finalized_run_and_compensation_audit(): void
    {
        $period = new PayPeriod('2026-12', new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-31'));
        $empBefore = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-2',
            employeeName: 'Chinedu Eze',
            role: 'Lecturer',
            annualGross: Money::fromMajor('3600000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-01-01'),
            hireDate: new DateTimeImmutable('2024-01-01'),
        );

        $run = $this->manager->createDraftRun(
            'RUN-2026-12',
            $period,
            $this->rules,
            [new EmployeePeriodInput($empBefore)],
            'payroll_officer_1',
            ['finance_controller'],
        );
        $this->manager->submitForReview($run, 'payroll_officer_1');
        $this->manager->approve($run, 'fin_1', 'finance_controller');
        $this->manager->finalize($run, 'fin_1');
        $this->manager->markDisbursed($run, 'treasury_1', 'NIBSS-BATCH-20261224');
        $this->assertSame(PayRunStatus::Disbursed, $run->status());

        // Compensation revision audited
        $empAfter = EmployeeCompensation::fromAnnualPackage(
            employeeId: 'EMP-2',
            employeeName: 'Chinedu Eze',
            role: 'Senior Lecturer',
            annualGross: Money::fromMajor('4200000.00'),
            payFrequency: PayFrequency::Monthly,
            effectiveFrom: new DateTimeImmutable('2026-12-01'),
            hireDate: new DateTimeImmutable('2024-01-01'),
        );
        $this->manager->auditCompensationChange($empBefore, $empAfter, 'hr_director', 'Backdated December promotion');

        // Create an auditable off-cycle adjustment run instead of overwriting RUN-2026-12
        $retro = $this->manager->buildRetroAdjustment(
            id: 'ADJ-001',
            employeeId: 'EMP-2',
            finalizedSourceRun: $run,
            reason: 'December promotion differential',
            grossDelta: Money::fromMajor('50000.00'),
            bhtDelta: Money::fromMajor('50000.00'),
            taxable: true,
            actorId: 'hr_director',
        );

        $adjRun = $this->manager->createAdjustmentRunForFinalizedRun(
            adjustmentRunId: 'RUN-2026-12-ADJ-1',
            finalizedRun: $run,
            ruleSet: $this->rules,
            adjustmentInputs: [new EmployeePeriodInput($empBefore, explicitDaysWorked: 0, retroAdjustments: [$retro])],
            actorId: 'payroll_officer_1',
            reason: 'Off-cycle promotion differential for finalized Dec 2026 run',
        );

        $this->assertSame(PayRun::TYPE_OFF_CYCLE_ADJUSTMENT, $adjRun->runType);
        $this->assertSame('RUN-2026-12', $adjRun->parentFinalizedRunId);
        $this->assertSame('50000.00', $adjRun->totalGross()->toMajorString());

        // Verify complete audit trail for both compensation and pay runs
        $compAudits = $this->audit->forEntity('employee_compensation', 'EMP-2');
        $this->assertCount(1, $compAudits);
        $this->assertSame('300000.00', $compAudits[0]->before['gross']);
        $this->assertSame('350000.00', $compAudits[0]->after['gross']);

        $adjAudits = $this->audit->forEntity('pay_run', 'RUN-2026-12-ADJ-1');
        $this->assertCount(1, $adjAudits);
        $this->assertSame('created_adjustment_run', $adjAudits[0]->action);
    }

    public function test_variance_report_detects_added_removed_and_changed_employees(): void
    {
        $novPeriod = new PayPeriod('2026-11', new DateTimeImmutable('2026-11-01'), new DateTimeImmutable('2026-11-30'));
        $decPeriod = new PayPeriod('2026-12', new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-31'));

        $emp1 = EmployeeCompensation::fromAnnualPackage('EMP-1', 'Alice', 'Lead', Money::fromMajor('3600000.00'), PayFrequency::Monthly, new DateTimeImmutable('2026-01-01'), new DateTimeImmutable('2024-01-01'));
        $emp2 = EmployeeCompensation::fromAnnualPackage('EMP-2', 'Bob', 'Officer', Money::fromMajor('2400000.00'), PayFrequency::Monthly, new DateTimeImmutable('2026-01-01'), new DateTimeImmutable('2024-01-01'));
        $emp3 = EmployeeCompensation::fromAnnualPackage('EMP-3', 'Clara', 'Analyst', Money::fromMajor('3000000.00'), PayFrequency::Monthly, new DateTimeImmutable('2026-12-01'), new DateTimeImmutable('2026-12-01'));

        $novRun = $this->manager->createDraftRun('RUN-2026-11', $novPeriod, $this->rules, [new EmployeePeriodInput($emp1), new EmployeePeriodInput($emp2)], 'hr_1');
        $decRun = $this->manager->createDraftRun('RUN-2026-12', $decPeriod, $this->rules, [new EmployeePeriodInput($emp1), new EmployeePeriodInput($emp3)], 'hr_1');

        $variance = $this->manager->generateVarianceReport($novRun, $decRun);

        $this->assertSame('unchanged', $variance->employeeVariances['EMP-1']['status']);
        $this->assertSame('removed', $variance->employeeVariances['EMP-2']['status']);
        $this->assertSame('added', $variance->employeeVariances['EMP-3']['status']);
        // Net gross delta = +250,000 (Clara) - 200,000 (Bob) = +50,000
        $this->assertSame('50000.00', $variance->totalGrossDelta->toMajorString());
    }
}
