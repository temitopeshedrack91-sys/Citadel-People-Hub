<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domain\Payroll\Audit\DatabaseAuditTrail;
use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\DTO\PayrollLineItem;
use App\Domain\Payroll\DTO\PayslipSnapshot;
use App\Domain\Payroll\DTO\RetroAdjustment;
use App\Domain\Payroll\Engine\PayrollCalculator;
use App\Domain\Payroll\Exceptions\ImmutablePayRunException;
use App\Domain\Payroll\Exceptions\InvalidPayRunTransitionException;
use App\Domain\Payroll\Exceptions\PayrollValidationException;
use App\Domain\Payroll\Lifecycle\ApprovalRecord;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use App\Domain\Payroll\ValueObjects\PayRunStatus;
use App\Http\Controllers\Controller;
use App\Services\PayrollTaxRuleService;
use DateTimeImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use InvalidArgumentException;

/**
 * Production HTTP API for Citadel People Hub HR's config-driven payroll engine.
 * Persists pay runs, immutable payslip snapshots, ordered approvals, and
 * append-only audit logs directly to the database.
 */
final class PayrollEngineController extends Controller
{
    private const HR_ROLES = ['PCCM_SUPER_ADMIN', 'HR_STAFF', 'ADMIN'];
    private const DEFAULT_APPROVAL_ROLES = ['hr_manager', 'finance_controller'];

    public function __construct(
        private readonly PayrollCalculator $calculator,
        private readonly DatabaseAuditTrail $auditTrail,
        private readonly PayrollTaxRuleService $taxRules = new PayrollTaxRuleService(),
    ) {}

    public function taxRules(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $records = $this->taxRules->listAll();
        $result = [];

        foreach ($records as $record) {
            $ruleSet = $record->toDomainRuleSet();
            $result[] = [
                'key' => $record->rules_payload['config_key'] ?? strtolower($record->code),
                'code' => $ruleSet->code,
                'jurisdiction' => $ruleSet->jurisdiction,
                'currency' => $ruleSet->currency,
                'effective_from' => $ruleSet->effectiveFrom->format('Y-m-d'),
                'effective_to' => $ruleSet->effectiveTo?->format('Y-m-d'),
                'rounding_mode' => $ruleSet->roundingMode->value,
                'relief_strategy' => $ruleSet->reliefStrategy,
                'verified_by_legal' => (bool) $record->verified_by_legal,
                'verified_by_finance' => (bool) $record->verified_by_finance,
                'verified_at' => $record->verified_at?->toISOString(),
                'version' => (int) $record->version,
                'rule_hash' => $record->rule_hash ?: $ruleSet->ruleHash(),
                'notes' => $ruleSet->notes,
            ];
        }

        return response()->json([
            'default_rule_set' => config('payroll_rules.default_rule_set'),
            'rule_sets' => $result,
        ]);
    }

