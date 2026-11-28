<?php

namespace App\Services;

use App\Models\ClaimEvent;
use App\Models\ClaimExpense;
use App\Models\ClaimRequest;
use App\Models\Employee;
use App\Models\ExpenseType;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;
use RuntimeException;

class ClaimService
{
    /**
     * Create a new Claim Request with optional initial expense line items.
     */
    public function createClaimRequest(array $payload, ?User $creator = null): ClaimRequest
    {
        return DB::transaction(function () use ($payload, $creator) {
            $employee = Employee::findOrFail($payload['employee_id']);
            $claimEvent = ClaimEvent::findOrFail($payload['claim_event_id']);

            $year = Carbon::now()->year;
            $prefix = sprintf('CLM-%d-', $year);
            $claimNumber = DocumentSequenceService::nextCode('CLM', (string) $year, 4, function () use ($prefix): int {
                $latestNumber = ClaimRequest::query()
                    ->where('claim_number', 'like', $prefix.'%')
                    ->lockForUpdate()
                    ->orderByDesc('claim_number')
                    ->value('claim_number');

                if (is_string($latestNumber) && preg_match('/^CLM-\d{4}-(\d+)$/', $latestNumber, $matches)) {
                    return (int) $matches[1];
                }

                return 0;
            });

            while (ClaimRequest::query()->where('claim_number', $claimNumber)->exists()) {
                $claimNumber = DocumentSequenceService::nextCode('CLM', (string) $year, 4);
            }

            $initialStatus = strtoupper($payload['status'] ?? ClaimRequest::STATUS_INITIATED);
            if (! in_array($initialStatus, [ClaimRequest::STATUS_INITIATED, ClaimRequest::STATUS_SUBMITTED], true)) {
                $initialStatus = ClaimRequest::STATUS_INITIATED;
            }

            $claim = ClaimRequest::create([
                'claim_number' => $claimNumber,
                'employee_id' => $employee->id,
                'claim_event_id' => $claimEvent->id,
                'currency' => $payload['currency'] ?? 'NGN',
                'description' => $payload['description'] ?? null,
                'remarks' => $payload['remarks'] ?? null,
                'status' => ClaimRequest::STATUS_INITIATED,
                'submitted_at' => null,
                'total_amount' => 0,
            ]);

            if (! empty($payload['expenses']) && is_array($payload['expenses'])) {
                foreach ($payload['expenses'] as $expData) {
                    $this->createExpenseLineItem($claim, $expData);
                }
            }

            if ($initialStatus === ClaimRequest::STATUS_SUBMITTED) {
                $claim->status = ClaimRequest::STATUS_SUBMITTED;
                $claim->submitted_at = now();
                $claim->save();
            }

            return $claim->fresh(['employee', 'claimEvent', 'expenses.expenseType']);
        });
    }

    /**
     * Add an itemized expense line item to a claim request.
     */
    public function addExpenseItem(ClaimRequest $claim, array $payload): ClaimExpense
    {
        return DB::transaction(function () use ($claim, $payload) {
            $lockedClaim = ClaimRequest::query()->lockForUpdate()->findOrFail($claim->id);
            if ($lockedClaim->status !== ClaimRequest::STATUS_INITIATED) {
                throw new RuntimeException("Cannot add expenses to a claim in '{$lockedClaim->status}' status. Only INITIATED claims can be modified.");
            }

            return $this->createExpenseLineItem($lockedClaim, $payload);
        });
    }

    /**
     * Remove an expense item and recalculate claim total.
     */
    public function removeExpenseItem(ClaimExpense $expense): void
    {
        DB::transaction(function () use ($expense): void {
            $lockedClaim = ClaimRequest::query()->lockForUpdate()->findOrFail($expense->claim_request_id);
            if ($lockedClaim->status !== ClaimRequest::STATUS_INITIATED) {
                throw new RuntimeException("Cannot modify expenses for a claim in '{$lockedClaim->status}' status. Only INITIATED claims can be modified.");
            }

            $lockedExpense = ClaimExpense::query()
                ->where('id', $expense->id)
                ->where('claim_request_id', $lockedClaim->id)
                ->lockForUpdate()
                ->firstOrFail();

            $lockedExpense->delete();
            $lockedClaim->recalculateTotal();
        });
    }

