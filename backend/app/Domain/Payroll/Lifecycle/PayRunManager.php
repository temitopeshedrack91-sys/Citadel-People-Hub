<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Lifecycle;

use App\Domain\Payroll\Audit\AuditTrailInterface;
use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\DTO\RetroAdjustment;
use App\Domain\Payroll\DTO\VarianceReport;
use App\Domain\Payroll\Engine\PayrollCalculator;
use App\Domain\Payroll\Exceptions\ImmutablePayRunException;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use InvalidArgumentException;

/**
 * Application service coordinating pay runs, multi-step approvals, variance reports,
 * compensation audit logging, and off-cycle adjustment runs against finalized pay runs.
 */
final class PayRunManager
{
    public function __construct(
        private readonly PayrollCalculator $calculator,
        private readonly AuditTrailInterface $auditTrail,
    ) {}

    /**
     * @param  list<EmployeePeriodInput>  $inputs
     * @param  list<string>  $requiredApprovalRoles
     */
    public function createDraftRun(
        string $runId,
        PayPeriod $period,
        TaxRuleSet $ruleSet,
        array $inputs,
        string $actorId,
        array $requiredApprovalRoles = ['hr_manager', 'finance_controller'],
    ): PayRun {
        $run = new PayRun(
            id: $runId,
            period: $period,
            currency: $ruleSet->currency,
            taxRuleCode: $ruleSet->code,
            runType: PayRun::TYPE_REGULAR,
            parentFinalizedRunId: null,
            requiredApprovalRoles: $requiredApprovalRoles,
        );

        foreach ($inputs as $input) {
            $snapshot = $this->calculator->calculate($input, $period, $ruleSet);
            $run->putPayslip($snapshot);
        }

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'created_draft',
            actorId: $actorId,
            before: null,
            after: $run->summary(),
        );

