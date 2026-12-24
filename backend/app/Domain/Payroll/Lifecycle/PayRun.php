<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Lifecycle;

use App\Domain\Payroll\DTO\PayslipSnapshot;
use App\Domain\Payroll\Exceptions\ImmutablePayRunException;
use App\Domain\Payroll\Exceptions\InvalidPayRunTransitionException;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use App\Domain\Payroll\ValueObjects\PayRunStatus;
use DateTimeImmutable;

/**
 * PayRun aggregate root enforcing lifecycle state machine, multi-step approval,
 * locking, and strict post-finalization immutability.
 */
final class PayRun
{
    public const TYPE_REGULAR = 'regular';
    public const TYPE_OFF_CYCLE_ADJUSTMENT = 'off_cycle_adjustment';

    private PayRunStatus $status = PayRunStatus::Draft;

    /** @var array<string, PayslipSnapshot> keyed by employeeId */
    private array $payslips = [];

    /** @var list<ApprovalRecord> */
    private array $approvals = [];

    private ?DateTimeImmutable $finalizedAt = null;
    private ?string $finalizedBy = null;
    private ?string $lockHash = null;

    /**
     * @param  list<string>  $requiredApprovalRoles  Ordered approval stages (e.g., ['hr_manager', 'finance_controller'])
     */
    public function __construct(
        public readonly string $id,
        public readonly PayPeriod $period,
        public readonly string $currency,
        public readonly string $taxRuleCode,
        public readonly string $runType = self::TYPE_REGULAR,
        public readonly ?string $parentFinalizedRunId = null,
        public readonly array $requiredApprovalRoles = ['hr_manager', 'finance_controller'],
    ) {}

    public function status(): PayRunStatus
    {
        return $this->status;
    }

    public function finalizedAt(): ?DateTimeImmutable
    {
        return $this->finalizedAt;
    }

    public function finalizedBy(): ?string
    {
        return $this->finalizedBy;
    }

    public function lockHash(): ?string
    {
        return $this->lockHash;
    }

    /**
     * @return array<string, PayslipSnapshot>
     */
    public function payslips(): array
    {
        return $this->payslips;
    }

    /**
     * @return list<ApprovalRecord>
     */
    public function approvals(): array
    {
        return $this->approvals;
    }

    public function putPayslip(PayslipSnapshot $snapshot): void
    {
        $this->assertMutable();
        $this->payslips[$snapshot->employeeId] = $snapshot;
    }

    public function removePayslip(string $employeeId): void
    {
        $this->assertMutable();
        unset($this->payslips[$employeeId]);
    }

    public function submitForReview(): void
    {
        if ($this->payslips === []) {
            throw new InvalidPayRunTransitionException('Cannot submit an empty pay run for review.');
        }
        $this->transitionTo(PayRunStatus::InReview);
    }

    public function recordApproval(string $approverId, string $role, ?string $comment = null): ApprovalRecord
    {
        if ($this->status !== PayRunStatus::InReview) {
            throw new InvalidPayRunTransitionException(
                "Cannot approve pay run {$this->id} while in status {$this->status->value}."
            );
        }

        $approvedCount = count(array_filter(
            $this->approvals,
            static fn (ApprovalRecord $r): bool => $r->decision === ApprovalRecord::DECISION_APPROVED,
        ));

        $expectedRole = $this->requiredApprovalRoles[$approvedCount] ?? null;
        if ($expectedRole !== null && $role !== $expectedRole) {
            throw new InvalidPayRunTransitionException(
                "Expected approval from role '{$expectedRole}' at step " . ($approvedCount + 1) . ", got '{$role}'."
            );
        }

        $record = new ApprovalRecord(
            stepOrder: $approvedCount + 1,
            approverId: $approverId,
            approverRole: $role,
            decision: ApprovalRecord::DECISION_APPROVED,
            decidedAt: new DateTimeImmutable(),
            comment: $comment,
        );
        $this->approvals[] = $record;

        if (($approvedCount + 1) >= count($this->requiredApprovalRoles)) {
            $this->transitionTo(PayRunStatus::Approved);
        }

        return $record;
    }