    /**
     * Perform workflow state transitions adhering to OrangeHRM Claim state machine.
     * Transitions:
     * - SUBMIT: INITIATED -> SUBMITTED
     * - APPROVE: SUBMITTED -> APPROVED
     * - REJECT: SUBMITTED -> REJECTED
     * - CANCEL: INITIATED / SUBMITTED -> CANCELLED
     * - PAY: APPROVED -> PAID
     */
    public function performAction(ClaimRequest $claim, string $action, ?User $actor = null, ?string $reason = null): ClaimRequest
    {
        $normalizedAction = strtoupper(trim($action));

        return DB::transaction(function () use ($claim, $normalizedAction, $action, $actor, $reason) {
            $lockedClaim = ClaimRequest::query()->lockForUpdate()->findOrFail($claim->id);

            switch ($normalizedAction) {
                case 'SUBMIT':
                    if ($lockedClaim->status !== ClaimRequest::STATUS_INITIATED) {
                        throw new RuntimeException("Cannot submit a claim in '{$lockedClaim->status}' status. Only INITIATED claims can be submitted.");
                    }
                    $lockedClaim->status = ClaimRequest::STATUS_SUBMITTED;
                    $lockedClaim->submitted_at = now();
                    break;

                case 'APPROVE':
                    if ($lockedClaim->status !== ClaimRequest::STATUS_SUBMITTED) {
                        throw new RuntimeException("Cannot approve a claim in '{$lockedClaim->status}' status. Only SUBMITTED claims can be approved.");
                    }
                    $lockedClaim->status = ClaimRequest::STATUS_APPROVED;
                    $lockedClaim->approved_at = now();
                    $lockedClaim->approved_by = $actor?->id;
                    break;

                case 'REJECT':
                    if ($lockedClaim->status !== ClaimRequest::STATUS_SUBMITTED) {
                        throw new RuntimeException("Cannot reject a claim in '{$lockedClaim->status}' status. Only SUBMITTED claims can be rejected.");
                    }
                    if (empty($reason)) {
                        throw new InvalidArgumentException("A rejection reason is required when rejecting a claim request.");
                    }
                    $lockedClaim->status = ClaimRequest::STATUS_REJECTED;
                    $lockedClaim->rejection_reason = $reason;
                    break;

                case 'CANCEL':
                    if (! in_array($lockedClaim->status, [ClaimRequest::STATUS_INITIATED, ClaimRequest::STATUS_SUBMITTED], true)) {
                        throw new RuntimeException("Cannot cancel a claim in '{$lockedClaim->status}' status.");
                    }
                    $lockedClaim->status = ClaimRequest::STATUS_CANCELLED;
                    break;

                case 'PAY':
                    if ($lockedClaim->status !== ClaimRequest::STATUS_APPROVED) {
                        throw new RuntimeException("Cannot mark claim as paid in '{$lockedClaim->status}' status. Claim must be APPROVED first.");
                    }
                    $lockedClaim->status = ClaimRequest::STATUS_PAID;
                    $lockedClaim->paid_at = now();
                    $lockedClaim->paid_by = $actor?->id;
                    break;

                default:
                    throw new InvalidArgumentException("Unrecognized claim action '{$action}'. Valid actions are SUBMIT, APPROVE, REJECT, CANCEL, PAY.");
            }

            $lockedClaim->save();

            return $lockedClaim->fresh(['employee', 'claimEvent', 'expenses.expenseType', 'approver', 'payer']);
        });
    }

    private function createExpenseLineItem(ClaimRequest $claim, array $payload): ClaimExpense
    {
        $expenseType = ExpenseType::findOrFail($payload['expense_type_id']);

        $expense = ClaimExpense::create([
            'claim_request_id' => $claim->id,
            'expense_type_id' => $expenseType->id,
            'expense_date' => $payload['expense_date'] ?? now()->format('Y-m-d'),
            'amount' => $payload['amount'],
            'currency' => $payload['currency'] ?? $claim->currency,
            'note' => $payload['note'] ?? null,
            'receipt_url' => $payload['receipt_url'] ?? null,
        ]);

        $claim->recalculateTotal();

        return $expense;
    }
}