        return $run;
    }

    /**
     * Recalculate a single employee's payslip in a Draft pay run.
     * Throws ImmutablePayRunException if the run is finalized.
     */
    public function recalculateEmployee(
        PayRun $run,
        EmployeePeriodInput $input,
        TaxRuleSet $ruleSet,
        string $actorId,
        string $reason,
    ): PayRun {
        $empId = $input->compensation->employeeId;
        $before = isset($run->payslips()[$empId])
            ? ['net_pay' => $run->payslips()[$empId]->netPay->toMajorString(), 'total_gross' => $run->payslips()[$empId]->totalGross->toMajorString()]
            : null;

        $snapshot = $this->calculator->calculate($input, $run->period, $ruleSet);
        $run->putPayslip($snapshot);

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'recalculated_employee',
            actorId: $actorId,
            before: $before,
            after: ['employee_id' => $empId, 'net_pay' => $snapshot->netPay->toMajorString(), 'total_gross' => $snapshot->totalGross->toMajorString()],
            reason: $reason,
        );

        return $run;
    }

    public function submitForReview(PayRun $run, string $actorId): void
    {
        $before = ['status' => $run->status()->value];
        $run->submitForReview();

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'submitted_for_review',
            actorId: $actorId,
            before: $before,
            after: ['status' => $run->status()->value],
        );
    }

    public function approve(PayRun $run, string $approverId, string $role, ?string $comment = null): ApprovalRecord
    {
        $before = ['status' => $run->status()->value];
        $record = $run->recordApproval($approverId, $role, $comment);

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'approved_step_' . $record->stepOrder,
            actorId: $approverId,
            before: $before,
            after: ['status' => $run->status()->value, 'role' => $role],
            reason: $comment,
        );

        return $record;
    }

    public function reject(PayRun $run, string $approverId, string $role, string $reason): ApprovalRecord
    {
        $before = ['status' => $run->status()->value];
        $record = $run->rejectToDraft($approverId, $role, $reason);

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'rejected_to_draft',
            actorId: $approverId,
            before: $before,
            after: ['status' => $run->status()->value, 'role' => $role],
            reason: $reason,
        );

        return $record;
    }

    public function finalize(PayRun $run, string $actorId): void
    {
        $before = ['status' => $run->status()->value];
        $run->finalize($actorId);

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'finalized_and_locked',
            actorId: $actorId,
            before: $before,
            after: $run->summary(),
        );
    }

    public function markDisbursed(PayRun $run, string $actorId, string $bankBatchReference): void
    {
        $before = ['status' => $run->status()->value];
        $run->markDisbursed();

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $run->id,
            action: 'marked_disbursed',
            actorId: $actorId,
            before: $before,
            after: ['status' => $run->status()->value, 'bank_batch_reference' => $bankBatchReference],
        );
    }

    /**
     * Create an auditable off-cycle adjustment run referencing a finalized pay run,
     * rather than mutating or overwriting the locked run.
     *
     * @param  list<EmployeePeriodInput>  $adjustmentInputs
     * @param  list<string>  $requiredApprovalRoles
     */
    public function createAdjustmentRunForFinalizedRun(
        string $adjustmentRunId,
        PayRun $finalizedRun,
        TaxRuleSet $ruleSet,
        array $adjustmentInputs,
        string $actorId,
        string $reason,
        array $requiredApprovalRoles = ['finance_controller'],
    ): PayRun {
        if (! $finalizedRun->status()->isLocked()) {
            throw new ImmutablePayRunException(
                "Source pay run {$finalizedRun->id} is not finalized; edit it directly while in draft instead of creating an adjustment run."
            );
        }

        if (trim($reason) === '') {
            throw new InvalidArgumentException('An audit reason is required to create an adjustment run.');
        }

        $adjustmentRun = new PayRun(
            id: $adjustmentRunId,
            period: $finalizedRun->period,
            currency: $ruleSet->currency,
            taxRuleCode: $ruleSet->code,
            runType: PayRun::TYPE_OFF_CYCLE_ADJUSTMENT,
            parentFinalizedRunId: $finalizedRun->id,
            requiredApprovalRoles: $requiredApprovalRoles,
        );

        foreach ($adjustmentInputs as $input) {
            $snapshot = $this->calculator->calculate($input, $finalizedRun->period, $ruleSet);
            $adjustmentRun->putPayslip($snapshot);
        }

        $this->auditTrail->record(
            entityType: 'pay_run',
            entityId: $adjustmentRun->id,
            action: 'created_adjustment_run',
            actorId: $actorId,
            before: ['parent_finalized_run_id' => $finalizedRun->id],
            after: $adjustmentRun->summary(),
            reason: $reason,
        );

        return $adjustmentRun;
    }

    /**
     * Record a compensation change in the audit trail (effective-dated update).
     */
    public function auditCompensationChange(
        ?EmployeeCompensation $previous,
        EmployeeCompensation $updated,
        string $actorId,
        string $reason,
    ): void {
        $this->auditTrail->record(
            entityType: 'employee_compensation',
            entityId: $updated->employeeId,
            action: $previous === null ? 'compensation_created' : 'compensation_updated',
            actorId: $actorId,
            before: $previous !== null ? [
                'effective_from' => $previous->effectiveFrom->format('Y-m-d'),
                'basic' => $previous->basicSalary->toMajorString(),
                'housing' => $previous->housingAllowance->toMajorString(),
                'transport' => $previous->transportAllowance->toMajorString(),
                'gross' => $previous->periodicRecurringGross()->toMajorString(),
            ] : null,
            after: [
                'effective_from' => $updated->effectiveFrom->format('Y-m-d'),
                'basic' => $updated->basicSalary->toMajorString(),
                'housing' => $updated->housingAllowance->toMajorString(),
                'transport' => $updated->transportAllowance->toMajorString(),
                'gross' => $updated->periodicRecurringGross()->toMajorString(),
            ],
            reason: $reason,
        );
    }

    /**
     * Generate a pre-approval variance report comparing the current pay run to a baseline run.
     */
    public function generateVarianceReport(PayRun $baseline, PayRun $current): VarianceReport
    {
        $currency = $current->currency;
        $zero = Money::zero($currency);

        $allEmployeeIds = array_unique(array_merge(
            array_keys($baseline->payslips()),
            array_keys($current->payslips()),
        ));
        sort($allEmployeeIds);

        $employeeVariances = [];
        foreach ($allEmployeeIds as $empId) {
            $prev = $baseline->payslips()[$empId] ?? null;
            $curr = $current->payslips()[$empId] ?? null;

            $prevGross = $prev?->totalGross ?? $zero;
            $currGross = $curr?->totalGross ?? $zero;
            $prevNet = $prev?->netPay ?? $zero;
            $currNet = $curr?->netPay ?? $zero;

            $status = match (true) {
                $prev === null => 'added',
                $curr === null => 'removed',
                $prevNet->equals($currNet) && $prevGross->equals($currGross) => 'unchanged',
                default => 'changed',
            };

            $employeeVariances[$empId] = [
                'employee_id' => $empId,
                'employee_name' => $curr?->employeeName ?? $prev->employeeName,
                'status' => $status,
                'previous_gross' => $prevGross->toMajorString(),
                'current_gross' => $currGross->toMajorString(),
                'gross_delta' => $currGross->subtract($prevGross)->toMajorString(),
                'previous_net' => $prevNet->toMajorString(),
                'current_net' => $currNet->toMajorString(),
                'net_delta' => $currNet->subtract($prevNet)->toMajorString(),
            ];
        }

        return new VarianceReport(
            baselineRunId: $baseline->id,
            currentRunId: $current->id,
            totalGrossDelta: $current->totalGross()->subtract($baseline->totalGross()),
            totalTaxDelta: $current->totalPayeTax()->subtract($baseline->totalPayeTax()),
            totalNetDelta: $current->totalNetPay()->subtract($baseline->totalNetPay()),
            totalEmployerCostDelta: $current->totalEmployerCost()->subtract($baseline->totalEmployerCost()),
            employeeVariances: $employeeVariances,
        );
    }

    /**
     * Convenience helper for creating a validated RetroAdjustment DTO.
     */
    public function buildRetroAdjustment(
        string $id,
        string $employeeId,
        PayRun $finalizedSourceRun,
        string $reason,
        Money $grossDelta,
        Money $bhtDelta,
        bool $taxable,
        string $actorId,
    ): RetroAdjustment {
        if (! $finalizedSourceRun->status()->isLocked()) {
            throw new ImmutablePayRunException(
                "Retro adjustments may only reference finalized pay runs; {$finalizedSourceRun->id} is {$finalizedSourceRun->status()->value}."
            );
        }

        return new RetroAdjustment(
            id: $id,
            employeeId: $employeeId,
            sourcePayRunId: $finalizedSourceRun->id,
            sourcePeriodCode: $finalizedSourceRun->period->code,
            reason: $reason,
            grossDelta: $grossDelta,
            bhtDelta: $bhtDelta,
            taxable: $taxable,
            createdBy: $actorId,
        );
    }
}