    public function rejectToDraft(string $approverId, string $role, string $reason): ApprovalRecord
    {
        if ($this->status->isLocked()) {
            throw new ImmutablePayRunException("Pay run {$this->id} is finalized/locked and cannot be rejected or reopened.");
        }

        if (! $this->status->canTransitionTo(PayRunStatus::Draft)) {
            throw new InvalidPayRunTransitionException(
                "Cannot reject pay run {$this->id} from status {$this->status->value}."
            );
        }

        $record = new ApprovalRecord(
            stepOrder: count($this->approvals) + 1,
            approverId: $approverId,
            approverRole: $role,
            decision: ApprovalRecord::DECISION_REJECTED,
            decidedAt: new DateTimeImmutable(),
            comment: $reason,
        );
        $this->approvals[] = $record;
        // Clear prior approval cycle progress so re-submission requires fresh sign-off
        $this->approvals = [$record];
        $this->status = PayRunStatus::Draft;

        return $record;
    }

    public function finalize(string $actorId): void
    {
        if ($this->status->isLocked()) {
            throw new ImmutablePayRunException("Pay run {$this->id} is already finalized.");
        }

        $this->transitionTo(PayRunStatus::Finalized);
        $this->finalizedAt = new DateTimeImmutable();
        $this->finalizedBy = $actorId;
        $this->lockHash = $this->computeIntegrityHash();
    }

    public function markDisbursed(): void
    {
        $this->transitionTo(PayRunStatus::Disbursed);
    }

    public function totalGross(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->totalGross);
    }

    public function totalPayeTax(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->payeTax);
    }

    public function totalEmployeePension(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->employeePension);
    }

    public function totalDeductions(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->totalDeductions);
    }

    public function totalNetPay(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->netPay);
    }

    public function totalEmployerPension(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->employerPension);
    }

    public function totalEmployerNsitf(): Money
    {
        return $this->sum(static fn (PayslipSnapshot $p): Money => $p->employerNsitf);
    }

    public function totalEmployerCost(): Money
    {
        return $this->totalGross()
            ->add($this->totalEmployerPension())
            ->add($this->totalEmployerNsitf());
    }

    public function summary(): array
    {
        return [
            'run_id' => $this->id,
            'period_code' => $this->period->code,
            'run_type' => $this->runType,
            'status' => $this->status->value,
            'employee_count' => count($this->payslips),
            'total_gross' => $this->totalGross()->toMajorString(),
            'total_paye_tax' => $this->totalPayeTax()->toMajorString(),
            'total_employee_pension' => $this->totalEmployeePension()->toMajorString(),
            'total_deductions' => $this->totalDeductions()->toMajorString(),
            'total_net_pay' => $this->totalNetPay()->toMajorString(),
            'total_employer_pension' => $this->totalEmployerPension()->toMajorString(),
            'total_employer_nsitf' => $this->totalEmployerNsitf()->toMajorString(),
            'total_employer_cost' => $this->totalEmployerCost()->toMajorString(),
            'lock_hash' => $this->lockHash,
        ];
    }

    private function assertMutable(): void
    {
        if ($this->status->isLocked()) {
            throw new ImmutablePayRunException(
                "Pay run {$this->id} is {$this->status->value} and immutable. Create an auditable adjustment run instead."
            );
        }

        if (! $this->status->isMutable()) {
            throw new InvalidPayRunTransitionException(
                "Pay run {$this->id} cannot be modified while in status {$this->status->value}. Reject back to draft first."
            );
        }
    }

    private function transitionTo(PayRunStatus $next): void
    {
        if (! $this->status->canTransitionTo($next)) {
            throw new InvalidPayRunTransitionException(
                "Illegal pay run transition from {$this->status->value} to {$next->value}."
            );
        }

        $this->status = $next;
    }

    /**
     * @param  callable(PayslipSnapshot): Money  $selector
     */
    private function sum(callable $selector): Money
    {
        $total = Money::zero($this->currency);
        foreach ($this->payslips as $payslip) {
            $total = $total->add($selector($payslip));
        }

        return $total;
    }

    private function computeIntegrityHash(): string
    {
        $payload = [];
        ksort($this->payslips);
        foreach ($this->payslips as $empId => $snap) {
            $payload[$empId] = [
                'gross' => $snap->totalGross->minorUnits,
                'tax' => $snap->payeTax->minorUnits,
                'deductions' => $snap->totalDeductions->minorUnits,
                'net' => $snap->netPay->minorUnits,
                'rule_hash' => $snap->taxRuleHash,
            ];
        }

        return hash('sha256', json_encode($payload, JSON_THROW_ON_ERROR));
    }
}