    public function calculatePreview(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        try {
            $ruleSet = $this->resolveRuleSet($request->input('tax_rule_set'));
            $period = $this->buildPayPeriod((array) $request->input('period', []));
            $input = $this->buildEmployeeInput((array) $request->input('employee', []), $ruleSet->currency);

            $snapshot = $this->calculator->calculate($input, $period, $ruleSet);

            return response()->json([
                'data' => $this->serializeSnapshot($snapshot),
            ]);
        } catch (PayrollValidationException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'errors' => $e->errors,
            ], 422);
        } catch (InvalidArgumentException $e) {
            return response()->json([
                'message' => $e->getMessage(),
            ], 422);
        }
    }

    public function createRun(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $actorId = (string) ($request->user()?->id ?? 'system');

        try {
            $ruleSet = $this->resolveRuleSet($request->input('tax_rule_set'));
            $period = $this->buildPayPeriod((array) $request->input('period', []));
            $employeesPayload = (array) $request->input('employees', []);

            if ($employeesPayload === []) {
                return response()->json(['message' => 'At least one employee is required to create a pay run.'], 422);
            }

            $snapshots = [];
            foreach ($employeesPayload as $empData) {
                $input = $this->buildEmployeeInput((array) $empData, $ruleSet->currency);
                $snapshots[] = $this->calculator->calculate($input, $period, $ruleSet);
            }

            $runId = (string) Str::uuid();
            $totals = $this->aggregateTotals($snapshots, $ruleSet->currency);

            DB::transaction(function () use ($runId, $period, $ruleSet, $snapshots, $totals, $actorId): void {
                $now = now();
                DB::table('payroll_engine_runs')->insert([
                    'id' => $runId,
                    'period_code' => $period->code,
                    'period_start' => $period->startDate->format('Y-m-d'),
                    'period_end' => $period->endDate->format('Y-m-d'),
                    'pay_frequency' => $period->frequency->value,
                    'proration_basis' => $period->prorationBasis,
                    'run_type' => 'regular',
                    'parent_finalized_run_id' => null,
                    'status' => PayRunStatus::Draft->value,
                    'currency' => $ruleSet->currency,
                    'tax_rule_code' => $ruleSet->code,
                    'tax_rule_hash' => $ruleSet->ruleHash(),
                    'total_gross_minor' => $totals['gross'],
                    'total_paye_minor' => $totals['paye'],
                    'total_deductions_minor' => $totals['deductions'],
                    'total_net_minor' => $totals['net'],
                    'total_employer_pension_minor' => $totals['er_pension'],
                    'total_employer_nsitf_minor' => $totals['er_nsitf'],
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);

                foreach ($snapshots as $snap) {
                    $this->persistSnapshot($runId, $snap, $now);
                }

                $this->auditTrail->record(
                    entityType: 'pay_run',
                    entityId: $runId,
                    action: 'created_draft',
                    actorId: $actorId,
                    before: null,
                    after: [
                        'period_code' => $period->code,
                        'status' => PayRunStatus::Draft->value,
                        'employee_count' => count($snapshots),
                        'total_net' => (new Money($totals['net'], $ruleSet->currency))->toMajorString(),
                    ],
                );
            });

            return response()->json([
                'data' => $this->loadRunPayload($runId),
            ], 201);
        } catch (PayrollValidationException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'errors' => $e->errors,
            ], 422);
        } catch (InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }

    public function showRun(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $payload = $this->loadRunPayload($runId);
        if ($payload === null) {
            return response()->json(['message' => 'Pay run not found.'], 404);
        }

        return response()->json(['data' => $payload]);
    }

    public function submitRun(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $run = DB::table('payroll_engine_runs')->where('id', $runId)->first();
        if (! $run) {
            return response()->json(['message' => 'Pay run not found.'], 404);
        }

        $current = PayRunStatus::from((string) $run->status);
        if (! $current->canTransitionTo(PayRunStatus::InReview)) {
            return response()->json([
                'message' => "Cannot submit pay run from status {$current->value}.",
            ], 409);
        }

        $actorId = (string) ($request->user()?->id ?? 'system');

        DB::transaction(function () use ($runId, $current, $actorId): void {
            DB::table('payroll_engine_runs')->where('id', $runId)->update([
                'status' => PayRunStatus::InReview->value,
                'updated_at' => now(),
            ]);

            $this->auditTrail->record(
                entityType: 'pay_run',
                entityId: $runId,
                action: 'submitted_for_review',
                actorId: $actorId,
                before: ['status' => $current->value],
                after: ['status' => PayRunStatus::InReview->value],
            );
        });

        return response()->json(['data' => $this->loadRunPayload($runId)]);
    }

    public function approveRun(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $role = trim((string) $request->input('role', ''));
        $comment = $request->input('comment');
        $actorId = (string) ($request->user()?->id ?? 'system');

        $errorResponse = null;

        DB::transaction(function () use ($runId, $actorId, $role, $comment, &$errorResponse): void {
            $run = DB::table('payroll_engine_runs')->where('id', $runId)->lockForUpdate()->first();
            if (! $run) {
                $errorResponse = response()->json(['message' => 'Pay run not found.'], 404);

                return;
            }

            $current = PayRunStatus::from((string) $run->status);
            if ($current !== PayRunStatus::InReview) {
                $errorResponse = response()->json([
                    'message' => "Pay run must be in_review to approve (current: {$current->value}).",
                ], 409);

                return;
            }

            $priorApprovals = DB::table('payroll_engine_approvals')
                ->where('pay_run_id', $runId)
                ->where('decision', ApprovalRecord::DECISION_APPROVED)
                ->orderBy('step_order')
                ->get();

            $approvedCount = $priorApprovals->count();
            $expectedRole = self::DEFAULT_APPROVAL_ROLES[$approvedCount] ?? null;
            if ($expectedRole !== null && $role !== $expectedRole) {
                $errorResponse = response()->json([
                    'message' => "Expected approval from role '{$expectedRole}' at step " . ($approvedCount + 1) . ", got '{$role}'.",
                ], 409);

                return;
            }

            // AUD-02: Maker-checker enforcement — prevent the same actor from signing off both approval steps
            $priorApproverIds = $priorApprovals->pluck('approver_id')->map(fn ($id) => (string) $id)->all();
            if (in_array($actorId, $priorApproverIds, true)) {
                $errorResponse = response()->json([
                    'message' => 'Maker-checker violation: a single user cannot approve multiple sequential payroll steps.',
                ], 403);

                return;
            }

            $nextStep = $approvedCount + 1;
            $nextStatus = $nextStep >= count(self::DEFAULT_APPROVAL_ROLES)
                ? PayRunStatus::Approved
                : PayRunStatus::InReview;

            DB::table('payroll_engine_approvals')->insert([
                'id' => (string) Str::uuid(),
                'pay_run_id' => $runId,
                'step_order' => $nextStep,
                'approver_id' => $actorId,
                'approver_role' => $role,
                'decision' => ApprovalRecord::DECISION_APPROVED,
                'comment' => $comment,
                'decided_at' => now(),
            ]);

            if ($nextStatus !== $current) {
                DB::table('payroll_engine_runs')->where('id', $runId)->update([
                    'status' => $nextStatus->value,
                    'updated_at' => now(),
                ]);
            }

            $this->auditTrail->record(
                entityType: 'pay_run',
                entityId: $runId,
                action: "approved_step_{$nextStep}",
                actorId: $actorId,
                before: ['status' => $current->value],
                after: ['status' => $nextStatus->value, 'role' => $role],
                reason: is_string($comment) ? $comment : null,
            );
        });

        if ($errorResponse !== null) {
            return $errorResponse;
        }

        return response()->json(['data' => $this->loadRunPayload($runId)]);
    }

    public function rejectRun(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $run = DB::table('payroll_engine_runs')->where('id', $runId)->first();
        if (! $run) {
            return response()->json(['message' => 'Pay run not found.'], 404);
        }

        $current = PayRunStatus::from((string) $run->status);
        if ($current->isLocked()) {
            return response()->json([
                'message' => "Pay run {$runId} is {$current->value} and immutable. Create an off-cycle adjustment run instead.",
            ], 409);
        }

        if (! $current->canTransitionTo(PayRunStatus::Draft)) {
            return response()->json([
                'message' => "Cannot reject pay run from status {$current->value}.",
            ], 409);
        }

        $reason = trim((string) $request->input('reason', ''));
        if ($reason === '') {
            return response()->json(['message' => 'A rejection reason is required.'], 422);
        }

        $role = trim((string) $request->input('role', 'reviewer'));
        $actorId = (string) ($request->user()?->id ?? 'system');

        DB::transaction(function () use ($runId, $actorId, $role, $reason, $current): void {
            DB::table('payroll_engine_approvals')->where('pay_run_id', $runId)->delete();
            DB::table('payroll_engine_approvals')->insert([
                'id' => (string) Str::uuid(),
                'pay_run_id' => $runId,
                'step_order' => 1,
                'approver_id' => $actorId,
                'approver_role' => $role,
                'decision' => ApprovalRecord::DECISION_REJECTED,
                'comment' => $reason,
                'decided_at' => now(),
            ]);

            DB::table('payroll_engine_runs')->where('id', $runId)->update([
                'status' => PayRunStatus::Draft->value,
                'updated_at' => now(),
            ]);

            $this->auditTrail->record(
                entityType: 'pay_run',
                entityId: $runId,
                action: 'rejected_to_draft',
                actorId: $actorId,
                before: ['status' => $current->value],
                after: ['status' => PayRunStatus::Draft->value, 'role' => $role],
                reason: $reason,
            );
        });

        return response()->json(['data' => $this->loadRunPayload($runId)]);
    }

    public function finalizeRun(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $actorId = (string) ($request->user()?->id ?? 'system');
        $allowUnverifiedException = (bool) $request->boolean('allow_unverified_rule_exception', false);
        $exceptionReason = trim((string) $request->input('exception_reason', ''));
        $errorResponse = null;

        DB::transaction(function () use ($runId, $actorId, $allowUnverifiedException, $exceptionReason, &$errorResponse): void {
            $run = DB::table('payroll_engine_runs')->where('id', $runId)->lockForUpdate()->first();
            if (! $run) {
                $errorResponse = response()->json(['message' => 'Pay run not found.'], 404);

                return;
            }

            $current = PayRunStatus::from((string) $run->status);
            if ($current->isLocked()) {
                $errorResponse = response()->json(['message' => "Pay run {$runId} is already finalized."], 409);

                return;
            }
            if (! $current->canTransitionTo(PayRunStatus::Finalized)) {
                $errorResponse = response()->json([
                    'message' => "Pay run must be approved before finalization (current: {$current->value}).",
                ], 409);

                return;
            }

            // AUD-02: Enforce Legal + Finance verification on the run's DB tax rule set unless explicitly excepted
            if (! empty($run->tax_rule_code)) {
                $dbRule = $this->taxRules->findByCodeOrKey((string) $run->tax_rule_code);
                if ($dbRule !== null && ! $dbRule->isFullyVerified()) {
                    if (! $allowUnverifiedException || mb_strlen($exceptionReason) < 10) {
                        $errorResponse = response()->json([
                            'message' => "Statutory tax rule set '{$dbRule->code}' has not been verified by both Legal and Finance. Verify it or pass allow_unverified_rule_exception=true with an audit exception_reason (min 10 characters).",
                        ], 422);

                        return;
                    }
                }
            }

            $snapshots = DB::table('payroll_payslip_snapshots')
                ->where('pay_run_id', $runId)
                ->orderBy('employee_id')
                ->get();

            $hashPayload = [];
            foreach ($snapshots as $s) {
                $hashPayload[$s->employee_id] = [
                    'gross' => (int) $s->total_gross_minor,
                    'tax' => (int) $s->paye_tax_minor,
                    'deductions' => (int) $s->total_deductions_minor,
                    'net' => (int) $s->net_pay_minor,
                    'rule_hash' => (string) $s->tax_rule_hash,
                ];
            }
            $lockHash = hash('sha256', json_encode($hashPayload, JSON_THROW_ON_ERROR));

            DB::table('payroll_engine_runs')->where('id', $runId)->update([
                'status' => PayRunStatus::Finalized->value,
                'lock_hash' => $lockHash,
                'finalized_by' => $actorId,
                'finalized_at' => now(),
                'updated_at' => now(),
            ]);

            $this->auditTrail->record(
                entityType: 'pay_run',
                entityId: $runId,
                action: 'finalized_and_locked',
                actorId: $actorId,
                before: ['status' => $current->value],
                after: ['status' => PayRunStatus::Finalized->value, 'lock_hash' => $lockHash],
                reason: $allowUnverifiedException ? $exceptionReason : null,
            );
        });

        if ($errorResponse !== null) {
            return $errorResponse;
        }

        return response()->json(['data' => $this->loadRunPayload($runId)]);
    }

    public function createAdjustmentRun(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $parent = DB::table('payroll_engine_runs')->where('id', $runId)->first();
        if (! $parent) {
            return response()->json(['message' => 'Parent pay run not found.'], 404);
        }

        $parentStatus = PayRunStatus::from((string) $parent->status);
        if (! $parentStatus->isLocked()) {
            return response()->json([
                'message' => 'Adjustment runs may only reference finalized pay runs.',
            ], 409);
        }

        $reason = trim((string) $request->input('reason', ''));
        if ($reason === '') {
            return response()->json(['message' => 'An audit reason is required for an adjustment run.'], 422);
        }

        $actorId = (string) ($request->user()?->id ?? 'system');

        try {
            $ruleSet = $this->resolveRuleSet($request->input('tax_rule_set'));
            $period = new PayPeriod(
                code: (string) $parent->period_code,
                startDate: new DateTimeImmutable((string) $parent->period_start),
                endDate: new DateTimeImmutable((string) $parent->period_end),
                frequency: PayFrequency::from((string) $parent->pay_frequency),
                prorationBasis: (string) $parent->proration_basis,
            );

            $employeesPayload = (array) $request->input('employees', []);
            if ($employeesPayload === []) {
                return response()->json(['message' => 'At least one employee adjustment is required.'], 422);
            }

            $snapshots = [];
            foreach ($employeesPayload as $empData) {
                $empData['explicit_days_worked'] = $empData['explicit_days_worked'] ?? 0;
                $input = $this->buildEmployeeInput((array) $empData, $ruleSet->currency, $runId, $period->code, $actorId);
                $snapshots[] = $this->calculator->calculate($input, $period, $ruleSet);
            }

            $adjRunId = (string) Str::uuid();
            $totals = $this->aggregateTotals($snapshots, $ruleSet->currency);

            DB::transaction(function () use ($adjRunId, $runId, $period, $ruleSet, $snapshots, $totals, $actorId, $reason): void {
                $now = now();
                DB::table('payroll_engine_runs')->insert([
                    'id' => $adjRunId,
                    'period_code' => $period->code,
                    'period_start' => $period->startDate->format('Y-m-d'),
                    'period_end' => $period->endDate->format('Y-m-d'),
                    'pay_frequency' => $period->frequency->value,
                    'proration_basis' => $period->prorationBasis,
                    'run_type' => 'off_cycle_adjustment',
                    'parent_finalized_run_id' => $runId,
                    'status' => PayRunStatus::Draft->value,
                    'currency' => $ruleSet->currency,
                    'tax_rule_code' => $ruleSet->code,
                    'tax_rule_hash' => $ruleSet->ruleHash(),
                    'total_gross_minor' => $totals['gross'],
                    'total_paye_minor' => $totals['paye'],
                    'total_deductions_minor' => $totals['deductions'],
                    'total_net_minor' => $totals['net'],
                    'total_employer_pension_minor' => $totals['er_pension'],
                    'total_employer_nsitf_minor' => $totals['er_nsitf'],
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);

                foreach ($snapshots as $snap) {
                    $this->persistSnapshot($adjRunId, $snap, $now);
                }

                $this->auditTrail->record(
                    entityType: 'pay_run',
                    entityId: $adjRunId,
                    action: 'created_adjustment_run',
                    actorId: $actorId,
                    before: ['parent_finalized_run_id' => $runId],
                    after: [
                        'status' => PayRunStatus::Draft->value,
                        'total_gross' => (new Money($totals['gross'], $ruleSet->currency))->toMajorString(),
                        'total_net' => (new Money($totals['net'], $ruleSet->currency))->toMajorString(),
                    ],
                    reason: $reason,
                );
            });

            return response()->json(['data' => $this->loadRunPayload($adjRunId)], 201);
        } catch (PayrollValidationException $e) {
            return response()->json(['message' => $e->getMessage(), 'errors' => $e->errors], 422);
        } catch (ImmutablePayRunException|InvalidPayRunTransitionException $e) {
            return response()->json(['message' => $e->getMessage()], 409);
        }
    }

    public function auditLogs(Request $request, string $runId): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $entries = $this->auditTrail->forEntity('pay_run', $runId);

        return response()->json([
            'data' => array_map(static fn ($e): array => [
                'id' => $e->id,
                'entity_type' => $e->entityType,
                'entity_id' => $e->entityId,
                'action' => $e->action,
                'actor_id' => $e->actorId,
                'before' => $e->before,
                'after' => $e->after,
                'reason' => $e->reason,
                'occurred_at' => $e->occurredAt->format(DATE_ATOM),
            ], $entries),
        ]);
    }

    /**
     * @param  list<string>  $allowedRoles
     */
    private function authorizeRole(Request $request, array $allowedRoles): void
    {
        $role = strtoupper((string) ($request->user()?->role ?? ''));
        if (! in_array($role, $allowedRoles, true)) {
            abort(403, 'You do not have permission to perform this payroll action.');
        }
    }

    private function resolveRuleSet(mixed $key): TaxRuleSet
    {
        $ruleKey = is_string($key) && $key !== '' ? $key : (string) config('payroll_rules.default_rule_set', 'ng_pita_legacy');
        $dbRule = $this->taxRules->findByCodeOrKey($ruleKey);
        if ($dbRule !== null) {
            return $dbRule->toDomainRuleSet();
        }
        $raw = config("payroll_rules.rule_sets.{$ruleKey}");
        if (! is_array($raw)) {
            throw new InvalidArgumentException("Unknown tax rule set: {$ruleKey}");
        }

        return TaxRuleSet::fromArray($raw);
    }

    /**
     * @param  array<string, mixed>  $data
     */
    private function buildPayPeriod(array $data): PayPeriod
    {
        return new PayPeriod(
            code: (string) ($data['code'] ?? ''),
            startDate: new DateTimeImmutable((string) ($data['start_date'] ?? '')),
            endDate: new DateTimeImmutable((string) ($data['end_date'] ?? '')),
            frequency: PayFrequency::from((string) ($data['frequency'] ?? 'monthly')),
            prorationBasis: (string) ($data['proration_basis'] ?? PayPeriod::BASIS_CALENDAR_DAYS),
        );
    }

    /**
     * @param  array<string, mixed>  $data
     */
    private function buildEmployeeInput(
        array $data,
        string $currency,
        ?string $defaultSourceRunId = null,
        ?string $defaultSourcePeriod = null,
        string $actorId = 'system',
    ): EmployeePeriodInput {
        $comp = new EmployeeCompensation(
            employeeId: (string) ($data['employee_id'] ?? '0'),
            employeeName: (string) ($data['employee_name'] ?? 'Employee'),
            role: (string) ($data['role'] ?? 'Staff'),
            payFrequency: PayFrequency::from((string) ($data['pay_frequency'] ?? 'monthly')),
            effectiveFrom: new DateTimeImmutable((string) ($data['effective_from'] ?? '2026-01-01')),
            effectiveTo: ! empty($data['effective_to']) ? new DateTimeImmutable((string) $data['effective_to']) : null,
            hireDate: new DateTimeImmutable((string) ($data['hire_date'] ?? '2025-01-01')),
            terminationDate: ! empty($data['termination_date']) ? new DateTimeImmutable((string) $data['termination_date']) : null,
            basicSalary: Money::fromMajor((string) ($data['basic_salary'] ?? '0'), $currency),
            housingAllowance: Money::fromMajor((string) ($data['housing_allowance'] ?? '0'), $currency),
            transportAllowance: Money::fromMajor((string) ($data['transport_allowance'] ?? '0'), $currency),
            benefitInKind: Money::fromMajor((string) ($data['benefit_in_kind'] ?? '0'), $currency),
            otherAllowance: Money::fromMajor((string) ($data['other_allowance'] ?? '0'), $currency),
            annualRentPaid: Money::fromMajor((string) ($data['annual_rent_paid'] ?? '0'), $currency),
            statutoryFlags: array_merge(
                ['pension' => true, 'nhf' => false, 'nhis' => false, 'nsitf' => true],
                (array) ($data['statutory_flags'] ?? []),
            ),
        );

        $extraEarnings = [];
        foreach ((array) ($data['extra_earnings'] ?? []) as $item) {
            $extraEarnings[] = new PayrollLineItem(
                code: (string) ($item['code'] ?? 'EXTRA'),
                label: (string) ($item['label'] ?? 'Extra Earning'),
                category: PayrollLineItem::CATEGORY_EARNING,
                amount: Money::fromMajor((string) ($item['amount'] ?? '0'), $currency),
                taxable: (bool) ($item['taxable'] ?? true),
            );
        }

        $voluntaryDeductions = [];
        foreach ((array) ($data['voluntary_deductions'] ?? []) as $item) {
            $voluntaryDeductions[] = new PayrollLineItem(
                code: (string) ($item['code'] ?? 'VOL'),
                label: (string) ($item['label'] ?? 'Deduction'),
                category: PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION,
                amount: Money::fromMajor((string) ($item['amount'] ?? '0'), $currency),
                taxable: false,
            );
        }

        $retroAdjustments = [];
        foreach ((array) ($data['retro_adjustments'] ?? []) as $item) {
            $retroAdjustments[] = new RetroAdjustment(
                id: (string) ($item['id'] ?? Str::uuid()),
                employeeId: $comp->employeeId,
                sourcePayRunId: (string) ($item['source_pay_run_id'] ?? $defaultSourceRunId ?? ''),
                sourcePeriodCode: (string) ($item['source_period_code'] ?? $defaultSourcePeriod ?? ''),
                reason: (string) ($item['reason'] ?? ''),
                grossDelta: Money::fromMajor((string) ($item['gross_delta'] ?? '0'), $currency),
                bhtDelta: Money::fromMajor((string) ($item['bht_delta'] ?? '0'), $currency),
                taxable: (bool) ($item['taxable'] ?? true),
                createdBy: $actorId,
            );
        }

        return new EmployeePeriodInput(
            compensation: $comp,
            explicitDaysWorked: isset($data['explicit_days_worked']) ? (int) $data['explicit_days_worked'] : null,
            unpaidLeaveDays: (int) ($data['unpaid_leave_days'] ?? 0),
            extraEarnings: $extraEarnings,
            voluntaryDeductions: $voluntaryDeductions,
            retroAdjustments: $retroAdjustments,
            overridePayeEffectiveRatePercent: isset($data['override_paye_etr_percent'])
                ? (string) $data['override_paye_etr_percent']
                : null,
        );
    }

    /**
     * @param  list<PayslipSnapshot>  $snapshots
     * @return array{gross: int, paye: int, deductions: int, net: int, er_pension: int, er_nsitf: int}
     */
    private function aggregateTotals(array $snapshots, string $currency): array
    {
        $totals = ['gross' => 0, 'paye' => 0, 'deductions' => 0, 'net' => 0, 'er_pension' => 0, 'er_nsitf' => 0];
        foreach ($snapshots as $s) {
            $totals['gross'] += $s->totalGross->minorUnits;
            $totals['paye'] += $s->payeTax->minorUnits;
            $totals['deductions'] += $s->totalDeductions->minorUnits;
            $totals['net'] += $s->netPay->minorUnits;
            $totals['er_pension'] += $s->employerPension->minorUnits;
            $totals['er_nsitf'] += $s->employerNsitf->minorUnits;
        }

        return $totals;
    }

    private function persistSnapshot(string $runId, PayslipSnapshot $snap, mixed $now): void
    {
        DB::table('payroll_payslip_snapshots')->insert([
            'id' => (string) Str::uuid(),
            'pay_run_id' => $runId,
            'employee_id' => (int) $snap->employeeId,
            'period_days' => $snap->periodDays,
            'worked_days' => $snap->workedDays,
            'proration_factor' => $snap->prorationFactor,
            'earning_per_day_minor' => $snap->earningPerDay->minorUnits,
            'prorated_gross_minor' => $snap->proratedGross->minorUnits,
            'total_gross_minor' => $snap->totalGross->minorUnits,
            'annualized_gross_minor' => $snap->annualizedGross->minorUnits,
            'total_reliefs_minor' => $snap->totalTaxReliefs->minorUnits,
            'annual_taxable_income_minor' => $snap->annualTaxableIncome->minorUnits,
            'paye_tax_minor' => $snap->payeTax->minorUnits,
            'effective_tax_rate_percent' => $snap->effectiveTaxRatePercent,
            'employee_pension_minor' => $snap->employeePension->minorUnits,
            'other_statutory_minor' => $snap->otherStatutoryDeductions->minorUnits,
            'voluntary_deductions_minor' => $snap->voluntaryDeductions->minorUnits,
            'total_deductions_minor' => $snap->totalDeductions->minorUnits,
            'net_pay_minor' => $snap->netPay->minorUnits,
            'deduction_shortfall_minor' => $snap->deductionShortfall->minorUnits,
            'employer_pension_minor' => $snap->employerPension->minorUnits,
            'employer_nsitf_minor' => $snap->employerNsitf->minorUnits,
            'line_items_payload' => json_encode($this->serializeSnapshot($snap), JSON_THROW_ON_ERROR),
            'tax_rule_hash' => $snap->taxRuleHash,
            'created_at' => $now,
            'updated_at' => $now,
        ]);
    }

    /**
     * @return array<string, mixed>|null
     */
    private function loadRunPayload(string $runId): ?array
    {
        $run = DB::table('payroll_engine_runs')->where('id', $runId)->first();
        if (! $run) {
            return null;
        }

        $currency = (string) $run->currency;
        $approvals = DB::table('payroll_engine_approvals')
            ->where('pay_run_id', $runId)
            ->orderBy('step_order')
            ->get()
            ->map(static fn ($a): array => [
                'step_order' => (int) $a->step_order,
                'approver_id' => (string) $a->approver_id,
                'approver_role' => (string) $a->approver_role,
                'decision' => (string) $a->decision,
                'comment' => $a->comment,
                'decided_at' => (string) $a->decided_at,
            ])
            ->all();

        $payslips = DB::table('payroll_payslip_snapshots')
            ->where('pay_run_id', $runId)
            ->orderBy('employee_id')
            ->get()
            ->map(static fn ($s): array => json_decode((string) $s->line_items_payload, true, 512, JSON_THROW_ON_ERROR))
            ->all();

        return [
            'id' => (string) $run->id,
            'period_code' => (string) $run->period_code,
            'run_type' => (string) $run->run_type,
            'parent_finalized_run_id' => $run->parent_finalized_run_id,
            'status' => (string) $run->status,
            'currency' => $currency,
            'tax_rule_code' => (string) $run->tax_rule_code,
            'tax_rule_hash' => (string) $run->tax_rule_hash,
            'lock_hash' => $run->lock_hash,
            'totals' => [
                'gross' => (new Money((int) $run->total_gross_minor, $currency))->toMajorString(),
                'paye_tax' => (new Money((int) $run->total_paye_minor, $currency))->toMajorString(),
                'deductions' => (new Money((int) $run->total_deductions_minor, $currency))->toMajorString(),
                'net_pay' => (new Money((int) $run->total_net_minor, $currency))->toMajorString(),
                'employer_pension' => (new Money((int) $run->total_employer_pension_minor, $currency))->toMajorString(),
                'employer_nsitf' => (new Money((int) $run->total_employer_nsitf_minor, $currency))->toMajorString(),
            ],
            'approvals' => $approvals,
            'payslips' => $payslips,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeSnapshot(PayslipSnapshot $snap): array
    {
        $mapLine = static fn (PayrollLineItem $l): array => [
            'code' => $l->code,
            'label' => $l->label,
            'category' => $l->category,
            'amount' => $l->amount->toMajorString(),
            'taxable' => $l->taxable,
            'reference' => $l->reference,
        ];

        return [
            'employee_id' => $snap->employeeId,
            'employee_name' => $snap->employeeName,
            'role' => $snap->role,
            'period_code' => $snap->periodCode,
            'pay_frequency' => $snap->payFrequency->value,
            'period_days' => $snap->periodDays,
            'worked_days' => $snap->workedDays,
            'proration_factor' => $snap->prorationFactor,
            'earning_per_day' => $snap->earningPerDay->toMajorString(),
            'prorated_gross' => $snap->proratedGross->toMajorString(),
            'total_gross' => $snap->totalGross->toMajorString(),
            'annualized_gross' => $snap->annualizedGross->toMajorString(),
            'total_tax_reliefs' => $snap->totalTaxReliefs->toMajorString(),
            'annual_taxable_income' => $snap->annualTaxableIncome->toMajorString(),
            'paye_tax' => $snap->payeTax->toMajorString(),
            'effective_tax_rate_percent' => $snap->effectiveTaxRatePercent,
            'employee_pension' => $snap->employeePension->toMajorString(),
            'other_statutory_deductions' => $snap->otherStatutoryDeductions->toMajorString(),
            'voluntary_deductions' => $snap->voluntaryDeductions->toMajorString(),
            'total_deductions' => $snap->totalDeductions->toMajorString(),
            'net_pay' => $snap->netPay->toMajorString(),
            'deduction_shortfall' => $snap->deductionShortfall->toMajorString(),
            'employer_pension' => $snap->employerPension->toMajorString(),
            'employer_nsitf' => $snap->employerNsitf->toMajorString(),
            'total_employer_contributions' => $snap->totalEmployerContributions->toMajorString(),
            'earnings' => array_map($mapLine, $snap->earnings),
            'deductions' => array_map($mapLine, $snap->deductions),
            'employer_contributions' => array_map($mapLine, $snap->employerContributions),
            'tax_rule_code' => $snap->taxRuleCode,
            'tax_rule_hash' => $snap->taxRuleHash,
            'warnings' => $snap->warnings,
        ];
    }
}
