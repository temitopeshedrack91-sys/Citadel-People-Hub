<?php

namespace App\Services;

use App\Domain\Payroll\DTO\EmployeeCompensation;
use App\Domain\Payroll\DTO\EmployeePeriodInput;
use App\Domain\Payroll\DTO\PayrollLineItem;
use App\Domain\Payroll\DTO\PayslipSnapshot;
use App\Domain\Payroll\Engine\PayrollCalculator;
use App\Domain\Payroll\Rules\StatutoryContributionRule;
use App\Domain\Payroll\Rules\TaxRuleSet;
use App\Domain\Payroll\ValueObjects\Money;
use App\Domain\Payroll\ValueObjects\PayFrequency;
use App\Domain\Payroll\ValueObjects\PayPeriod;
use App\Models\AttendancePenaltyRule;
use App\Models\AttendanceRecord;
use App\Models\Bonus;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeDeduction;
use App\Models\EmployeeLoan;
use App\Models\EmployeeProrationRecord;
use App\Models\EmployeeProvidentFund;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\LeaveCategory;
use App\Models\LeaveRequest;
use App\Models\LoanInstallment;
use App\Models\Overtime;
use App\Models\PayrollItem;
use App\Models\PayrollItemDeduction;
use App\Models\PayrollRun;
use App\Models\PayrollTaxRuleSet;
use App\Models\ProvidentFundTransaction;
use App\Models\SalaryTemplate;
use Carbon\CarbonImmutable;
use DateTimeImmutable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;
use RuntimeException;

/**
 * Payroll Service
 *
 * Core ledger orchestration for Citadel People Hub payroll.
 * Delegates ALL gross-to-net, proration, statutory contribution, and progressive
 * tax math to the single authoritative `App\Domain\Payroll\Engine\PayrollCalculator`
 * using DB-backed jurisdiction rule sets (`PayrollTaxRuleService`).
 */
class PayrollService
{
    public function __construct(
        private readonly PayrollCalculator $calculator = new PayrollCalculator(),
        private readonly PayrollTaxRuleService $taxRuleService = new PayrollTaxRuleService(),
        private readonly WorkingDayCalculator $workingDays = new WorkingDayCalculator(),
    ) {}
    /**
     * Create or update a reusable salary template defining base earnings and statutory defaults.
     *
     * @param  array{name: string, pay_frequency?: string, basic_salary: numeric, house_rent?: numeric, medical_allowance?: numeric, conveyance_allowance?: numeric, other_allowance?: numeric, provident_fund_percent?: numeric, tax_percent?: numeric, is_active?: bool}  $payload  Template configuration attributes.
     * @param  SalaryTemplate|null  $template  Existing model instance if performing an update.
     * @return SalaryTemplate The persisted salary structure template.
     */
    public function saveSalaryTemplate(array $payload, ?SalaryTemplate $template = null): SalaryTemplate
    {
        $payload = array_merge([
            'house_rent' => 0,
            'medical_allowance' => 0,
            'conveyance_allowance' => 0,
            'other_allowance' => 0,
            'provident_fund_percent' => 0,
            'tax_percent' => 0,
            'is_active' => true,
        ], array_filter($payload, fn ($v) => $v !== null && $v !== ''));

        $template ??= new SalaryTemplate;
        $template->fill($payload);
        $template->save();

        return $template;
    }

    /**
     * Assign a salary structure to an employee with effective date intervals and overlap prevention.
     *
     * Automatically closes prior open-ended assignments before the new start date,
     * checks for date collisions against existing historical records, and computes gross salary.
     *
     * @param  array{employee_id: int|string, salary_template_id: int|string, effective_from: string, effective_to?: string|null, basic_salary: numeric, house_rent?: numeric, medical_allowance?: numeric, conveyance_allowance?: numeric, other_allowance?: numeric, provident_fund_percent?: numeric, tax_percent?: numeric, ctc_amount?: numeric|null, notes?: string|null, pay_frequency?: string}  $payload
     * @return EmployeeSalaryTemplate The assigned effective salary structure record.
     *
     * @throws InvalidArgumentException If the effective date range overlaps with an existing structure.
     */
    public function assignSalaryTemplate(array $payload): EmployeeSalaryTemplate
    {
        $employee = Employee::query()->findOrFail((int) $payload['employee_id']);

        $payload = array_merge([
            'pay_frequency' => 'monthly',
            'house_rent' => 0,
            'medical_allowance' => 0,
            'conveyance_allowance' => 0,
            'other_allowance' => 0,
            'provident_fund_percent' => 0,
            'tax_percent' => 0,
            'ctc_amount' => null,
            'notes' => null,
            'effective_to' => null,
        ], array_filter($payload, fn ($v) => $v !== null && $v !== ''));

        $effectiveFrom = CarbonImmutable::parse($payload['effective_from']);
        $effectiveTo = ! empty($payload['effective_to']) ? CarbonImmutable::parse($payload['effective_to']) : null;

        $grossSalary = (float) $payload['basic_salary']
            + (float) $payload['house_rent']
            + (float) $payload['medical_allowance']
            + (float) $payload['conveyance_allowance']
            + (float) $payload['other_allowance'];

        return DB::transaction(function () use ($payload, $effectiveFrom, $effectiveTo, $grossSalary, $employee) {
            $effectiveFromDate = $effectiveFrom->toDateString();
            $effectiveToDate = $effectiveTo?->toDateString();

            // Close prior open-ended assignments before the new start date
            EmployeeSalaryTemplate::query()
                ->where('employee_id', $employee->id)
                ->where('effective_from', '<', $effectiveFromDate)
                ->where(function ($query) use ($effectiveFromDate) {
                    $query->whereNull('effective_to')->orWhere('effective_to', '>=', $effectiveFromDate);
                })
                ->update([
                    'effective_to' => $effectiveFrom->subDay()->toDateString(),
                    'updated_at' => now(),
                ]);

            // Check for illegal overlaps
            $overlap = EmployeeSalaryTemplate::query()
                ->where('employee_id', $employee->id)
                ->where('effective_from', '!=', $effectiveFromDate)
                ->where('effective_from', '<=', $effectiveToDate ?? '9999-12-31')
                ->where(function ($query) use ($effectiveFromDate) {
                    $query->whereNull('effective_to')->orWhere('effective_to', '>=', $effectiveFromDate);
                })
                ->exists();

            if ($overlap) {
                throw new InvalidArgumentException('Employee salary assignment dates overlap with an existing structure.');
            }

            return EmployeeSalaryTemplate::query()->updateOrCreate(
                [
                    'employee_id' => $employee->id,
                    'effective_from' => $effectiveFromDate,
                ],
                [
                    'salary_template_id' => (int) $payload['salary_template_id'],
                    'pay_frequency' => $payload['pay_frequency'] ?: 'monthly',
                    'basic_salary' => $payload['basic_salary'],
                    'house_rent' => $payload['house_rent'],
                    'medical_allowance' => $payload['medical_allowance'],
                    'conveyance_allowance' => $payload['conveyance_allowance'],
                    'other_allowance' => $payload['other_allowance'],
                    'gross_salary' => $grossSalary,
                    'provident_fund_percent' => $payload['provident_fund_percent'],
                    'tax_percent' => $payload['tax_percent'],
                    'ctc_amount' => $payload['ctc_amount'],
                    'notes' => $payload['notes'],
                    'effective_to' => $effectiveToDate,
                ]
            );
        });
    }

    /**
     * Record a discretionary or performance bonus for an employee within a cycle.
     *
     * @param  array{employee_id: int|string, bonus_name: string, amount: numeric, bonus_date: string, remarks?: string|null}  $payload
     * @param  int  $userId  ID of the authenticated administrator recording the bonus.
     * @param  Bonus|null  $bonus  Existing model instance if editing.
     * @return Bonus The saved bonus record.
     */
    public function saveBonus(array $payload, int $userId, ?Bonus $bonus = null): Bonus
    {
        $title = trim((string) ($payload['title'] ?? $payload['bonus_name'] ?? 'Discretionary Bonus'));
        $normalized = [
            'employee_id' => $payload['employee_id'],
            'title' => $title !== '' ? $title : 'Discretionary Bonus',
            'amount' => $payload['amount'],
            'bonus_date' => $payload['bonus_date'],
            'bonus_type' => $payload['bonus_type'] ?? 'discretionary',
            'remarks' => $payload['remarks'] ?? null,
            'created_by' => $payload['created_by'] ?? $userId,
        ];

        $bonus ??= new Bonus(['created_by' => $userId]);
        $bonus->fill($normalized);
        $bonus->created_by ??= $userId;
        $bonus->save();

        return $bonus;
    }

    public function saveProrationRecord(array $payload): EmployeeProrationRecord
    {
        $periodStart = CarbonImmutable::parse($payload['period_start']);
        $periodEnd = CarbonImmutable::parse($payload['period_end']);
        $effectiveStart = CarbonImmutable::parse($payload['effective_start'] ?? $payload['period_start']);
        $effectiveEnd = CarbonImmutable::parse($payload['effective_end'] ?? $payload['period_end']);

        $calendarDays = max(1, (int) $periodStart->diffInDays($periodEnd) + 1);
        $eligibleDays = max(1, min($calendarDays, (int) $effectiveStart->diffInDays($effectiveEnd) + 1));

        $prorationEmployee = Employee::query()->with('entity')->find((int) $payload['employee_id']);
        $countryCode = $this->workingDays->resolveCountryCode($prorationEmployee, $prorationEmployee?->entity);
        $workingDays = max(1, $this->workingDays->countWorkingDays(
            $periodStart->toDateString(),
            $periodEnd->toDateString(),
            $prorationEmployee?->entity,
            $countryCode
        ));

        $assignment = $this->activeSalaryAssignment((int) $payload['employee_id'], $periodEnd);
        $fullBasic = (float) ($payload['full_basic_salary'] ?? $assignment?->basic_salary ?? 0);
        $factor = isset($payload['proration_factor'])
            ? max(0.01, min(1.0, (float) $payload['proration_factor']))
            : round($eligibleDays / $calendarDays, 6);
        $proratedBasic = round($fullBasic * $factor, 2);

        return EmployeeProrationRecord::query()->create([
            'employee_id' => $payload['employee_id'],
            'payroll_run_id' => $payload['payroll_run_id'] ?? null,
            'payroll_item_id' => $payload['payroll_item_id'] ?? null,
            'proration_reason' => $payload['proration_reason'] ?? 'manual_adjustment',
            'period_start' => $periodStart->toDateString(),
            'period_end' => $periodEnd->toDateString(),
            'effective_start' => $effectiveStart->toDateString(),
            'effective_end' => $effectiveEnd->toDateString(),
            'calendar_days_in_period' => $calendarDays,
            'working_days_in_period' => $workingDays,
            'eligible_days' => $eligibleDays,
            'calculation_method' => $payload['calculation_method'] ?? 'calendar_days',
            'full_basic_salary' => $fullBasic,
            'prorated_basic_salary' => $proratedBasic,
            'proration_factor' => $factor,
            'notes' => $payload['notes'] ?? null,
        ]);
    }

    /**
     * Register or update an employee recurring or one-time deduction.
     *
     * Supports fixed monetary values or percentage of base salary.
     *
     * @param  array{employee_id: int|string, deduction_type: string, calculation_type: 'flat'|'percent', amount: numeric, frequency: 'monthly'|'weekly'|'one_time', effective_from: string, effective_to?: string|null, reason?: string|null, comments?: string|null, is_active?: bool}  $payload
     * @param  EmployeeDeduction|null  $deduction  Existing deduction instance if updating.
     * @return EmployeeDeduction The persisted deduction record.
     */
    public function saveDeduction(array $payload, ?EmployeeDeduction $deduction = null): EmployeeDeduction
    {
        $deduction ??= new EmployeeDeduction;
        $deduction->fill($payload);
        $deduction->save();

        return $deduction;
    }

    /**
     * Configure statutory Provident Fund / Pension parameters for an employee.
     *
     * Sets matching employee/employer contribution percentages and initial opening balance.
     *
     * @param  array{employee_id: int|string, opening_balance?: numeric, employee_contribution_percent: numeric, employer_contribution_percent: numeric, effective_from?: string|null, account_number?: string|null, pfa_name?: string|null}  $payload
     * @return EmployeeProvidentFund The updated provident fund profile.
     */
    public function saveProvidentFund(array $payload): EmployeeProvidentFund
    {
        $payload['opening_balance'] = $payload['opening_balance'] ?? 0;

        return EmployeeProvidentFund::query()->updateOrCreate(
            ['employee_id' => (int) $payload['employee_id']],
            $payload
        );
    }

    /**
     * Save an approved employee loan with automated amortized installments.
     *
     * Computes installment amount from principal, interest rate, and term count,
     * and automatically generates loan_installments records if active.
     *
     * @param  array{employee_id: int|string, principal_amount: numeric, installment_count: int, installment_amount?: numeric, interest_rate_percent?: numeric, issued_date: string, first_installment_date?: string|null, reason?: string|null, status?: string}  $payload
     * @param  EmployeeLoan|null  $loan  Existing loan record if updating.
     * @return EmployeeLoan The persisted loan record.
     */
    public function saveLoan(array $payload, ?EmployeeLoan $loan = null): EmployeeLoan
    {
        return DB::transaction(function () use ($payload, $loan) {
            $payload['status'] = $payload['status'] ?? 'active';
            $payload['interest_rate_percent'] = $payload['interest_rate_percent'] ?? 0;
            $payload['first_installment_date'] = $payload['first_installment_date'] ?? null;
            $payload['installment_amount'] = $this->calculateInstallmentAmount($payload);

            $loan ??= new EmployeeLoan;
            $isNew = ! $loan->exists;
            $loan->fill($payload);
            $loan->save();

            if ($loan->status === 'active' && ($isNew || $loan->installments()->count() === 0)) {
                $this->createLoanInstallments($loan, $payload);
            }

            return $loan;
        });
    }

    /**
     * Submit a loan application on behalf of an employee requiring supervisor approval.
     *
     * @param  array  $payload  Loan application parameters.
     * @param  int  $userId  Authenticated applicant or manager ID.
     * @return EmployeeLoan Pending loan record.
     */
    public function applyLoan(array $payload, int $userId): EmployeeLoan
    {
        $payload['status'] = 'pending_supervisor';
        $payload['applied_by'] = $userId;

        return $this->saveLoan($payload);
    }

    /**
     * Advance a loan through its multi-step approval workflow.
     *
     * In 'supervisor' step: transitions from pending_supervisor to pending_final.
     * In 'final' step: transitions from pending_final to active, creating amortization installments.
     *
     * @param  EmployeeLoan  $loan  The target loan model.
     * @param  string  $step  Approval level: 'supervisor' or 'final'.
     * @param  int  $userId  ID of approving administrator.
     * @param  string|null  $remarks  Optional approval remarks or conditions.
     * @return EmployeeLoan The updated loan record.
     *
     * @throws InvalidArgumentException If the loan status is incompatible with the requested step.
     */
    public function approveLoan(EmployeeLoan $loan, string $step, int $userId, ?string $remarks = null): EmployeeLoan
    {
        return DB::transaction(function () use ($loan, $step, $userId, $remarks) {
            $locked = EmployeeLoan::query()->lockForUpdate()->findOrFail($loan->id);

            if ($step === 'supervisor') {
                if ($locked->status !== 'pending_supervisor') {
                    throw new InvalidArgumentException('Only supervisor-pending loans can receive supervisor approval.');
                }
                $locked->update([
                    'status' => 'pending_final',
                    'supervisor_approved_by' => $userId,
                    'supervisor_approved_at' => now(),
                    'remarks' => $remarks ?: $locked->remarks,
                ]);

                return $locked->refresh();
            }

            if ($step !== 'final') {
                throw new InvalidArgumentException('Invalid loan approval step specified.');
            }

            if (! in_array($locked->status, ['pending_supervisor', 'pending_final'], true)) {
                throw new InvalidArgumentException('Only pending loans can receive final approval.');
            }

            $locked->update([
                'status' => 'active',
                'final_approved_by' => $userId,
                'final_approved_at' => now(),
                'remarks' => $remarks ?: $locked->remarks,
            ]);

            if ($locked->installments()->count() === 0) {
                $this->createLoanInstallments($locked, $locked->toArray());
            }

            return $locked->refresh();
        });
    }

    /**
     * Reject a pending loan application.
     *
     * @param  EmployeeLoan  $loan  The target loan.
     * @param  int  $userId  Administrator recording the rejection.
     * @param  string|null  $remarks  Rejection justification.
     * @return EmployeeLoan The rejected loan record.
     *
     * @throws InvalidArgumentException If the loan is not in a pending state.
     */
    public function rejectLoan(EmployeeLoan $loan, int $userId, ?string $remarks = null): EmployeeLoan
    {
        if (! in_array($loan->status, ['pending_supervisor', 'pending_final'], true)) {
            throw new InvalidArgumentException('Only pending loans can be rejected.');
        }

        $loan->update([
            'status' => 'rejected',
            'rejected_by' => $userId,
            'rejected_at' => now(),
            'remarks' => $remarks ?: $loan->remarks,
        ]);

        return $loan->refresh();
    }

    /**
     * Reschedule unpaid loan terms and regenerate amortization schedule.
     *
     * Disallowed if any installments have already been settled.
     *
     * @param  EmployeeLoan  $loan  The active loan to reschedule.
     * @param  array  $payload  New principal balance, installment count, and start date.
     * @return EmployeeLoan The rescheduled loan record.
     *
     * @throws InvalidArgumentException If one or more installments are already marked paid.
     */
    public function settleLoan(EmployeeLoan $loan, int $settledBy, ?string $reference = null, ?string $remarks = null): EmployeeLoan
    {
        return DB::transaction(function () use ($loan, $settledBy, $reference, $remarks): EmployeeLoan {
            $locked = EmployeeLoan::query()->lockForUpdate()->findOrFail($loan->id);
            if ($locked->status === 'closed') {
                return $locked->load('installments');
            }
            if ($locked->status === 'rejected') {
                throw new InvalidArgumentException('Rejected loans cannot be settled.');
            }

            $pendingInstallments = $locked->installments()->where('status', '!=', 'paid')->lockForUpdate()->get();
            foreach ($pendingInstallments as $inst) {
                $inst->update([
                    'paid_amount' => $inst->amount,
                    'paid_date' => now()->toDateString(),
                    'status' => 'paid',
                ]);
            }

            $noteParts = array_filter([
                $locked->remarks,
                trim('Settled early by user #'.$settledBy.($reference ? " (Ref: {$reference})" : '').($remarks ? ": {$remarks}" : '')),
            ]);

            $locked->update([
                'status' => 'closed',
                'remarks' => implode(' | ', $noteParts),
            ]);

            return $locked->fresh()->load('installments');
        });
    }

    public function rescheduleLoan(EmployeeLoan $loan, array $payload): EmployeeLoan
    {
        return DB::transaction(function () use ($loan, $payload) {
            if ($loan->installments()->where('status', 'paid')->exists()) {
                throw new InvalidArgumentException('Loans with already settled installments cannot be rescheduled.');
            }

            $payload['interest_rate_percent'] = $payload['interest_rate_percent'] ?? 0;
            $payload['first_installment_date'] = $payload['first_installment_date'] ?? null;
            $payload['installment_amount'] = $this->calculateInstallmentAmount($payload);

            $loan->fill($payload);
            $loan->save();
            $loan->installments()->delete();
            $this->createLoanInstallments($loan, $payload);

            return $loan->refresh();
        });
    }

    /**
     * Generate an audit-ready draft payroll run for a target cycle (monthly or weekly).
     *
     * Identifies active employees within scope, calculates basic salary and allowances
     * from effective salary structures, incorporates bonuses within the window, and
     * calculates statutory deductions (PAYE, PF employee/employer) and loan repayments.
     *
     * @param  array{period_start: string, period_end: string, pay_frequency?: string, payroll_week?: int|null, period_label?: string|null, pay_date?: string|null, employee_id?: int|string|null, entity_id?: string|null, department_id?: int|string|null}  $payload
     * @param  int  $processedBy  ID of the administrator initiating run generation.
     * @return PayrollRun The draft payroll run with associated payslip items.
     *
     * @throws RuntimeException If the target payroll period is already finalized, or if no active employees are matched.
     */
    public function generatePayrollRun(array $payload, int $processedBy): PayrollRun
    {
        return DB::transaction(function () use ($payload, $processedBy) {
            $periodStart = CarbonImmutable::parse($payload['period_start']);
            $periodEnd = CarbonImmutable::parse($payload['period_end']);
            $payFrequency = $payload['pay_frequency'] ?? 'monthly';
            $entityMatches = ! empty($payload['entity_id']) ? Entity::matchingEntityIds((string) $payload['entity_id']) : [];
            $resolvedEntityId = ! empty($payload['entity_id']) ? Entity::resolveStoredEntityId((string) $payload['entity_id']) : null;
            $explicitTaxRuleCode = ! empty($payload['tax_rule_set']) ? trim((string) $payload['tax_rule_set']) : null;
            $fxRates = is_array($payload['fx_rates'] ?? null) ? $payload['fx_rates'] : [];
            $calendarPeriodDays = max(1, (int) $periodStart->diffInDays($periodEnd) + 1);
            $explicitDaysInMonth = isset($payload['days_in_month']) && $payload['days_in_month'] !== null && $payload['days_in_month'] !== ''
                ? (int) $payload['days_in_month']
                : null;
            if ($explicitDaysInMonth !== null && ($explicitDaysInMonth < 1 || $explicitDaysInMonth > 31)) {
                throw ValidationException::withMessages([
                    'days_in_month' => ['Number of days in the month must be between 1 and 31.'],
                ]);
            }
            $effectiveDaysInMonth = $explicitDaysInMonth ?? min(31, $calendarPeriodDays);

            $rawEmployeeOverrides = is_array($payload['employee_overrides'] ?? null) ? $payload['employee_overrides'] : [];
            $overridesByEmployeeId = $this->normalizeEmployeeOverrides($rawEmployeeOverrides);

            $requestedMode = isset($payload['calculation_mode']) ? trim((string) $payload['calculation_mode']) : '';
            $calculationMode = $requestedMode !== ''
                ? $requestedMode
                : (($explicitDaysInMonth !== null || $overridesByEmployeeId !== []) ? 'citadel_template' : 'legacy');

            $query = $this->eligibleEmployeesQuery($periodStart, $periodEnd)->with('entity');
            if (! empty($payload['employee_ids']) && is_array($payload['employee_ids'])) {
                $requestedIds = array_map('intval', $payload['employee_ids']);
                if (count($requestedIds) !== count(array_unique($requestedIds))) {
                    throw ValidationException::withMessages([
                        'employee_ids' => ['Duplicate employees cannot be included in the same payroll run.'],
                    ]);
                }
                $query->whereIn('id', $requestedIds);
            } elseif (! empty($payload['employee_id'])) {
                $query->where('id', (int) $payload['employee_id']);
            }
            if ($entityMatches !== []) {
                $query->whereIn('entity_id', $entityMatches);
            }
            if (! empty($payload['department_id'])) {
                $normalizedDept = Department::normalizeDepartmentId($payload['department_id']) ?? $payload['department_id'];
                $query->where('department_id', $normalizedDept);
            }

            $employees = $query->orderBy('last_name')->orderBy('first_name')->orderBy('full_name')->get();
            if ($employees->isEmpty()) {
                throw new RuntimeException('No active or mid-period exiting employees found matching the payroll scope.');
            }

            $employeeIds = $employees->pluck('id')->map(fn ($id) => (int) $id)->all();
            $allAssignments = EmployeeSalaryTemplate::query()
                ->whereIn('employee_id', $employeeIds)
                ->orderByDesc('effective_from')
                ->get()
                ->groupBy('employee_id');

            // PAY-04: Pre-validate that every in-scope employee has an effective salary structure BEFORE creating/mutating any PayrollRun.
            $periodEndStr = $periodEnd->toDateString();
            $missingAssignments = [];
            foreach ($employees as $employee) {
                $empAssignments = $allAssignments[$employee->id] ?? collect();
                $effective = $empAssignments->first(function (EmployeeSalaryTemplate $a) use ($periodEndStr) {
                    $from = $a->effective_from?->toDateString();
                    $to = $a->effective_to?->toDateString();

                    return ($from === null || $from <= $periodEndStr) && ($to === null || $to >= $periodEndStr);
                });
                if ($effective === null) {
                    $missingAssignments[] = [
                        'employee_id' => $employee->id,
                        'staff_id' => $employee->staff_id,
                        'full_name' => $employee->full_name,
                        'reason' => "No effective salary structure assignment for period ending {$periodEndStr}.",
                    ];
                }
            }

            if ($missingAssignments !== []) {
                $names = array_map(
                    static fn (array $m): string => "{$m['full_name']} ({$m['staff_id']})",
                    $missingAssignments
                );

                throw ValidationException::withMessages([
                    'payroll' => [
                        'Cannot generate payroll run: '.count($missingAssignments).' employee(s) are missing an effective salary structure assignment: '.implode(', ', $names).'. Assign salary structures before running payroll.',
                    ],
                    'missing_assignments' => array_map(
                        static fn (array $m): string => "{$m['full_name']} ({$m['staff_id']}): {$m['reason']}",
                        $missingAssignments
                    ),
                ]);
            }

            $runEntity = $resolvedEntityId !== null ? Entity::query()->whereKey($resolvedEntityId)->first() : $employees->first()?->entity;
            $runCurrency = strtoupper((string) ($payload['currency'] ?? $runEntity?->currency ?? PayrollTaxRuleService::resolveEmployeeCurrency($employees->first())));
            $resolvedRunRuleModel = $this->taxRuleService->findByCodeOrKey($explicitTaxRuleCode ?: $runEntity?->tax_rule_set_code);

            $isSingleTarget = (! empty($payload['employee_id']))
                || (! empty($payload['employee_ids']) && is_array($payload['employee_ids']) && count($payload['employee_ids']) === 1);
            $requestedRunType = ($payload['run_type'] ?? null) === 'off_cycle'
                ? 'off_cycle'
                : 'regular';

            $existingRegularQuery = PayrollRun::query()
                ->where('pay_frequency', $payFrequency)
                ->where('period_start', $periodStart->toDateString())
                ->where('period_end', $periodEnd->toDateString())
                ->where('run_type', 'regular');

            if ($resolvedEntityId !== null) {
                $existingRegularQuery->whereIn('entity_id', Entity::matchingEntityIds($resolvedEntityId));
            } else {
                $existingRegularQuery->whereNull('entity_id');
            }

            $existingRegular = $existingRegularQuery->lockForUpdate()->first();
            $useOffCycleType = $requestedRunType === 'off_cycle' || ($isSingleTarget && $existingRegular !== null);

            if ($useOffCycleType) {
                $targetRunType = $isSingleTarget
                    ? substr('off_cycle_'.$employeeIds[0], 0, 32)
                    : 'off_cycle';
                $existingOffCycle = PayrollRun::query()
                    ->where('pay_frequency', $payFrequency)
                    ->where('period_start', $periodStart->toDateString())
                    ->where('period_end', $periodEnd->toDateString())
                    ->where('run_type', $targetRunType)
                    ->when(
                        $resolvedEntityId !== null,
                        fn ($q) => $q->whereIn('entity_id', Entity::matchingEntityIds($resolvedEntityId)),
                        fn ($q) => $q->whereNull('entity_id')
                    )
                    ->lockForUpdate()
                    ->first();
                if ($existingOffCycle && $existingOffCycle->status !== 'draft') {
                    // Allocate a unique sequenced off_cycle run_type so multiple mid-month runs never overwrite or collide
                    $suffix = 2;
                    while (PayrollRun::query()
                        ->where('pay_frequency', $payFrequency)
                        ->where('period_start', $periodStart->toDateString())
                        ->where('period_end', $periodEnd->toDateString())
                        ->where('run_type', substr("{$targetRunType}_{$suffix}", 0, 32))
                        ->exists()) {
                        $suffix++;
                    }
                    $targetRunType = substr("{$targetRunType}_{$suffix}", 0, 32);
                    $run = null;
                } else {
                    $run = $existingOffCycle;
                }
            } else {
                $targetRunType = 'regular';
                $run = $existingRegular;
                if ($run && $run->status !== 'draft') {
                    throw new RuntimeException('This payroll period has already been submitted or finalized. Create an adjustment run or a new period.');
                }
            }

            if (! $run) {
                $run = PayrollRun::query()->create([
                    'pay_frequency' => $payFrequency,
                    'entity_id' => $resolvedEntityId,
                    'currency' => $runCurrency,
                    'tax_rule_code' => $calculationMode === 'citadel_template' ? "CITADEL-TEMPLATE-ETR-{$runCurrency}" : $resolvedRunRuleModel?->code,
                    'tax_rule_hash' => $calculationMode === 'citadel_template' ? null : $resolvedRunRuleModel?->rule_hash,
                    'run_type' => $targetRunType,
                    'calculation_mode' => $calculationMode,
                    'days_in_month' => $effectiveDaysInMonth,
                    'period_start' => $periodStart->toDateString(),
                    'period_end' => $periodEnd->toDateString(),
                    'created_by' => $processedBy,
                ]);
            }

            // Clear draft artifacts before regeneration
            ProvidentFundTransaction::query()->where('payroll_run_id', $run->id)->delete();
            $run->items()->delete();

            $run->update([
                'entity_id' => $resolvedEntityId,
                'currency' => $runCurrency,
                'tax_rule_code' => $calculationMode === 'citadel_template' ? "CITADEL-TEMPLATE-ETR-{$runCurrency}" : $resolvedRunRuleModel?->code,
                'tax_rule_hash' => $calculationMode === 'citadel_template' ? null : $resolvedRunRuleModel?->rule_hash,
                'calculation_mode' => $calculationMode,
                'days_in_month' => $effectiveDaysInMonth,
                'payroll_year' => $periodStart->year,
                'payroll_month' => $periodStart->month,
                'payroll_week' => $payload['payroll_week'] ?? null,
                'period_label' => (! empty($payload['period_label']) ? $payload['period_label'] : $periodStart->format('M Y')),
                'pay_date' => ! empty($payload['pay_date']) ? $payload['pay_date'] : null,
                'status' => 'draft',
                'gross_total' => 0,
                'deduction_total' => 0,
                'net_total' => 0,
                'created_by' => $processedBy,
                'submitted_by' => null,
                'submitted_at' => null,
                'approved_by' => null,
                'approved_at' => null,
                'rejected_by' => null,
                'rejected_at' => null,
                'rejection_reason' => null,
                'processed_by' => null,
                'processed_at' => null,
            ]);

            $providentFundsByEmployee = EmployeeProvidentFund::query()
                ->whereIn('employee_id', $employeeIds)
                ->where(fn ($query) => $query->whereNull('effective_from')->orWhere('effective_from', '<=', $periodEnd->toDateString()))
                ->orderByDesc('effective_from')
                ->get()
                ->groupBy('employee_id');

            $deductionsByEmployee = EmployeeDeduction::query()
                ->whereIn('employee_id', $employeeIds)
                ->where('is_active', true)
                ->where('effective_from', '<=', $periodEnd->toDateString())
                ->where(fn ($query) => $query->whereNull('effective_to')->orWhere('effective_to', '>=', $periodStart->toDateString()))
                ->where(fn ($query) => $query
                    ->where('frequency', $payFrequency)
                    ->orWhere(fn ($oneTime) => $oneTime
                        ->where('frequency', 'one_time')
                        ->whereBetween('effective_from', [$periodStart->toDateString(), $periodEnd->toDateString()])))
                ->get()
                ->groupBy('employee_id');

            $bonusTotalsByEmployee = Bonus::query()
                ->whereIn('employee_id', $employeeIds)
                ->whereBetween('bonus_date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->selectRaw('employee_id, COALESCE(SUM(amount), 0) as total')
                ->groupBy('employee_id')
                ->pluck('total', 'employee_id');

            $loanDeductionsByEmployee = LoanInstallment::query()
                ->join('employee_loans', 'loan_installments.employee_loan_id', '=', 'employee_loans.id')
                ->whereIn('employee_loans.employee_id', $employeeIds)
                ->where('employee_loans.status', 'active')
                ->whereBetween('loan_installments.due_date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->where('loan_installments.status', 'pending')
                ->selectRaw('employee_loans.employee_id as employee_id, COALESCE(SUM(loan_installments.amount), 0) as total')
                ->groupBy('employee_loans.employee_id')
                ->pluck('total', 'employee_id');

            // PAY-02: Load ALL approved overtimes regardless of currency so currency-aware matching & FX conversion runs per employee
            $overtimeRecordsByEmployee = Overtime::query()
                ->whereIn('employee_id', $employeeIds)
                ->where('status', 'approved')
                ->whereBetween('date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->get()
                ->groupBy('employee_id');

            $attendanceStatsByEmployee = $this->computeAttendanceAndLeaveStats($employeeIds, $periodStart, $periodEnd);
            $penaltyRules = AttendancePenaltyRule::query()->where('is_active', true)->get();
            $prorationsByEmployee = EmployeeProrationRecord::query()
                ->whereIn('employee_id', $employeeIds)
                ->where('period_start', '<=', $periodEnd->toDateString())
                ->where('period_end', '>=', $periodStart->toDateString())
                ->orderByDesc('id')
                ->get()
                ->groupBy('employee_id');

            $qualifyingLeavesByEmployee = $this->qualifyingLeaveMap($employeeIds, $periodStart, $periodEnd);

            $preloaded = [
                'assignments' => $allAssignments,
                'providentFunds' => $providentFundsByEmployee,
                'deductions' => $deductionsByEmployee,
                'bonuses' => $bonusTotalsByEmployee,
                'loans' => $loanDeductionsByEmployee,
                'overtimeRecords' => $overtimeRecordsByEmployee,
                'fxRates' => $fxRates,
                'explicitTaxRuleCode' => $explicitTaxRuleCode,
                'attendanceStats' => $attendanceStatsByEmployee,
                'penaltyRules' => $penaltyRules,
                'prorations' => $prorationsByEmployee,
                'qualifyingLeaves' => $qualifyingLeavesByEmployee,
                'calculationMode' => $calculationMode,
                'daysInMonth' => $effectiveDaysInMonth,
                'employeeOverrides' => $overridesByEmployeeId,
            ];

            foreach ($employees as $employee) {
                $this->createPayrollItem($run, $employee, $periodStart, $periodEnd, $preloaded);
            }

            $this->refreshRunTotals($run);

            return $run->refresh()->load('items.employee');
        });
    }

    /**
     * Update HR-editable Citadel schedule inputs on a draft payroll item and immediately
     * recalculate every dependent figure via the authoritative `PayrollCalculator` engine.
     *
     * Blocked on submitted, approved, processed, or paid runs to guarantee historical immutability.
     *
     * @param  array<string, mixed>  $payload
     */
    public function updateDraftPayrollItem(PayrollRun $run, PayrollItem $item, array $payload): PayrollItem
    {
        return DB::transaction(function () use ($run, $item, $payload): PayrollItem {
            $lockedRun = PayrollRun::query()->lockForUpdate()->findOrFail($run->id);
            if ($lockedRun->status !== 'draft') {
                throw new RuntimeException('Only draft payroll runs can be modified. Submitted, approved, or finalized payroll records are immutable.');
            }

            $lockedItem = PayrollItem::query()
                ->where('payroll_run_id', $lockedRun->id)
                ->lockForUpdate()
                ->findOrFail($item->id);

            $employee = Employee::query()->with('entity')->findOrFail($lockedItem->employee_id);
            $periodStart = CarbonImmutable::parse($lockedRun->period_start);
            $periodEnd = CarbonImmutable::parse($lockedRun->period_end);

            $daysInMonth = array_key_exists('days_in_month', $payload) && $payload['days_in_month'] !== null
                ? (int) $payload['days_in_month']
                : (int) ($lockedItem->days_in_month ?: $lockedRun->days_in_month ?: ((int) $periodStart->diffInDays($periodEnd) + 1));

            if ($daysInMonth < 1 || $daysInMonth > 31) {
                throw ValidationException::withMessages([
                    'days_in_month' => ['Number of days in the month must be between 1 and 31.'],
                ]);
            }

            $daysWorked = array_key_exists('days_worked', $payload) && $payload['days_worked'] !== null
                ? (int) $payload['days_worked']
                : (int) ($lockedItem->days_worked ?? $daysInMonth);

            if ($daysWorked < 0 || $daysWorked > $daysInMonth) {
                throw ValidationException::withMessages([
                    'days_worked' => ["Days worked ({$daysWorked}) cannot be negative or exceed {$daysInMonth} days in the period."],
                ]);
            }

            $leaveAllowance = array_key_exists('leave_allowance', $payload) && $payload['leave_allowance'] !== null
                ? round((float) $payload['leave_allowance'], 2)
                : round((float) ($lockedItem->leave_allowance ?? 0), 2);

            if ($leaveAllowance < 0) {
                throw ValidationException::withMessages([
                    'leave_allowance' => ['Leave allowance cannot be negative.'],
                ]);
            }

            $payeEtr = array_key_exists('paye_etr', $payload)
                ? ($payload['paye_etr'] === null || $payload['paye_etr'] === '' ? null : (float) $payload['paye_etr'])
                : ($lockedItem->paye_etr !== null ? (float) $lockedItem->paye_etr : null);

            if ($payeEtr !== null && ($payeEtr < 0 || $payeEtr > 100)) {
                throw ValidationException::withMessages([
                    'paye_etr' => ['Effective Tax Rate (ETR) must be between 0% and 100%.'],
                ]);
            }

            $voluntaryPension = array_key_exists('voluntary_pension_deduction', $payload) && $payload['voluntary_pension_deduction'] !== null
                ? round((float) $payload['voluntary_pension_deduction'], 2)
                : round((float) ($lockedItem->voluntary_pension_deduction ?? 0), 2);

            if ($voluntaryPension < 0) {
                throw ValidationException::withMessages([
                    'voluntary_pension_deduction' => ['Voluntary pension contribution cannot be negative.'],
                ]);
            }

            $developmentLevy = array_key_exists('development_levy_deduction', $payload) && $payload['development_levy_deduction'] !== null
                ? round((float) $payload['development_levy_deduction'], 2)
                : round((float) ($lockedItem->development_levy_deduction ?? 0), 2);

            if ($developmentLevy < 0) {
                throw ValidationException::withMessages([
                    'development_levy_deduction' => ['Development levy cannot be negative.'],
                ]);
            }

            $qualifyingLeave = $this->validateLeaveAllowanceEligibility(
                employee: $employee,
                run: $lockedRun,
                periodStart: $periodStart,
                periodEnd: $periodEnd,
                leaveAllowance: $leaveAllowance,
                excludeItemId: (int) $lockedItem->id,
            );

            $assignment = $lockedItem->salary_assignment_id
                ? EmployeeSalaryTemplate::query()->find($lockedItem->salary_assignment_id)
                : null;
            $assignment ??= $this->activeSalaryAssignment($employee->id, $periodEnd);
            if (! $assignment) {
                throw new RuntimeException("No effective salary structure assignment exists for {$employee->full_name}.");
            }

            $loanDeduction = array_key_exists('loan_deduction', $payload) && $payload['loan_deduction'] !== null
                ? max(0.0, round((float) $payload['loan_deduction'], 2))
                : round((float) ($lockedItem->loan_deduction ?? 0), 2);

            $overrides = [
                'days_in_month' => $daysInMonth,
                'days_worked' => $daysWorked,
                'leave_allowance' => $leaveAllowance,
                'leave_request_id' => $leaveAllowance > 0 ? $qualifyingLeave?->id : null,
                'paye_etr' => $payeEtr,
                'voluntary_pension_deduction' => $voluntaryPension,
                'development_levy_deduction' => $developmentLevy,
                'loan_deduction_override' => $loanDeduction,
            ];

            // Editing any Citadel schedule field recalculates under the authoritative Citadel template formulas
            $mode = 'citadel_template';
            if ($lockedRun->calculation_mode !== 'citadel_template') {
                $lockedRun->update([
                    'calculation_mode' => 'citadel_template',
                    'days_in_month' => $daysInMonth,
                ]);
            }

            $updatedItem = $this->createPayrollItem(
                run: $lockedRun,
                employee: $employee,
                periodStart: $periodStart,
                periodEnd: $periodEnd,
                preloaded: [
                    'calculationMode' => $mode,
                    'daysInMonth' => $daysInMonth,
                    'employeeOverrides' => [$employee->id => $overrides],
                    'qualifyingLeaves' => $qualifyingLeave !== null ? [$employee->id => $qualifyingLeave] : [],
                ],
                existingItem: $lockedItem,
            );

            $this->refreshRunTotals($lockedRun);

            return $updatedItem->refresh()->load([
                'employee:id,staff_id,first_name,last_name,full_name,entity_id,department_id,job_title',
                'employee.entity:id,name,short_code',
                'employee.department:id,name',
                'deductions',
            ]);
        });
    }

    /**
     * Add an eligible employee into an existing draft payroll run (prevents duplicates & missing assignments).
     *
     * @param  array<string, mixed>  $overrides
     */
    public function addEmployeeToDraftRun(PayrollRun $run, int $employeeId, array $overrides = []): PayrollItem
    {
        return DB::transaction(function () use ($run, $employeeId, $overrides): PayrollItem {
            $lockedRun = PayrollRun::query()->lockForUpdate()->findOrFail($run->id);
            if ($lockedRun->status !== 'draft') {
                throw new RuntimeException('Only draft payroll runs can be modified.');
            }

            $exists = PayrollItem::query()
                ->where('payroll_run_id', $lockedRun->id)
                ->where('employee_id', $employeeId)
                ->exists();
            if ($exists) {
                throw ValidationException::withMessages([
                    'employee_id' => ['This employee is already included in this payroll run.'],
                ]);
            }

            $employee = Employee::query()->with('entity')->findOrFail($employeeId);
            $periodStart = CarbonImmutable::parse($lockedRun->period_start);
            $periodEnd = CarbonImmutable::parse($lockedRun->period_end);

            $assignment = $this->activeSalaryAssignment($employee->id, $periodEnd);
            if (! $assignment) {
                throw ValidationException::withMessages([
                    'employee_id' => ["Cannot add {$employee->full_name}: no effective salary structure assignment found for this period."],
                ]);
            }

            $daysInMonth = (int) ($overrides['days_in_month'] ?? $lockedRun->days_in_month ?: ((int) $periodStart->diffInDays($periodEnd) + 1));
            $mode = $lockedRun->calculation_mode ?: 'citadel_template';
            $qualifyingLeaves = $this->qualifyingLeaveMap([$employee->id], $periodStart, $periodEnd);

            $item = $this->createPayrollItem(
                run: $lockedRun,
                employee: $employee,
                periodStart: $periodStart,
                periodEnd: $periodEnd,
                preloaded: [
                    'calculationMode' => $mode,
                    'daysInMonth' => $daysInMonth,
                    'employeeOverrides' => $overrides !== [] ? [$employee->id => $overrides] : [],
                    'qualifyingLeaves' => $qualifyingLeaves,
                ],
            );

            $this->refreshRunTotals($lockedRun);

            return $item->refresh()->load([
                'employee:id,staff_id,first_name,last_name,full_name,entity_id,department_id,job_title',
                'employee.entity:id,name,short_code',
                'employee.department:id,name',
                'deductions',
            ]);
        });
    }

    /**
     * Remove an employee item from a draft payroll run and recalculate totals.
     */
    public function removeEmployeeFromDraftRun(PayrollRun $run, PayrollItem $item): void
    {
        DB::transaction(function () use ($run, $item): void {
            $lockedRun = PayrollRun::query()->lockForUpdate()->findOrFail($run->id);
            if ($lockedRun->status !== 'draft') {
                throw new RuntimeException('Only draft payroll runs can be modified. Submitted, approved, or finalized runs are immutable.');
            }

            $lockedItem = PayrollItem::query()
                ->where('payroll_run_id', $lockedRun->id)
                ->lockForUpdate()
                ->findOrFail($item->id);

            $lockedItem->deductions()->delete();
            $lockedItem->delete();
            $this->refreshRunTotals($lockedRun);
        });
    }

    /**
     * Resolve approved qualifying leave requests overlapping [periodStart, periodEnd] keyed by employee_id.
     *
     * @param  array<int, int>  $employeeIds
     * @return array<int, LeaveRequest>
     */
    public function qualifyingLeaveMap(array $employeeIds, CarbonImmutable $periodStart, CarbonImmutable $periodEnd): array
    {
        if ($employeeIds === []) {
            return [];
        }

        $leaves = LeaveRequest::query()
            ->whereIn('employee_id', $employeeIds)
            ->whereIn('status', ['Approved', 'approved'])
            ->whereDate('start_date', '<=', $periodEnd->toDateString())
            ->whereDate('end_date', '>=', $periodStart->toDateString())
            ->orderByDesc('total_days')
            ->orderBy('id')
            ->get();

        $map = [];
        foreach ($leaves as $leave) {
            $empId = (int) $leave->employee_id;
            if (! isset($map[$empId])) {
                $map[$empId] = $leave;
            }
        }

        return $map;
    }

    /**
     * Validate that an employee qualifies for leave allowance in the payroll month
     * and has not already received duplicate leave allowance for that leave/month.
     */
    private function validateLeaveAllowanceEligibility(
        Employee $employee,
        PayrollRun $run,
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        float $leaveAllowance,
        ?int $excludeItemId = null,
        ?LeaveRequest $preloadedQualifyingLeave = null,
    ): ?LeaveRequest {
        $qualifyingLeave = $preloadedQualifyingLeave
            ?? ($this->qualifyingLeaveMap([$employee->id], $periodStart, $periodEnd)[$employee->id] ?? null);

        if ($leaveAllowance <= 0) {
            return $qualifyingLeave;
        }

        if ($qualifyingLeave === null) {
            throw ValidationException::withMessages([
                'leave_allowance' => [
                    "Leave allowance cannot be applied to {$employee->full_name}: no approved qualifying leave record exists for {$periodStart->format('F Y')}.",
                ],
            ]);
        }

        // Prevent duplicate leave allowance for the same leave request or same employee + payroll month in another active run
        $duplicateQuery = PayrollItem::query()
            ->join('payroll_runs', 'payroll_items.payroll_run_id', '=', 'payroll_runs.id')
            ->where('payroll_items.employee_id', $employee->id)
            ->where('payroll_items.leave_allowance', '>', 0)
            ->whereNotIn('payroll_runs.status', ['cancelled', 'rejected'])
            ->where(function ($q) use ($qualifyingLeave, $periodStart): void {
                $q->where('payroll_items.leave_request_id', $qualifyingLeave->id)
                    ->orWhere(function ($sameMonth) use ($periodStart): void {
                        $sameMonth->where('payroll_runs.payroll_year', $periodStart->year)
                            ->where('payroll_runs.payroll_month', $periodStart->month);
                    });
            });

        if ($excludeItemId !== null) {
            $duplicateQuery->where('payroll_items.id', '!=', $excludeItemId);
        }

        if ($duplicateQuery->exists()) {
            throw ValidationException::withMessages([
                'leave_allowance' => [
                    "Duplicate leave allowance blocked: {$employee->full_name} already has a leave allowance applied for this qualifying leave / payroll month.",
                ],
            ]);
        }

        return $qualifyingLeave;
    }

    /**
     * Normalize employee_overrides passed either as a map keyed by employee_id or as a list of objects.
     *
     * @param  array<mixed>  $raw
     * @return array<int, array<string, mixed>>
     */
    private function normalizeEmployeeOverrides(array $raw): array
    {
        $normalized = [];
        foreach ($raw as $key => $entry) {
            if (! is_array($entry)) {
                continue;
            }
            $empId = isset($entry['employee_id']) ? (int) $entry['employee_id'] : (is_numeric($key) ? (int) $key : 0);
            if ($empId <= 0) {
                continue;
            }
            $normalized[$empId] = $entry;
        }

        return $normalized;
    }

    /**
     * PAY-05: Submit a draft payroll run for independent maker-checker review and approval.
     */
    public function submitPayrollRun(PayrollRun $run, int $submittedBy): PayrollRun
    {
        return DB::transaction(function () use ($run, $submittedBy) {
            $lockedRun = PayrollRun::query()->lockForUpdate()->with('items')->findOrFail($run->id);

            if ($lockedRun->status !== 'draft') {
                throw new RuntimeException('Only draft payroll runs can be submitted for approval.');
            }
            if ($lockedRun->items->isEmpty()) {
                throw new RuntimeException('Cannot submit an empty payroll run with no payslips.');
            }

            $periodStart = CarbonImmutable::parse($lockedRun->period_start);
            $periodEnd = CarbonImmutable::parse($lockedRun->period_end);
            $qualifyingLeaves = $this->qualifyingLeaveMap(
                $lockedRun->items->pluck('employee_id')->map(fn ($id) => (int) $id)->all(),
                $periodStart,
                $periodEnd
            );

            foreach ($lockedRun->items as $item) {
                $daysInMonth = (int) ($item->days_in_month ?: $lockedRun->days_in_month ?: 30);
                $daysWorked = (int) ($item->days_worked ?? $daysInMonth);
                if ($daysInMonth < 1 || $daysInMonth > 31 || $daysWorked < 0 || $daysWorked > $daysInMonth) {
                    throw new RuntimeException("Invalid working days on employee #{$item->employee_id}: {$daysWorked} of {$daysInMonth}. Correct before submission.");
                }
                if ($item->paye_etr !== null && ((float) $item->paye_etr < 0 || (float) $item->paye_etr > 100)) {
                    throw new RuntimeException("Invalid Effective Tax Rate (ETR) on employee #{$item->employee_id}. Correct before submission.");
                }
                if ((float) ($item->leave_allowance ?? 0) > 0 && ! isset($qualifyingLeaves[(int) $item->employee_id])) {
                    throw new RuntimeException("Employee #{$item->employee_id} has a leave allowance without a qualifying approved leave record in this period.");
                }
            }

            $lockedRun->update([
                'status' => 'pending_approval',
                'submitted_by' => $submittedBy,
                'submitted_at' => now(),
                'rejected_by' => null,
                'rejected_at' => null,
                'rejection_reason' => null,
            ]);

            return $lockedRun->refresh();
        });
    }

    /**
     * PAY-05: Independently approve a submitted payroll run (creator/submitter cannot self-approve).
     */
    public function approvePayrollRun(PayrollRun $run, int $approvedBy): PayrollRun
    {
        return DB::transaction(function () use ($run, $approvedBy) {
            $lockedRun = PayrollRun::query()->lockForUpdate()->findOrFail($run->id);

            if ($lockedRun->status !== 'pending_approval') {
                throw new RuntimeException('Only payroll runs pending approval can be approved.');
            }
            if (
                ($lockedRun->created_by !== null && (int) $lockedRun->created_by === $approvedBy)
                || ($lockedRun->submitted_by !== null && (int) $lockedRun->submitted_by === $approvedBy)
            ) {
                abort(403, 'Maker-checker violation: the user who prepared or submitted a payroll run cannot approve it.');
            }

            $lockedRun->update([
                'status' => 'approved',
                'approved_by' => $approvedBy,
                'approved_at' => now(),
            ]);

            return $lockedRun->refresh();
        });
    }

    /**
     * PAY-05: Reject a submitted payroll run back to draft with an audit reason.
     */
    public function rejectPayrollRun(PayrollRun $run, int $rejectedBy, string $reason): PayrollRun
    {
        return DB::transaction(function () use ($run, $rejectedBy, $reason) {
            $lockedRun = PayrollRun::query()->lockForUpdate()->findOrFail($run->id);

            if (! in_array($lockedRun->status, ['pending_approval', 'approved'], true)) {
                throw new RuntimeException('Only pending or approved (unfinalized) payroll runs can be returned to draft.');
            }

            $lockedRun->update([
                'status' => 'draft',
                'approved_by' => null,
                'approved_at' => null,
                'rejected_by' => $rejectedBy,
                'rejected_at' => now(),
                'rejection_reason' => trim($reason),
            ]);

            return $lockedRun->refresh();
        });
    }

    /**
     * PAY-05: Create an auditable adjustment payroll run linked to a finalized parent run (never overwriting finalized snapshots).
     *
     * @param  array<int, array{employee_id: int, basic_salary?: float, allowance_total?: float, bonus_total?: float, overtime_amount?: float, tax_deduction?: float, provident_fund_deduction?: float, other_deduction?: float, reason?: string}>  $adjustments
     */
    public function createAdjustmentRun(PayrollRun $parentRun, array $adjustments, string $reason, int $createdBy, ?string $payDate = null): PayrollRun
    {
        return DB::transaction(function () use ($parentRun, $adjustments, $reason, $createdBy, $payDate) {
            $lockedParent = PayrollRun::query()->lockForUpdate()->findOrFail($parentRun->id);
            if (! in_array($lockedParent->status, ['processed', 'paid'], true)) {
                throw new RuntimeException('Adjustment runs can only be created against a finalized payroll run.');
            }
            if ($adjustments === []) {
                throw new RuntimeException('At least one employee adjustment line is required.');
            }

            $adjustmentRun = PayrollRun::query()->create([
                'pay_frequency' => $lockedParent->pay_frequency,
                'entity_id' => $lockedParent->entity_id,
                'currency' => $lockedParent->currency ?: 'NGN',
                'run_type' => 'adjustment',
                'parent_run_id' => $lockedParent->id,
                'payroll_year' => $lockedParent->payroll_year,
                'payroll_month' => $lockedParent->payroll_month,
                'payroll_week' => $lockedParent->payroll_week,
                'period_label' => trim(($lockedParent->period_label ?: 'Payroll').' — Adjustment: '.mb_substr(trim($reason), 0, 50)),
                'period_start' => $lockedParent->period_start,
                'period_end' => $lockedParent->period_end,
                'pay_date' => $payDate ?: now()->toDateString(),
                'status' => 'draft',
                'created_by' => $createdBy,
            ]);

            foreach ($adjustments as $line) {
                $basic = round((float) ($line['basic_salary'] ?? 0), 2);
                $allowance = round((float) ($line['allowance_total'] ?? 0), 2);
                $bonus = round((float) ($line['bonus_total'] ?? 0), 2);
                $overtime = round((float) ($line['overtime_amount'] ?? 0), 2);
                $tax = round((float) ($line['tax_deduction'] ?? 0), 2);
                $pf = round((float) ($line['provident_fund_deduction'] ?? 0), 2);
                $other = round((float) ($line['other_deduction'] ?? 0), 2);
                $totalDeduction = round($tax + $pf + $other, 2);
                $gross = round($basic + $allowance + $bonus + $overtime, 2);

                PayrollItem::query()->create([
                    'payroll_run_id' => $adjustmentRun->id,
                    'employee_id' => (int) $line['employee_id'],
                    'pay_frequency' => $adjustmentRun->pay_frequency,
                    'basic_salary' => $basic,
                    'allowance_total' => $allowance,
                    'bonus_total' => $bonus,
                    'overtime_amount' => $overtime,
                    'tax_deduction' => $tax,
                    'provident_fund_deduction' => $pf,
                    'other_deduction' => $other,
                    'total_deduction' => $totalDeduction,
                    'net_payable' => round($gross - $totalDeduction, 2),
                    'payment_status' => 'pending',
                ]);
            }

            $this->refreshRunTotals($adjustmentRun);

            return $adjustmentRun->refresh()->load('items.employee');
        });
    }

    /**
     * Finalize payroll run: executes loan deductions, posts provident fund balances, and locks run.
     *
     * PAY-05 Maker-Checker: Requires the run to have been independently approved (`status === 'approved'`)
     * by a distinct reviewer (never self-finalized by its creator while still draft/unapproved).
     */
    public function finalizePayrollRun(
        PayrollRun $run,
        int $processedBy,
        bool $allowUnverifiedRuleException = false,
        ?string $exceptionReason = null
    ): PayrollRun {
        return DB::transaction(function () use ($run, $processedBy, $allowUnverifiedRuleException, $exceptionReason) {
            $lockedRun = PayrollRun::query()->lockForUpdate()->with('items')->findOrFail($run->id);

            if (in_array($lockedRun->status, ['processed', 'paid'], true)) {
                throw new RuntimeException('This payroll run is already finalized and immutable.');
            }

            if ($lockedRun->status !== 'approved') {
                if ($lockedRun->created_by !== null && (int) $lockedRun->created_by === $processedBy) {
                    abort(403, 'Maker-checker violation: you cannot self-finalize a payroll run you prepared. Submit the run for independent Finance/HR approval first.');
                }

                throw new RuntimeException('Payroll run must be submitted and approved by an independent reviewer before finalization.');
            }

            if ($lockedRun->items->isEmpty()) {
                throw new RuntimeException('Cannot finalize an empty payroll run with no payslips.');
            }

            // PAY-02: Enforce Legal + Finance verification on DB-backed statutory tax rule sets before finalization
            $usedRuleCodes = array_values(array_unique(array_filter(array_merge(
                [$lockedRun->tax_rule_code],
                $lockedRun->items->pluck('tax_rule_code')->all()
            ))));
            foreach ($usedRuleCodes as $ruleCode) {
                if (str_starts_with((string) $ruleCode, 'TEMPLATE-FLAT-')) {
                    continue;
                }
                $dbRule = PayrollTaxRuleSet::query()->where('code', $ruleCode)->first();
                if ($dbRule !== null && ! $dbRule->isFullyVerified()) {
                    if (! $allowUnverifiedRuleException || mb_strlen(trim((string) $exceptionReason)) < 10) {
                        throw new RuntimeException(
                            "Statutory tax rule set '{$dbRule->code}' ({$dbRule->jurisdiction}) has not been verified by both Legal and Finance. Complete verification or pass allow_unverified_rule_exception=true with an audit justification (min 10 characters)."
                        );
                    }
                }
            }

            ProvidentFundTransaction::query()->where('payroll_run_id', $lockedRun->id)->delete();

            foreach ($lockedRun->items as $item) {
                $this->settleLoanInstallments($lockedRun, $item);
                $this->recordProvidentFundContribution($lockedRun, $item, $processedBy);
            }

            $lockedRun->update([
                'status' => 'processed',
                'processed_by' => $processedBy,
                'processed_at' => now(),
            ]);

            return $lockedRun->refresh();
        });
    }

    /**
     * Mark an individual payslip as paid and record disbursement reference.
     *
     * @param  PayrollItem  $item  The payslip item to update.
     * @param  string|null  $paymentReference  Optional bank transfer reference or check number.
     * @return PayrollItem The updated payslip item.
     *
     * @throws RuntimeException If the parent payroll run is not yet finalized.
     */
    public function markItemPaid(PayrollItem $item, ?string $paymentReference = null): PayrollItem
    {
        return DB::transaction(function () use ($item, $paymentReference) {
            $lockedItem = PayrollItem::query()->lockForUpdate()->findOrFail($item->id);
            $lockedRun = PayrollRun::query()->lockForUpdate()->findOrFail($lockedItem->payroll_run_id);

            if (! in_array($lockedRun->status, ['processed', 'paid'], true)) {
                throw new RuntimeException('Only finalized payroll payslips can be marked as paid.');
            }

            if ($lockedItem->payment_status !== 'paid') {
                $lockedItem->update([
                    'payment_status' => 'paid',
                    'payment_reference' => $paymentReference,
                ]);
            } elseif ($paymentReference !== null && $lockedItem->payment_reference === null) {
                $lockedItem->update(['payment_reference' => $paymentReference]);
            }

            $hasUnpaid = PayrollItem::query()
                ->where('payroll_run_id', $lockedRun->id)
                ->where('payment_status', '!=', 'paid')
                ->exists();

            if (! $hasUnpaid && $lockedRun->status !== 'paid') {
                $lockedRun->update(['status' => 'paid']);
            }

            return $lockedItem->refresh();
        });
    }

    /**
     * Compute and create an individual payslip item for an employee within a run
     * by delegating ALL financial math to the authoritative `PayrollCalculator` engine.
     *
     * @param  array<string, mixed>  $preloaded
     */
    private function createPayrollItem(
        PayrollRun $run,
        Employee $employee,
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        array $preloaded = [],
        ?PayrollItem $existingItem = null,
    ): PayrollItem {
        $empAssignments = $preloaded['assignments'][$employee->id] ?? null;
        if ($empAssignments !== null) {
            $periodEndStr = $periodEnd->toDateString();
            $assignment = $empAssignments->first(function (EmployeeSalaryTemplate $a) use ($periodEndStr) {
                $from = $a->effective_from?->toDateString();
                $to = $a->effective_to?->toDateString();

                return ($from === null || $from <= $periodEndStr) && ($to === null || $to >= $periodEndStr);
            });
        } else {
            $assignment = $this->activeSalaryAssignment($employee->id, $periodEnd);
        }
        if (! $assignment) {
            throw new RuntimeException("No active salary structure found for {$employee->full_name} ({$employee->staff_id}) for period {$periodStart->toDateString()} to {$periodEnd->toDateString()}.");
        }

        $employee->loadMissing('entity');
        $empCurrency = PayrollTaxRuleService::resolveEmployeeCurrency($employee);

        $calculationMode = (string) ($preloaded['calculationMode'] ?? $run->calculation_mode ?: 'legacy');
        $isCitadelMode = $calculationMode === 'citadel_template';
        $calendarDays = max(1, (int) $periodStart->diffInDays($periodEnd) + 1);
        $empOverride = is_array($preloaded['employeeOverrides'][$employee->id] ?? null)
            ? $preloaded['employeeOverrides'][$employee->id]
            : [];

        $daysInMonth = isset($empOverride['days_in_month']) && $empOverride['days_in_month'] !== null
            ? (int) $empOverride['days_in_month']
            : (int) ($preloaded['daysInMonth'] ?? $run->days_in_month ?: min(31, $calendarDays));

        if ($daysInMonth < 1 || $daysInMonth > 31) {
            throw ValidationException::withMessages([
                'days_in_month' => ['Number of days in the month must be between 1 and 31.'],
            ]);
        }

        $explicitDaysWorked = array_key_exists('days_worked', $empOverride) && $empOverride['days_worked'] !== null
            ? (int) $empOverride['days_worked']
            : null;
        if ($explicitDaysWorked !== null && ($explicitDaysWorked < 0 || $explicitDaysWorked > $daysInMonth)) {
            throw ValidationException::withMessages([
                'days_worked' => ["Days worked ({$explicitDaysWorked}) for {$employee->full_name} must be between 0 and {$daysInMonth}."],
            ]);
        }

        $leaveAllowance = array_key_exists('leave_allowance', $empOverride) && $empOverride['leave_allowance'] !== null
            ? round((float) $empOverride['leave_allowance'], 2)
            : 0.0;
        if ($leaveAllowance < 0) {
            throw ValidationException::withMessages([
                'leave_allowance' => ["Leave allowance for {$employee->full_name} cannot be negative."],
            ]);
        }

        $preloadedQualifyingLeave = $preloaded['qualifyingLeaves'][$employee->id] ?? null;
        $qualifyingLeave = $this->validateLeaveAllowanceEligibility(
            employee: $employee,
            run: $run,
            periodStart: $periodStart,
            periodEnd: $periodEnd,
            leaveAllowance: $leaveAllowance,
            excludeItemId: $existingItem ? (int) $existingItem->id : null,
            preloadedQualifyingLeave: $preloadedQualifyingLeave instanceof LeaveRequest ? $preloadedQualifyingLeave : null,
        );

        $overridePayeEtr = array_key_exists('paye_etr', $empOverride) && $empOverride['paye_etr'] !== null && $empOverride['paye_etr'] !== ''
            ? (float) $empOverride['paye_etr']
            : null;
        if ($overridePayeEtr !== null && ($overridePayeEtr < 0 || $overridePayeEtr > 100)) {
            throw ValidationException::withMessages([
                'paye_etr' => ["Effective Tax Rate (ETR) for {$employee->full_name} must be between 0% and 100%."],
            ]);
        }

        $overrideVoluntaryPension = array_key_exists('voluntary_pension_deduction', $empOverride) && $empOverride['voluntary_pension_deduction'] !== null
            ? round((float) $empOverride['voluntary_pension_deduction'], 2)
            : null;
        if ($overrideVoluntaryPension !== null && $overrideVoluntaryPension < 0) {
            throw ValidationException::withMessages([
                'voluntary_pension_deduction' => ["Voluntary pension contribution for {$employee->full_name} cannot be negative."],
            ]);
        }

        $overrideDevelopmentLevy = array_key_exists('development_levy_deduction', $empOverride) && $empOverride['development_levy_deduction'] !== null
            ? round((float) $empOverride['development_levy_deduction'], 2)
            : null;
        if ($overrideDevelopmentLevy !== null && $overrideDevelopmentLevy < 0) {
            throw ValidationException::withMessages([
                'development_levy_deduction' => ["Development levy for {$employee->full_name} cannot be negative."],
            ]);
        }

        $prorationRecord = ($preloaded['prorations'][$employee->id] ?? collect())->first();
        $prorationFactor = $explicitDaysWorked !== null
            ? round($explicitDaysWorked / max(1, $daysInMonth), 6)
            : $this->resolveProrationFactor($employee, $periodStart, $periodEnd, $prorationRecord);

        $bonusTotal = $existingItem !== null
            ? (float) ($existingItem->bonus_total ?? 0)
            : (array_key_exists('bonuses', $preloaded)
                ? (float) ($preloaded['bonuses'][$employee->id] ?? 0)
                : (float) Bonus::query()
                    ->where('employee_id', $employee->id)
                    ->whereBetween('bonus_date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                    ->sum('amount'));

        $loanDeduction = array_key_exists('loan_deduction_override', $empOverride)
            ? round((float) $empOverride['loan_deduction_override'], 2)
            : (array_key_exists('loans', $preloaded)
                ? (float) ($preloaded['loans'][$employee->id] ?? 0)
                : (float) LoanInstallment::query()
                    ->whereHas('loan', fn ($q) => $q->where('employee_id', $employee->id)->where('status', 'active'))
                    ->whereBetween('due_date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                    ->where('status', 'pending')
                    ->sum('amount'));

        $hasPreloadedFunds = array_key_exists('providentFunds', $preloaded);
        $fund = $hasPreloadedFunds
            ? ($preloaded['providentFunds'][$employee->id] ?? collect())->first()
            : EmployeeProvidentFund::query()
                ->where('employee_id', $employee->id)
                ->where(fn ($query) => $query->whereNull('effective_from')->orWhere('effective_from', '<=', $periodEnd->toDateString()))
                ->orderByDesc('effective_from')
                ->first();

        $otRecords = array_key_exists('overtimeRecords', $preloaded)
            ? ($preloaded['overtimeRecords'][$employee->id] ?? collect())
            : Overtime::query()
                ->where('employee_id', $employee->id)
                ->where('status', 'approved')
                ->whereBetween('date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->get();

        $otResolution = $this->resolvePeriodOvertime($otRecords, $empCurrency, (array) ($preloaded['fxRates'] ?? []));
        $overtimeHours = $existingItem !== null ? (float) ($existingItem->overtime_hours ?? 0) : $otResolution['hours'];
        $overtimeAmount = $existingItem !== null ? (float) ($existingItem->overtime_amount ?? 0) : $otResolution['amount'];

        $periodStats = $preloaded['attendanceStats'][$employee->id]
            ?? ($this->computeAttendanceAndLeaveStats([$employee->id], $periodStart, $periodEnd)[$employee->id] ?? [
                'attendance_days' => 0,
                'work_duration_hours' => 0.0,
                'leave_days' => 0,
                'unpaid_leave_days' => 0,
                'late_days' => 0,
                'absent_days' => 0,
                'half_days' => 0,
            ]);

        $preloadedDeductions = array_key_exists('deductions', $preloaded)
            ? ($preloaded['deductions'][$employee->id] ?? collect())
            : EmployeeDeduction::query()
                ->where('employee_id', $employee->id)
                ->where('is_active', true)
                ->where('effective_from', '<=', $periodEnd->toDateString())
                ->where(fn ($query) => $query->whereNull('effective_to')->orWhere('effective_to', '>=', $periodStart->toDateString()))
                ->where(fn ($query) => $query
                    ->where('frequency', $run->pay_frequency)
                    ->orWhere(fn ($q2) => $q2->where('frequency', 'one_time')
                        ->whereBetween('effective_from', [$periodStart->toDateString(), $periodEnd->toDateString()])))
                ->get();

        $penaltyRules = $preloaded['penaltyRules'] ?? AttendancePenaltyRule::query()->where('is_active', true)->get();

        $calc = $this->calculateEmployeeSnapshot(
            employee: $employee,
            assignment: $assignment,
            periodStart: $periodStart,
            periodEnd: $periodEnd,
            payFrequency: $run->pay_frequency,
            currency: $empCurrency,
            prorationFactor: $prorationFactor,
            prorationRecord: $prorationRecord,
            bonusTotal: $bonusTotal,
            overtimeAmount: $overtimeAmount,
            loanDeduction: $loanDeduction,
            fund: $fund,
            activeDeductions: $preloadedDeductions,
            periodStats: $periodStats,
            penaltyRules: $penaltyRules,
            explicitTaxRuleCode: $preloaded['explicitTaxRuleCode'] ?? null,
            citadelTemplateMode: $isCitadelMode,
            explicitDaysInMonth: $isCitadelMode ? $daysInMonth : null,
            explicitDaysWorked: $explicitDaysWorked,
            leaveAllowance: $leaveAllowance,
            overridePayeEtr: $overridePayeEtr,
            overrideVoluntaryPension: $overrideVoluntaryPension,
            overrideDevelopmentLevy: $overrideDevelopmentLevy,
        );

        /** @var PayslipSnapshot $snapshot */
        $snapshot = $calc['snapshot'];
        $basicMonthly = round((float) $assignment->basic_salary, 2);
        $housingMonthly = round((float) ($assignment->house_rent ?? 0), 2);
        $transportMonthly = round((float) ($assignment->conveyance_allowance ?? 0), 2);
        $otherMonthlyAllowance = round((float) ($assignment->medical_allowance ?? 0) + (float) ($assignment->other_allowance ?? 0), 2);
        $monthlyGross = round($basicMonthly + $housingMonthly + $transportMonthly + $otherMonthlyAllowance, 2);

        $earningPerDay = (float) $snapshot->earningPerDay->toMajorString();
        $monthGross = (float) $snapshot->proratedGross->toMajorString();
        $totalGrossWithLeave = (float) $snapshot->totalGross->toMajorString();
        $basicSalary = (float) $calc['proratedBasic'];
        $allowanceTotal = (float) $calc['proratedAllowances'];
        $taxDeduction = (float) $calc['payeTax'];
        $pfDeduction = (float) $snapshot->employeePension->toMajorString();
        $voluntaryPension = (float) $calc['voluntaryPension'];
        $developmentLevy = (float) $calc['developmentLevy'];
        $pfEmployer = (float) $snapshot->employerPension->toMajorString();
        $nhfDeduction = (float) $calc['nhfDeduction'];
        $nsitfContribution = (float) $snapshot->employerNsitf->toMajorString();
        $otherDeduction = round((float) $calc['recurringDeductionTotal'] + (float) $calc['penaltyTotal'] + $nhfDeduction, 2);
        $totalDeduction = (float) $snapshot->totalDeductions->toMajorString();
        $netPayable = (float) $snapshot->netPay->toMajorString();
        $effectiveEtr = (float) $snapshot->effectiveTaxRatePercent;

        $itemAttributes = [
            'payroll_run_id' => $run->id,
            'employee_id' => $employee->id,
            'salary_assignment_id' => $assignment->id,
            'pay_frequency' => $run->pay_frequency,
            'currency' => $snapshot->totalGross->currency,
            'tax_rule_code' => $snapshot->taxRuleCode,
            'tax_rule_hash' => $snapshot->taxRuleHash,
            'basic_monthly' => $basicMonthly,
            'housing_monthly' => $housingMonthly,
            'transport_monthly' => $transportMonthly,
            'other_monthly_allowance' => $otherMonthlyAllowance,
            'monthly_gross' => $monthlyGross,
            'days_in_month' => $snapshot->periodDays,
            'days_worked' => $snapshot->workedDays,
            'earning_per_day' => $earningPerDay,
            'month_gross' => $monthGross,
            'leave_allowance' => $leaveAllowance,
            'leave_request_id' => $leaveAllowance > 0 ? $qualifyingLeave?->id : null,
            'total_gross_with_leave' => $totalGrossWithLeave,
            'basic_salary' => $basicSalary,
            'allowance_total' => $allowanceTotal,
            'bonus_total' => $bonusTotal,
            'overtime_hours' => $overtimeHours,
            'overtime_amount' => $overtimeAmount,
            'attendance_days' => (int) ($periodStats['attendance_days'] ?? 0),
            'work_duration_hours' => round((float) ($periodStats['work_duration_hours'] ?? 0), 2),
            'leave_days' => (int) ($periodStats['leave_days'] ?? 0),
            'proration_factor' => (float) $snapshot->prorationFactor,
            'loan_deduction' => $loanDeduction,
            'development_levy_deduction' => $developmentLevy,
            'other_deduction' => $otherDeduction,
            'provident_fund_deduction' => $pfDeduction,
            'voluntary_pension_deduction' => $voluntaryPension,
            'paye_etr' => $overridePayeEtr !== null ? round($overridePayeEtr, 4) : round($effectiveEtr, 4),
            'employer_pf_contribution' => $pfEmployer,
            'nsitf_contribution' => $nsitfContribution,
            'tax_deduction' => $taxDeduction,
            'nhf_deduction' => $nhfDeduction,
            'total_deduction' => $totalDeduction,
            'net_payable' => $netPayable,
            'payment_status' => $existingItem?->payment_status ?: 'pending',
            'calculation_status' => 'calculated',
            'snapshot_payload' => [
                'engine' => PayrollCalculator::class,
                'calculation_mode' => $isCitadelMode ? 'citadel_template' : 'legacy',
                'currency' => $snapshot->totalGross->currency,
                'tax_rule_code' => $snapshot->taxRuleCode,
                'tax_rule_hash' => $snapshot->taxRuleHash,
                'basic_monthly' => number_format($basicMonthly, 2, '.', ''),
                'housing_monthly' => number_format($housingMonthly, 2, '.', ''),
                'transport_monthly' => number_format($transportMonthly, 2, '.', ''),
                'monthly_gross' => number_format($monthlyGross, 2, '.', ''),
                'period_days' => $snapshot->periodDays,
                'worked_days' => $snapshot->workedDays,
                'proration_factor' => $snapshot->prorationFactor,
                'earning_per_day' => $snapshot->earningPerDay->toMajorString(),
                'month_gross' => $snapshot->proratedGross->toMajorString(),
                'leave_allowance' => number_format($leaveAllowance, 2, '.', ''),
                'leave_request_id' => $leaveAllowance > 0 ? $qualifyingLeave?->id : null,
                'total_gross' => $snapshot->totalGross->toMajorString(),
                'annualized_gross' => $snapshot->annualizedGross->toMajorString(),
                'total_tax_reliefs' => $snapshot->totalTaxReliefs->toMajorString(),
                'annual_taxable_income' => $snapshot->annualTaxableIncome->toMajorString(),
                'paye_tax' => number_format($taxDeduction, 2, '.', ''),
                'effective_tax_rate_percent' => $snapshot->effectiveTaxRatePercent,
                'etr_is_manual' => $overridePayeEtr !== null,
                'employee_pension' => $snapshot->employeePension->toMajorString(),
                'voluntary_pension' => number_format($voluntaryPension, 2, '.', ''),
                'loan_deduction' => number_format($loanDeduction, 2, '.', ''),
                'development_levy' => number_format($developmentLevy, 2, '.', ''),
                'employer_pension' => $snapshot->employerPension->toMajorString(),
                'nhf_deduction' => number_format($nhfDeduction, 2, '.', ''),
                'employer_nsitf' => $snapshot->employerNsitf->toMajorString(),
                'deduction_shortfall' => $snapshot->deductionShortfall->toMajorString(),
                'net_pay' => $snapshot->netPay->toMajorString(),
                'fx_conversions' => $otResolution['fx_conversions'],
                'unconverted_foreign_overtimes' => $otResolution['unconverted'],
                'warnings' => $snapshot->warnings,
            ],
        ];

        if ($existingItem !== null) {
            $existingItem->update($itemAttributes);
            $existingItem->deductions()->delete();
            $item = $existingItem->refresh();
        } else {
            $item = PayrollItem::query()->create($itemAttributes);
        }

        // Persist itemized recurring, voluntary pension, dev levy, penalty, and NHF deduction rows
        foreach ($calc['deductionLines'] as $line) {
            PayrollItemDeduction::query()->create([
                'payroll_item_id' => $item->id,
                'employee_deduction_id' => $line['employee_deduction_id'] ?? null,
                'deduction_type' => $line['deduction_type'],
                'amount' => $line['amount'],
                'reason' => $line['reason'],
                'comments' => $line['comments'] ?? null,
            ]);
        }

        if ($prorationRecord && $existingItem === null) {
            $prorationRecord->update([
                'payroll_item_id' => $item->id,
                'payroll_run_id' => $run->id,
            ]);
        }

        return $item->refresh();
    }

    /**
     * Authoritative query for employees eligible in a pay period:
     * active staff PLUS separated staff whose confirmed termination_date falls inside the period (PAY-03).
     *
     * @return Builder<Employee>
     */
    private function eligibleEmployeesQuery(CarbonImmutable $periodStart, CarbonImmutable $periodEnd): Builder
    {
        $startStr = $periodStart->toDateString();

        return Employee::query()->where(function (Builder $q) use ($startStr): void {
            $q->whereIn('status', ['Active', 'Confirmed', 'Probation', 'On Leave'])
                ->orWhere(function (Builder $exiting) use ($startStr): void {
                    $exiting->whereIn('status', ['Resigned', 'Terminated', 'Offboarded', 'Retired'])
                        ->whereNotNull('termination_date')
                        ->whereDate('termination_date', '>=', $startStr);
                });
        });
    }

    /**
     * PAY-02: Resolve approved overtime amounts matching the employee's payroll currency
     * or converting via an explicit, auditable FX rate (never silently adding foreign currency 1:1).
     *
     * @param  iterable<int, Overtime>  $records
     * @param  array<string, numeric>  $fxRates
     * @return array{hours: float, amount: float, fx_conversions: list<array<string, mixed>>, unconverted: list<array<string, mixed>>}
     */
    private function resolvePeriodOvertime(iterable $records, string $targetCurrency, array $fxRates = []): array
    {
        $target = strtoupper(trim($targetCurrency)) ?: 'NGN';
        $hours = 0.0;
        $amount = 0.0;
        $fxConversions = [];
        $unconverted = [];

        foreach ($records as $ot) {
            $otCurrency = strtoupper(trim((string) ($ot->currency ?: $target)));
            $rawAmount = (float) $ot->amount;
            $otHours = (float) $ot->hours;

            if ($otCurrency === $target) {
                $hours += $otHours;
                $amount += $rawAmount;
                continue;
            }

            if ($ot->converted_amount !== null && (float) $ot->converted_amount > 0 && strtoupper((string) ($ot->payroll_currency ?: $target)) === $target) {
                $converted = round((float) $ot->converted_amount, 2);
                $hours += $otHours;
                $amount += $converted;
                $fxConversions[] = [
                    'overtime_id' => $ot->id,
                    'source_currency' => $otCurrency,
                    'source_amount' => round($rawAmount, 2),
                    'target_currency' => $target,
                    'fx_rate' => (float) ($ot->fx_rate_to_payroll ?? ($rawAmount > 0 ? round($converted / $rawAmount, 6) : 0)),
                    'converted_amount' => $converted,
                ];
                continue;
            }

            $pairKey = "{$otCurrency}_{$target}";
            $rate = ($ot->fx_rate_to_payroll !== null && (float) $ot->fx_rate_to_payroll > 0)
                ? (float) $ot->fx_rate_to_payroll
                : (isset($fxRates[$pairKey]) && (float) $fxRates[$pairKey] > 0 ? (float) $fxRates[$pairKey] : null);

            if ($rate !== null) {
                $converted = round($rawAmount * $rate, 2);
                $hours += $otHours;
                $amount += $converted;
                $fxConversions[] = [
                    'overtime_id' => $ot->id,
                    'source_currency' => $otCurrency,
                    'source_amount' => round($rawAmount, 2),
                    'target_currency' => $target,
                    'fx_rate' => $rate,
                    'converted_amount' => $converted,
                ];
                continue;
            }

            $unconverted[] = [
                'overtime_id' => $ot->id,
                'date' => $ot->date?->format('Y-m-d'),
                'hours' => round($otHours, 2),
                'currency' => $otCurrency,
                'amount' => round($rawAmount, 2),
                'reason' => "Foreign currency ({$otCurrency}) differs from payroll currency ({$target}) and has no FX rate.",
            ];
        }

        return [
            'hours' => round($hours, 2),
            'amount' => round($amount, 2),
            'fx_conversions' => $fxConversions,
            'unconverted' => $unconverted,
        ];
    }

    /**
     * PAY-01: Single authoritative calculation bridge into `App\Domain\Payroll\Engine\PayrollCalculator`.
     * Used by BOTH payroll run generation AND Monthly Summary previews so every view reconciles.
     *
     * @param  iterable<int, EmployeeDeduction>  $activeDeductions
     * @param  array<string, mixed>  $periodStats
     * @param  iterable<int, AttendancePenaltyRule>  $penaltyRules
     * @return array<string, mixed>
     */
    private function calculateEmployeeSnapshot(
        Employee $employee,
        EmployeeSalaryTemplate $assignment,
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        string $payFrequency,
        string $currency,
        float $prorationFactor,
        ?EmployeeProrationRecord $prorationRecord,
        float $bonusTotal,
        float $overtimeAmount,
        float $loanDeduction,
        ?EmployeeProvidentFund $fund,
        iterable $activeDeductions,
        array $periodStats,
        iterable $penaltyRules,
        ?string $explicitTaxRuleCode = null,
        bool $citadelTemplateMode = false,
        ?int $explicitDaysInMonth = null,
        ?int $explicitDaysWorked = null,
        float $leaveAllowance = 0.0,
        ?float $overridePayeEtr = null,
        ?float $overrideVoluntaryPension = null,
        ?float $overrideDevelopmentLevy = null,
    ): array {
        $dbRuleModel = $citadelTemplateMode && $explicitTaxRuleCode === null
            ? null
            : $this->taxRuleService->resolveForEmployee($employee, $explicitTaxRuleCode);
        $frequencyEnum = $payFrequency === 'weekly' ? PayFrequency::Weekly : PayFrequency::Monthly;
        $period = new PayPeriod(
            code: $periodStart->format('Y-m'),
            startDate: new DateTimeImmutable($periodStart->toDateString()),
            endDate: new DateTimeImmutable($periodEnd->toDateString()),
            frequency: $frequencyEnum,
            prorationBasis: PayPeriod::BASIS_CALENDAR_DAYS,
            explicitPeriodDays: $explicitDaysInMonth,
        );

        // Determine currency: if a DB statutory rule set is explicitly resolved, match its currency
        $effectiveCurrency = $dbRuleModel !== null ? strtoupper($dbRuleModel->currency) : $currency;

        $calendarDays = $period->denominatorDays();
        $resolvedExplicitDaysWorked = $explicitDaysWorked;
        if (
            $resolvedExplicitDaysWorked === null
            && $prorationRecord !== null
            && (float) $prorationRecord->proration_factor > 0
            && (float) $prorationRecord->proration_factor < 1.0
        ) {
            $resolvedExplicitDaysWorked = max(1, min($calendarDays, (int) $prorationRecord->eligible_days));
        }

        $hireDateStr = $employee->employment_date?->format('Y-m-d') ?? $periodStart->toDateString();
        if ($hireDateStr > $periodEnd->toDateString()) {
            $hireDateStr = $periodStart->toDateString();
        }
        $termDateStr = $employee->termination_date?->format('Y-m-d');
        if ($termDateStr !== null && $termDateStr < $hireDateStr) {
            $termDateStr = null;
        }

        $effectiveFromStr = $assignment->effective_from?->format('Y-m-d') ?? $periodStart->toDateString();
        $effectiveToStr = $assignment->effective_to?->format('Y-m-d');
        if ($effectiveToStr !== null && $effectiveToStr < $effectiveFromStr) {
            $effectiveToStr = null;
        }

        // Pre-compute prorated basic & allowances for recurring percentage deductions & penalties
        $computedProratedFactor = $resolvedExplicitDaysWorked !== null
            ? ($resolvedExplicitDaysWorked / max(1, $calendarDays))
            : $prorationFactor;
        $proratedBasicPreview = round((float) $assignment->basic_salary * $computedProratedFactor, 2);
        $fullAllowances = (float) ($assignment->house_rent ?? 0)
            + (float) ($assignment->medical_allowance ?? 0)
            + (float) ($assignment->conveyance_allowance ?? 0)
            + (float) ($assignment->other_allowance ?? 0);
        $proratedAllowancesPreview = round($fullAllowances * $computedProratedFactor, 2);

        $deductionLines = [];
        $voluntaryItems = [];

        if ($loanDeduction > 0) {
            $voluntaryItems[] = new PayrollLineItem(
                code: 'LOAN_REPAYMENT',
                label: 'Employee Loan Installment',
                category: PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION,
                amount: Money::fromMajor(number_format($loanDeduction, 2, '.', ''), $effectiveCurrency),
                taxable: false,
            );
        }

        $recurringTotal = 0.0;
        $autoVoluntaryPension = 0.0;
        $autoDevelopmentLevy = 0.0;
        foreach ($activeDeductions as $deduction) {
            $amt = $deduction->calculation_type === 'percent'
                ? round(($proratedBasicPreview * (float) $deduction->amount) / 100, 2)
                : round((float) $deduction->amount, 2);
            if ($amt <= 0) {
                continue;
            }

            $typeLower = strtolower(trim((string) $deduction->deduction_type));
            if ($citadelTemplateMode && (str_contains($typeLower, 'voluntary') && str_contains($typeLower, 'pension'))) {
                $autoVoluntaryPension += $amt;
                continue;
            }
            if ($citadelTemplateMode && str_contains($typeLower, 'development') && str_contains($typeLower, 'levy')) {
                $autoDevelopmentLevy += $amt;
                continue;
            }

            $recurringTotal += $amt;
            $deductionLines[] = [
                'employee_deduction_id' => $deduction->id,
                'deduction_type' => $deduction->deduction_type,
                'amount' => $amt,
                'reason' => $deduction->reason,
                'comments' => $deduction->comments,
            ];
            $voluntaryItems[] = new PayrollLineItem(
                code: 'DED_'.$deduction->id,
                label: $deduction->deduction_type,
                category: PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION,
                amount: Money::fromMajor(number_format($amt, 2, '.', ''), $effectiveCurrency),
                taxable: false,
            );
        }

        $voluntaryPension = $overrideVoluntaryPension !== null ? $overrideVoluntaryPension : round($autoVoluntaryPension, 2);
        if ($voluntaryPension > 0) {
            $deductionLines[] = [
                'employee_deduction_id' => null,
                'deduction_type' => 'voluntary_pension',
                'amount' => $voluntaryPension,
                'reason' => 'Voluntary Pension Contribution',
                'comments' => null,
            ];
            $voluntaryItems[] = new PayrollLineItem(
                code: 'VOLUNTARY_PENSION',
                label: 'Voluntary Pension Contribution',
                category: PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION,
                amount: Money::fromMajor(number_format($voluntaryPension, 2, '.', ''), $effectiveCurrency),
                taxable: false,
            );
        }

        $developmentLevy = $overrideDevelopmentLevy !== null ? $overrideDevelopmentLevy : round($autoDevelopmentLevy, 2);
        if ($developmentLevy > 0) {
            $deductionLines[] = [
                'employee_deduction_id' => null,
                'deduction_type' => 'development_levy',
                'amount' => $developmentLevy,
                'reason' => 'Development Levy Deduction',
                'comments' => null,
            ];
            $voluntaryItems[] = new PayrollLineItem(
                code: 'DEVELOPMENT_LEVY',
                label: 'Development Levy Deduction',
                category: PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION,
                amount: Money::fromMajor(number_format($developmentLevy, 2, '.', ''), $effectiveCurrency),
                taxable: false,
            );
        }

        $penaltyTotal = 0.0;
        $unpaidLeaveDeduction = 0.0;
        if (! $citadelTemplateMode) {
            $penaltyBreakdown = $this->computeAttendancePenaltiesAndUnpaidLeave(
                $employee,
                $proratedBasicPreview,
                $proratedAllowancesPreview,
                $periodStart,
                $periodEnd,
                $periodStats,
                $penaltyRules
            );
            $penaltyTotal = $penaltyBreakdown['total'];
            $unpaidLeaveDeduction = $penaltyBreakdown['unpaidLeaveDeduction'];
            foreach ($penaltyBreakdown['lines'] as $pLine) {
                $deductionLines[] = $pLine;
                $voluntaryItems[] = new PayrollLineItem(
                    code: 'PENALTY_'.strtoupper($pLine['deduction_type']),
                    label: $pLine['reason'],
                    category: PayrollLineItem::CATEGORY_VOLUNTARY_DEDUCTION,
                    amount: Money::fromMajor(number_format((float) $pLine['amount'], 2, '.', ''), $effectiveCurrency),
                    taxable: false,
                );
            }
        }

        $extraEarnings = [];
        if ($leaveAllowance > 0) {
            $extraEarnings[] = new PayrollLineItem(
                code: 'LEAVE_ALLOWANCE',
                label: 'Leave Allowance',
                category: PayrollLineItem::CATEGORY_EARNING,
                amount: Money::fromMajor(number_format($leaveAllowance, 2, '.', ''), $effectiveCurrency),
                taxable: true,
            );
        }
        if ($bonusTotal > 0) {
            $extraEarnings[] = new PayrollLineItem(
                code: 'BONUS',
                label: 'Discretionary / Performance Bonus',
                category: PayrollLineItem::CATEGORY_EARNING,
                amount: Money::fromMajor(number_format($bonusTotal, 2, '.', ''), $effectiveCurrency),
                taxable: true,
            );
        }
        if ($overtimeAmount > 0) {
            $extraEarnings[] = new PayrollLineItem(
                code: 'OVERTIME',
                label: 'Approved Overtime',
                category: PayrollLineItem::CATEGORY_EARNING,
                amount: Money::fromMajor(number_format($overtimeAmount, 2, '.', ''), $effectiveCurrency),
                taxable: true,
            );
        }

        // Resolve domain TaxRuleSet:
        //  A) Citadel December Template Schedule Mode (exact Excel formulas: 8% EE / 10% ER BHT Pension, 1% Month-Gross NSITF, PAYE = U7 * ETR / 100)
        //  B) Explicit DB statutory rule set (e.g. NG-PITA-2020)
        //  C) Legacy template flat-rate fallback
        $isTemplateMode = false;
        $effectiveEtrOverrideString = $overridePayeEtr !== null
            ? number_format($overridePayeEtr, 4, '.', '')
            : null;

        if ($citadelTemplateMode && $dbRuleModel === null) {
            // Hydrate configurable statutory pension/NSITF defaults from DB tax rule set when present
            $configuredRule = $this->taxRuleService->resolveForEmployee($employee, null);
            $configuredStatRules = is_array($configuredRule?->rules_payload['statutory_rules'] ?? null)
                ? $configuredRule->rules_payload['statutory_rules']
                : [];
            $dbEmpPenPct = null;
            $dbErPenPct = null;
            $dbNsitfRate = '0.01';
            foreach ($configuredStatRules as $sr) {
                $srCode = strtoupper((string) ($sr['code'] ?? ''));
                if ($srCode === 'PENSION_EMP' && isset($sr['rate'])) {
                    $dbEmpPenPct = round(((float) $sr['rate']) * 100, 4);
                } elseif ($srCode === 'PENSION_ER' && isset($sr['rate'])) {
                    $dbErPenPct = round(((float) $sr['rate']) * 100, 4);
                } elseif ($srCode === 'NSITF' && isset($sr['rate'])) {
                    $dbNsitfRate = number_format((float) $sr['rate'], 6, '.', '');
                }
            }

            $empPfPct = $fund?->employee_contribution_percent !== null
                ? (float) $fund->employee_contribution_percent
                : ($dbEmpPenPct !== null
                    ? $dbEmpPenPct
                    : (((float) ($assignment->provident_fund_percent ?? 0)) > 0 ? (float) $assignment->provident_fund_percent : 8.0));
            $erPfPct = $fund?->employer_contribution_percent !== null
                ? (float) $fund->employer_contribution_percent
                : ($dbErPenPct !== null ? $dbErPenPct : 10.0);

            if ($effectiveEtrOverrideString === null) {
                $defaultEtr = max(0.0, min(100.0, (float) ($assignment->tax_percent ?? 0)));
                $effectiveEtrOverrideString = number_format($defaultEtr, 4, '.', '');
            }

            $domainRuleSet = TaxRuleSet::fromArray([
                'code' => "CITADEL-TEMPLATE-ETR-{$effectiveCurrency}",
                'jurisdiction' => strtoupper((string) ($employee->work_country ?: $employee->entity?->country_code ?: 'NG')),
                'currency' => $effectiveCurrency,
                'effective_from' => '2000-01-01',
                'effective_to' => null,
                'rounding_mode' => 'half_up',
                'minimum_tax_rate' => '0',
                'relief_strategy' => TaxRuleSet::RELIEF_NONE,
                'relief_params' => [],
                'brackets' => [
                    ['band_width_annual' => null, 'rate' => '0', 'label' => 'Citadel Per-Employee ETR Mode'],
                ],
                'statutory_rules' => [
                    [
                        'code' => 'PENSION_EMP',
                        'name' => "Employee Pension Contribution ({$empPfPct}% BHT)",
                        'rate' => number_format($empPfPct / 100, 6, '.', ''),
                        'base' => StatutoryContributionRule::BASE_BHT,
                        'side' => StatutoryContributionRule::SIDE_EMPLOYEE,
                        'tax_deductible' => true,
                        'opt_in_flag' => 'pension',
                    ],
                    [
                        'code' => 'PENSION_ER',
                        'name' => "Employer Pension Contribution ({$erPfPct}% BHT)",
                        'rate' => number_format($erPfPct / 100, 6, '.', ''),
                        'base' => StatutoryContributionRule::BASE_BHT,
                        'side' => StatutoryContributionRule::SIDE_EMPLOYER,
                        'tax_deductible' => false,
                        'opt_in_flag' => 'pension',
                    ],
                    [
                        'code' => 'NSITF',
                        'name' => 'NSITF Employer Contribution (1% Month Gross)',
                        'rate' => $dbNsitfRate,
                        'base' => StatutoryContributionRule::BASE_PERIOD_GROSS,
                        'side' => StatutoryContributionRule::SIDE_EMPLOYER,
                        'tax_deductible' => false,
                        'opt_in_flag' => 'nsitf',
                    ],
                ],
                'verified_by_legal' => true,
            ]);
            $statutoryFlags = ['pension' => true, 'nhf' => false, 'nhis' => false, 'nsitf' => true];
        } elseif ($dbRuleModel !== null) {
            $domainRuleSet = $dbRuleModel->toDomainRuleSet();
            $statutoryFlags = [
                'pension' => true,
                'nhf' => ! $citadelTemplateMode,
                'nhis' => false,
                'nsitf' => true,
            ];
        } else {
            $isTemplateMode = true;
            $fallbackPf = (float) ($assignment->provident_fund_percent ?? 0);
            $empPfPct = (float) ($fund?->employee_contribution_percent ?? $fallbackPf);
            $erPfPct = (float) ($fund?->employer_contribution_percent ?? $fallbackPf);
            $taxPct = (float) ($assignment->tax_percent ?? 0);

            $statutoryRules = [];
            if ($empPfPct > 0) {
                $statutoryRules[] = [
                    'code' => 'PENSION_EMP',
                    'name' => 'Employee Provident Fund / Pension',
                    'rate' => number_format($empPfPct / 100, 6, '.', ''),
                    'base' => 'basic',
                    'side' => 'employee',
                    'tax_deductible' => true,
                    'opt_in_flag' => 'pension',
                ];
            }
            if ($erPfPct > 0) {
                $statutoryRules[] = [
                    'code' => 'PENSION_ER',
                    'name' => 'Employer Provident Fund / Pension',
                    'rate' => number_format($erPfPct / 100, 6, '.', ''),
                    'base' => 'basic',
                    'side' => 'employer',
                    'tax_deductible' => false,
                    'opt_in_flag' => 'pension',
                ];
            }
            if ($taxPct > 0 && $effectiveEtrOverrideString === null) {
                $statutoryRules[] = [
                    'code' => 'PAYE_BASIC_FLAT',
                    'name' => 'Template Flat Tax on Basic',
                    'rate' => number_format($taxPct / 100, 6, '.', ''),
                    'base' => 'basic',
                    'side' => 'employee',
                    'tax_deductible' => false,
                    'opt_in_flag' => null,
                ];
            }

            $domainRuleSet = TaxRuleSet::fromArray([
                'code' => "TEMPLATE-FLAT-{$effectiveCurrency}",
                'jurisdiction' => strtoupper((string) ($employee->work_country ?: $employee->entity?->country_code ?: 'NG')),
                'currency' => $effectiveCurrency,
                'effective_from' => '2000-01-01',
                'effective_to' => null,
                'rounding_mode' => 'half_up',
                'minimum_tax_rate' => '0',
                'relief_strategy' => TaxRuleSet::RELIEF_NONE,
                'relief_params' => [],
                'brackets' => [
                    ['band_width_annual' => null, 'rate' => '0', 'label' => 'Template Flat Tax Mode'],
                ],
                'statutory_rules' => $statutoryRules,
                'verified_by_legal' => true,
            ]);
            $statutoryFlags = ['pension' => true, 'nhf' => false, 'nhis' => false, 'nsitf' => false];
        }

        $otherAllowanceCombined = (float) ($assignment->medical_allowance ?? 0) + (float) ($assignment->other_allowance ?? 0);
        $comp = new EmployeeCompensation(
            employeeId: (string) $employee->id,
            employeeName: (string) $employee->full_name,
            role: (string) ($employee->job_title ?: 'Staff'),
            payFrequency: $frequencyEnum,
            effectiveFrom: new DateTimeImmutable($effectiveFromStr),
            effectiveTo: $effectiveToStr !== null ? new DateTimeImmutable($effectiveToStr) : null,
            hireDate: new DateTimeImmutable($hireDateStr),
            terminationDate: $termDateStr !== null ? new DateTimeImmutable($termDateStr) : null,
            basicSalary: Money::fromMajor(number_format((float) $assignment->basic_salary, 2, '.', ''), $effectiveCurrency),
            housingAllowance: Money::fromMajor(number_format((float) ($assignment->house_rent ?? 0), 2, '.', ''), $effectiveCurrency),
            transportAllowance: Money::fromMajor(number_format((float) ($assignment->conveyance_allowance ?? 0), 2, '.', ''), $effectiveCurrency),
            benefitInKind: Money::zero($effectiveCurrency),
            otherAllowance: Money::fromMajor(number_format($otherAllowanceCombined, 2, '.', ''), $effectiveCurrency),
            annualRentPaid: Money::zero($effectiveCurrency),
            statutoryFlags: $statutoryFlags,
        );

        $input = new EmployeePeriodInput(
            compensation: $comp,
            explicitDaysWorked: $resolvedExplicitDaysWorked,
            unpaidLeaveDays: 0,
            extraEarnings: $extraEarnings,
            voluntaryDeductions: $voluntaryItems,
            overridePayeEffectiveRatePercent: $effectiveEtrOverrideString,
        );

        $snapshot = $this->calculator->calculate($input, $period, $domainRuleSet);

        $proratedBasic = 0.0;
        $proratedAllowances = 0.0;
        foreach ($snapshot->earnings as $earning) {
            if ($earning->code === 'BASIC') {
                $proratedBasic += (float) $earning->amount->toMajorString();
            } elseif (in_array($earning->code, ['HOUSING', 'TRANSPORT', 'BIK', 'OTHER_ALLOWANCE'], true)) {
                $proratedAllowances += (float) $earning->amount->toMajorString();
            }
        }

        $payeTax = (float) $snapshot->payeTax->toMajorString();
        $nhfDeduction = 0.0;
        foreach ($snapshot->deductions as $ded) {
            if ($isTemplateMode && $ded->code === 'PAYE_BASIC_FLAT' && $effectiveEtrOverrideString === null) {
                $payeTax = (float) $ded->amount->toMajorString();
            } elseif ($ded->code === 'NHF') {
                $nhfDeduction = (float) $ded->amount->toMajorString();
                $deductionLines[] = [
                    'employee_deduction_id' => null,
                    'deduction_type' => 'nhf',
                    'amount' => $nhfDeduction,
                    'reason' => 'National Housing Fund (NHF)',
                    'comments' => null,
                ];
            }
        }

        return [
            'snapshot' => $snapshot,
            'proratedBasic' => round($proratedBasic, 2),
            'proratedAllowances' => round($proratedAllowances, 2),
            'payeTax' => round($payeTax, 2),
            'nhfDeduction' => round($nhfDeduction, 2),
            'voluntaryPension' => round($voluntaryPension, 2),
            'developmentLevy' => round($developmentLevy, 2),
            'recurringDeductionTotal' => round($recurringTotal, 2),
            'penaltyTotal' => round($penaltyTotal, 2),
            'unpaidLeaveDeduction' => round($unpaidLeaveDeduction, 2),
            'deductionLines' => $deductionLines,
        ];
    }

    /**
     * Retrieve the active salary assignment valid on the specified target date.
     */
    private function activeSalaryAssignment(int $employeeId, CarbonImmutable $periodEnd): ?EmployeeSalaryTemplate
    {
        return EmployeeSalaryTemplate::query()
            ->where('employee_id', $employeeId)
            ->where('effective_from', '<=', $periodEnd->toDateString())
            ->where(function ($query) use ($periodEnd) {
                $query->whereNull('effective_to')->orWhere('effective_to', '>=', $periodEnd->toDateString());
            })
            ->orderByDesc('effective_from')
            ->first();
    }

    /**
     * Calculate monthly loan installment amount amortized over the installment count.
     */
    private function calculateInstallmentAmount(array $payload): float
    {
        $count = (int) ($payload['installment_count'] ?? 0);
        if ($count <= 0) {
            return round((float) ($payload['installment_amount'] ?? 0), 2);
        }

        $principal = (float) ($payload['principal_amount'] ?? 0);
        $interestPercent = (float) ($payload['interest_rate_percent'] ?? 0);
        $total = $principal + (($principal * $interestPercent) / 100);

        return round($total / $count, 2);
    }

    /**
     * Generate individual monthly loan installment records for an active loan.
     */
    private function createLoanInstallments(EmployeeLoan $loan, array $payload): void
    {
        $firstDueDate = CarbonImmutable::parse($payload['first_installment_date'] ?: $payload['issued_date']);
        $count = max(1, (int) $payload['installment_count']);
        $principal = (float) ($payload['principal_amount'] ?? $loan->principal_amount ?? 0);
        $interestPercent = (float) ($payload['interest_rate_percent'] ?? $loan->interest_rate_percent ?? 0);
        $totalPayable = round($principal + (($principal * $interestPercent) / 100), 2);
        $installmentAmount = $this->calculateInstallmentAmount($payload);

        for ($i = 1; $i <= $count; $i++) {
            $amountForInstallment = $i === $count
                ? max(0, round($totalPayable - ($installmentAmount * ($count - 1)), 2))
                : $installmentAmount;
            LoanInstallment::query()->create([
                'employee_loan_id' => $loan->id,
                'installment_no' => $i,
                'due_date' => $firstDueDate->addMonthsNoOverflow($i - 1)->toDateString(),
                'amount' => $amountForInstallment,
                'paid_amount' => 0,
                'status' => 'pending',
            ]);
        }
    }

    /**
     * Settle due loan installments during payroll finalization and auto-close loans if complete.
     */
    private function settleLoanInstallments(PayrollRun $run, PayrollItem $item): void
    {
        if ($run->run_type === 'adjustment' || (float) ($item->loan_deduction ?? 0) <= 0) {
            return;
        }

        $installments = LoanInstallment::query()
            ->with('loan')
            ->whereHas('loan', fn ($q) => $q->where('employee_id', $item->employee_id)->where('status', 'active'))
            ->whereBetween('due_date', [$run->period_start, $run->period_end])
            ->where('status', 'pending')
            ->lockForUpdate()
            ->get();

        foreach ($installments as $installment) {
            $installment->update([
                'paid_amount' => $installment->amount,
                'paid_date' => $run->pay_date ?: $run->period_end,
                'payroll_item_id' => $item->id,
                'status' => 'paid',
            ]);

            // Auto-close loan if all installments are fully settled
            $loan = $installment->loan;
            if ($loan && $loan->installments()->where('status', '!=', 'paid')->doesntExist()) {
                $loan->update(['status' => 'closed']);
            }
        }
    }

    /**
     * Compute statutory employee and employer provident fund (pension) contributions.
     *
     * @return array{employee: float, employer: float}
     */
    private function calculateProvidentFund(
        int $employeeId,
        float $basicSalary,
        $assignment,
        CarbonImmutable $periodEnd,
        ?EmployeeProvidentFund $preloadedFund = null,
        bool $hasPreloadedFund = false
    ): array
    {
        $fund = $hasPreloadedFund
            ? $preloadedFund
            : EmployeeProvidentFund::query()
                ->where('employee_id', $employeeId)
                ->where(function ($query) use ($periodEnd) {
                    $query->whereNull('effective_from')->orWhere('effective_from', '<=', $periodEnd->toDateString());
                })
                ->first();

        $fallback = (float) ($assignment->provident_fund_percent ?? 0);
        $empPercent = (float) ($fund?->employee_contribution_percent ?? $fallback);
        $emprPercent = (float) ($fund?->employer_contribution_percent ?? $fallback);

        return [
            'employee' => round(($basicSalary * $empPercent) / 100, 2),
            'employer' => round(($basicSalary * $emprPercent) / 100, 2),
        ];
    }

    private function recordProvidentFundContribution(PayrollRun $run, PayrollItem $item, int $processedBy): void
    {
        $empContrib = (float) $item->provident_fund_deduction;
        $emprContrib = (float) $item->employer_pf_contribution;

        if ($empContrib <= 0 && $emprContrib <= 0) {
            return;
        }

        $refNo = "PF-{$run->id}-{$item->employee_id}";
        $opening = (float) EmployeeProvidentFund::query()->where('employee_id', $item->employee_id)->value('opening_balance');

        $priorTotals = ProvidentFundTransaction::query()
            ->where('employee_id', $item->employee_id)
            ->where('transaction_date', '<=', $run->period_end)
            ->where('reference_no', '!=', $refNo)
            ->selectRaw('COALESCE(SUM(employee_contribution + employer_contribution + adjustment_amount - withdrawal_amount), 0) as total')
            ->value('total');

        $balanceAfter = round($opening + (float) $priorTotals + $empContrib + $emprContrib, 2);

        ProvidentFundTransaction::query()->updateOrCreate(
            [
                'payroll_run_id' => $run->id,
                'employee_id' => $item->employee_id,
                'reference_no' => $refNo,
            ],
            [
                'transaction_date' => $run->period_end,
                'transaction_type' => 'contribution',
                'employee_contribution' => $empContrib,
                'employer_contribution' => $emprContrib,
                'balance_after' => $balanceAfter,
                'reason' => "Automated payroll contribution for period {$run->period_label}",
                'recorded_by' => $processedBy,
            ]
        );
    }

    private function attachActiveDeductions(
        PayrollItem $item,
        int $employeeId,
        CarbonImmutable $start,
        CarbonImmutable $end,
        float $basicSalary,
        string $payFrequency,
        ?iterable $preloaded = null
    ): float
    {
        $deductions = $preloaded ?? EmployeeDeduction::query()
            ->where('employee_id', $employeeId)
            ->where('is_active', true)
            ->where('effective_from', '<=', $end->toDateString())
            ->where(function ($query) use ($start) {
                $query->whereNull('effective_to')->orWhere('effective_to', '>=', $start->toDateString());
            })
            ->where(function ($query) use ($payFrequency, $start, $end) {
                $query->where('frequency', $payFrequency)
                    ->orWhere(function ($q2) use ($start, $end) {
                        $q2->where('frequency', 'one_time')
                            ->whereBetween('effective_from', [$start->toDateString(), $end->toDateString()]);
                    });
            })
            ->get();

        $total = 0.0;
        foreach ($deductions as $deduction) {
            $amount = $deduction->calculation_type === 'percent'
                ? round(($basicSalary * (float) $deduction->amount) / 100, 2)
                : (float) $deduction->amount;

            $total += $amount;
            PayrollItemDeduction::query()->create([
                'payroll_item_id' => $item->id,
                'employee_deduction_id' => $deduction->id,
                'deduction_type' => $deduction->deduction_type,
                'amount' => $amount,
                'reason' => $deduction->reason,
                'comments' => $deduction->comments,
            ]);
        }

        return $total;
    }

    /**
     * Compute monthly attendance days, work hours, approved leave days, and approved overtime summary
     * for active employees across a pay period (ported from SalePro PayrollController::generateCards).
     *
     * @return array<int, array<string, mixed>>
     */
    public function getMonthlySummary(
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        ?int $employeeId = null,
        ?string $entityId = null,
        ?int $departmentId = null
    ): array {
        $query = $this->eligibleEmployeesQuery($periodStart, $periodEnd)
            ->with(['department:id,name', 'entity:id,name,short_code,country_code,currency,tax_rule_set_code', 'shift:id,name,start_time,end_time']);

        if ($employeeId !== null) {
            $query->where('id', $employeeId);
        }
        if (! empty($entityId)) {
            $entityMatches = Entity::matchingEntityIds($entityId);
            if ($entityMatches !== []) {
                $query->whereIn('entity_id', $entityMatches);
            } else {
                $query->where('entity_id', $entityId);
            }
        }
        if ($departmentId !== null) {
            $query->where('department_id', $departmentId);
        }

        $employees = $query->orderBy('full_name')->get();
        if ($employees->isEmpty()) {
            return [];
        }

        $employeeIds = $employees->pluck('id')->map(fn ($id) => (int) $id)->all();
        $statsByEmp = $this->computeAttendanceAndLeaveStats($employeeIds, $periodStart, $periodEnd);
        $overtimeRecordsByEmp = Overtime::query()
            ->whereIn('employee_id', $employeeIds)
            ->where('status', 'approved')
            ->whereBetween('date', [$periodStart->toDateString(), $periodEnd->toDateString()])
            ->get()
            ->groupBy('employee_id');

        $assignmentsByEmp = EmployeeSalaryTemplate::query()
            ->whereIn('employee_id', $employeeIds)
            ->orderByDesc('effective_from')
            ->get()
            ->groupBy('employee_id');

        $fundsByEmp = EmployeeProvidentFund::query()
            ->whereIn('employee_id', $employeeIds)
            ->where(fn ($q) => $q->whereNull('effective_from')->orWhere('effective_from', '<=', $periodEnd->toDateString()))
            ->orderByDesc('effective_from')
            ->get()
            ->groupBy('employee_id');

        $prorationsByEmp = EmployeeProrationRecord::query()
            ->whereIn('employee_id', $employeeIds)
            ->where('period_start', '<=', $periodEnd->toDateString())
            ->where('period_end', '>=', $periodStart->toDateString())
            ->orderByDesc('id')
            ->get()
            ->groupBy('employee_id');

        $penaltyRules = AttendancePenaltyRule::query()->where('is_active', true)->get();

        return $employees->map(function (Employee $emp) use ($statsByEmp, $overtimeRecordsByEmp, $assignmentsByEmp, $fundsByEmp, $prorationsByEmp, $penaltyRules, $periodStart, $periodEnd) {
            $empCurrency = PayrollTaxRuleService::resolveEmployeeCurrency($emp);
            $empAssignments = $assignmentsByEmp[$emp->id] ?? collect();
            $periodEndStr = $periodEnd->toDateString();
            $assignment = $empAssignments->first(function (EmployeeSalaryTemplate $a) use ($periodEndStr) {
                $from = $a->effective_from?->toDateString();
                $to = $a->effective_to?->toDateString();

                return ($from === null || $from <= $periodEndStr) && ($to === null || $to >= $periodEndStr);
            });

            $hasSalaryStructure = $assignment !== null;
            $prorationRecord = ($prorationsByEmp[$emp->id] ?? collect())->first();
            $prorationFactor = $this->resolveProrationFactor($emp, $periodStart, $periodEnd, $prorationRecord);

            $otResolution = $this->resolvePeriodOvertime($overtimeRecordsByEmp[$emp->id] ?? collect(), $empCurrency);
            $otHours = $otResolution['hours'];
            $otAmount = $otResolution['amount'];
            $stat = $statsByEmp[$emp->id] ?? [
                'attendance_days' => 0,
                'work_duration_hours' => 0.0,
                'leave_days' => 0,
                'unpaid_leave_days' => 0,
                'late_days' => 0,
                'absent_days' => 0,
                'half_days' => 0,
            ];

            $basic = 0.0;
            $allowances = 0.0;
            $unpaidLeaveDeduction = 0.0;
            $payeTax = 0.0;
            $pensionEmployee = 0.0;
            $pensionEmployer = 0.0;
            $nhfDeduction = 0.0;
            $nsitfContribution = 0.0;
            $estimatedNet = 0.0;
            $taxRuleCode = null;

            if ($assignment !== null) {
                $calc = $this->calculateEmployeeSnapshot(
                    employee: $emp,
                    assignment: $assignment,
                    periodStart: $periodStart,
                    periodEnd: $periodEnd,
                    payFrequency: $assignment->pay_frequency ?: 'monthly',
                    currency: $empCurrency,
                    prorationFactor: $prorationFactor,
                    prorationRecord: $prorationRecord,
                    bonusTotal: 0.0,
                    overtimeAmount: $otAmount,
                    loanDeduction: 0.0,
                    fund: ($fundsByEmp[$emp->id] ?? collect())->first(),
                    activeDeductions: [],
                    periodStats: $stat,
                    penaltyRules: $penaltyRules,
                );
                /** @var PayslipSnapshot $snap */
                $snap = $calc['snapshot'];
                $basic = $calc['proratedBasic'];
                $allowances = $calc['proratedAllowances'];
                $unpaidLeaveDeduction = $calc['unpaidLeaveDeduction'];
                $payeTax = $calc['payeTax'];
                $pensionEmployee = (float) $snap->employeePension->toMajorString();
                $pensionEmployer = (float) $snap->employerPension->toMajorString();
                $nhfDeduction = $calc['nhfDeduction'];
                $nsitfContribution = (float) $snap->employerNsitf->toMajorString();
                $estimatedNet = (float) $snap->netPay->toMajorString();
                $taxRuleCode = $snap->taxRuleCode;
            }

            return [
                'employeeId' => (string) $emp->id,
                'staffId' => $emp->staff_id,
                'employeeName' => $emp->full_name,
                'departmentName' => $emp->department?->name ?? '',
                'entityName' => $emp->entity?->name ?? '',
                'shiftName' => $emp->shift?->name,
                'currency' => $empCurrency,
                'taxRuleCode' => $taxRuleCode,
                'hasSalaryStructure' => $hasSalaryStructure,
                'prorationFactor' => $prorationFactor,
                'basicSalary' => $basic,
                'allowanceTotal' => $allowances,
                'overtimeHours' => $otHours,
                'overtimeAmount' => $otAmount,
                'foreignOvertimePendingFx' => $otResolution['unconverted'],
                'attendanceDays' => (int) $stat['attendance_days'],
                'workDurationHours' => round((float) $stat['work_duration_hours'], 2),
                'leaveDays' => (int) $stat['leave_days'],
                'unpaidLeaveDays' => (int) ($stat['unpaid_leave_days'] ?? 0),
                'unpaidLeaveDeduction' => $unpaidLeaveDeduction,
                'payeTax' => $payeTax,
                'pensionEmployee' => $pensionEmployee,
                'pensionEmployer' => $pensionEmployer,
                'nhfDeduction' => $nhfDeduction,
                'nsitfContribution' => $nsitfContribution,
                'totalStatutoryDeductions' => round($payeTax + $pensionEmployee + $nhfDeduction, 2),
                'estimatedGross' => max(0, round($basic + $allowances + $otAmount - $unpaidLeaveDeduction, 2)),
                'estimatedNet' => $estimatedNet,
            ];
        })->values()->all();
    }

    private function resolveProrationFactor(
        Employee $employee,
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        ?EmployeeProrationRecord $prorationRecord = null
    ): float {
        if ($prorationRecord && (float) $prorationRecord->proration_factor > 0 && (float) $prorationRecord->proration_factor < 1.0) {
            return (float) $prorationRecord->proration_factor;
        }

        $calendarDays = max(1, (int) $periodStart->diffInDays($periodEnd) + 1);
        $effectiveStart = $periodStart;
        $effectiveEnd = $periodEnd;

        $joinValue = $employee->employment_date ?? $employee->hire_date;
        if ($joinValue !== null) {
            $hireDate = CarbonImmutable::parse($joinValue);
            if ($hireDate->greaterThan($effectiveStart) && $hireDate->lessThanOrEqualTo($effectiveEnd)) {
                $effectiveStart = $hireDate;
            }
        }

        $exitValue = $employee->termination_date ?? null;
        if ($exitValue !== null) {
            $exitDate = CarbonImmutable::parse($exitValue);
            if ($exitDate->greaterThanOrEqualTo($effectiveStart) && $exitDate->lessThan($effectiveEnd)) {
                $effectiveEnd = $exitDate;
            }
        }

        if ($effectiveStart->greaterThan($periodStart) || $effectiveEnd->lessThan($periodEnd)) {
            $eligibleDays = max(1, (int) $effectiveStart->diffInDays($effectiveEnd) + 1);

            return round($eligibleDays / $calendarDays, 6);
        }

        return 1.0;
    }

    /**
     * @param  array<int, int>  $employeeIds
     * @return array<int, array{attendance_days: int, work_duration_hours: float, leave_days: int, unpaid_leave_days: int, late_days: int, absent_days: int, half_days: int}>
     */
    private function computeAttendanceAndLeaveStats(array $employeeIds, CarbonImmutable $periodStart, CarbonImmutable $periodEnd): array
    {
        if ($employeeIds === []) {
            return [];
        }

        $startStr = $periodStart->toDateString();
        $endStr = $periodEnd->toDateString();

        $attendanceRows = AttendanceRecord::query()
            ->whereIn('employee_id', $employeeIds)
            ->whereBetween('date', [$startStr, $endStr])
            ->get(['employee_id', 'date', 'clock_in_time', 'clock_out_time', 'duration_hours', 'status']);

        $datesByEmp = [];
        $hoursByEmp = [];
        $lateByEmp = [];
        $absentByEmp = [];
        $halfDaysByEmp = [];
        foreach ($attendanceRows as $row) {
            $empId = (int) $row->employee_id;
            $dateStr = $row->date?->format('Y-m-d') ?? '';
            $statusLower = strtolower((string) ($row->status ?? ''));
            if ($statusLower === 'absent') {
                $absentByEmp[$empId] = ($absentByEmp[$empId] ?? 0) + 1;
                continue;
            }
            if ($dateStr !== '' && $statusLower !== 'on leave') {
                $datesByEmp[$empId][$dateStr] = true;
            }
            if ($statusLower === 'late') {
                $lateByEmp[$empId] = ($lateByEmp[$empId] ?? 0) + 1;
            } elseif ($statusLower === 'half-day' || $statusLower === 'half day') {
                $halfDaysByEmp[$empId] = ($halfDaysByEmp[$empId] ?? 0) + 1;
            }
            if ($row->duration_hours !== null) {
                $hoursByEmp[$empId] = ($hoursByEmp[$empId] ?? 0.0) + (float) $row->duration_hours;
            } elseif ($row->clock_in_time !== null && $row->clock_out_time !== null) {
                $hoursByEmp[$empId] = ($hoursByEmp[$empId] ?? 0.0) + round($row->clock_in_time->diffInSeconds($row->clock_out_time) / 3600, 2);
            }
        }

        $unpaidCategoryNames = LeaveCategory::query()
            ->where('is_paid', false)
            ->pluck('name')
            ->map(fn ($name) => strtolower(trim((string) $name)))
            ->all();

        $leaves = LeaveRequest::query()
            ->whereIn('employee_id', $employeeIds)
            ->where('status', 'Approved')
            ->where(function ($q) use ($startStr, $endStr) {
                $q->whereBetween('start_date', [$startStr, $endStr])
                    ->orWhereBetween('end_date', [$startStr, $endStr])
                    ->orWhere(function ($q2) use ($startStr, $endStr) {
                        $q2->where('start_date', '<', $startStr)
                            ->where('end_date', '>', $endStr);
                    });
            })
            ->get(['employee_id', 'leave_type', 'start_date', 'end_date']);

        $employeesById = Employee::query()->with('entity')->whereIn('id', $employeeIds)->get()->keyBy('id');

        $leaveDatesByEmp = [];
        $unpaidLeaveDatesByEmp = [];
        foreach ($leaves as $leave) {
            $empId = (int) $leave->employee_id;
            $empModel = $employeesById->get($empId);
            $countryCode = $this->workingDays->resolveCountryCode($empModel, $empModel?->entity);
            $typeLower = strtolower(trim((string) ($leave->leave_type ?? '')));
            $isUnpaid = in_array($typeLower, $unpaidCategoryNames, true) || str_contains($typeLower, 'unpaid');
            $cur = $leave->start_date->greaterThan($periodStart) ? CarbonImmutable::parse($leave->start_date) : $periodStart;
            $end = $leave->end_date->lessThan($periodEnd) ? CarbonImmutable::parse($leave->end_date) : $periodEnd;

            // LVE-01: Use shared WorkingDayCalculator for consistent unpaid-leave working days across entities/countries
            $workingDatesInLeave = array_flip(
                $this->workingDays->workingDates($cur->toDateString(), $end->toDateString(), $empModel?->entity, $countryCode)
            );
            while ($cur->lte($end)) {
                $dStr = $cur->toDateString();
                if (! isset($datesByEmp[$empId][$dStr])) {
                    $leaveDatesByEmp[$empId][$dStr] = true;
                    if ($isUnpaid && isset($workingDatesInLeave[$dStr])) {
                        $unpaidLeaveDatesByEmp[$empId][$dStr] = true;
                    }
                }
                $cur = $cur->addDay();
            }
        }

        $result = [];
        foreach ($employeeIds as $id) {
            $result[$id] = [
                'attendance_days' => isset($datesByEmp[$id]) ? count($datesByEmp[$id]) : 0,
                'work_duration_hours' => round((float) ($hoursByEmp[$id] ?? 0.0), 2),
                'leave_days' => isset($leaveDatesByEmp[$id]) ? count($leaveDatesByEmp[$id]) : 0,
                'unpaid_leave_days' => isset($unpaidLeaveDatesByEmp[$id]) ? count($unpaidLeaveDatesByEmp[$id]) : 0,
                'late_days' => (int) ($lateByEmp[$id] ?? 0),
                'absent_days' => (int) ($absentByEmp[$id] ?? 0),
                'half_days' => (int) ($halfDaysByEmp[$id] ?? 0),
            ];
        }

        return $result;
    }

    /**
     * Pure computation of attendance penalty rules, unpaid leave deductions, and half-day deductions
     * (used identically by PayrollCalculator run generation and Monthly Preview).
     *
     * @param  array<string, mixed>  $periodStats
     * @param  iterable<int, AttendancePenaltyRule>  $penaltyRules
     * @return array{total: float, unpaidLeaveDeduction: float, lines: list<array<string, mixed>>}
     */
    private function computeAttendancePenaltiesAndUnpaidLeave(
        Employee $employee,
        float $basicSalary,
        float $allowanceTotal,
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        array $periodStats,
        iterable $penaltyRules
    ): array {
        $employee->loadMissing('entity');
        $countryCode = $this->workingDays->resolveCountryCode($employee, $employee->entity);
        $workingDays = max(1, $this->workingDays->countWorkingDays(
            $periodStart->toDateString(),
            $periodEnd->toDateString(),
            $employee->entity,
            $countryCode
        ));

        $dailyBaseRate = ($basicSalary + $allowanceTotal) / $workingDays;
        $dailyBasicRate = $basicSalary / $workingDays;
        $totalPenalty = 0.0;
        $unpaidLeaveDeduction = 0.0;
        $handledUnpaidLeaveByRule = false;
        $lines = [];

        foreach ($penaltyRules as $rule) {
            if (! $rule->is_active) {
                continue;
            }
            if ($rule->entity_id !== null && ! Entity::sameEntity((string) $rule->entity_id, (string) $employee->entity_id)) {
                continue;
            }

            $incidents = match ($rule->penalty_type) {
                'lateness' => (int) ($periodStats['late_days'] ?? 0),
                'unapproved_absence' => (int) ($periodStats['absent_days'] ?? 0),
                'unpaid_leave' => (int) ($periodStats['unpaid_leave_days'] ?? 0),
                default => 0,
            };

            if ($incidents <= 0) {
                continue;
            }

            if ($rule->max_incidents_per_period !== null) {
                $incidents = min($incidents, (int) $rule->max_incidents_per_period);
            }

            $rateBase = $rule->apply_to_gross ? $dailyBaseRate : $dailyBasicRate;
            $amount = 0.0;
            if ($rule->calculation_method === 'fixed_per_incident') {
                $amount = round($incidents * (float) ($rule->amount_per_incident ?? 0), 2);
            } elseif ($rule->calculation_method === 'percentage_of_daily_rate') {
                $amount = round($incidents * $rateBase * ((float) ($rule->percentage_of_daily_rate ?? 0) / 100), 2);
            } elseif ($rule->calculation_method === 'tiered') {
                $tiers = is_array($rule->tiered_rules) ? $rule->tiered_rules : [];
                usort($tiers, fn ($a, $b) => ((int) ($b['threshold_minutes'] ?? 0)) <=> ((int) ($a['threshold_minutes'] ?? 0)));
                $graceMinutes = (int) ($rule->grace_period_minutes ?? 0);
                $matchedTier = null;
                foreach ($tiers as $tier) {
                    if ((int) ($tier['threshold_minutes'] ?? 0) <= max($graceMinutes, 1)) {
                        $matchedTier = $tier;
                        break;
                    }
                }
                $matchedTier ??= end($tiers) ?: null;
                $tierAmount = $matchedTier !== null
                    ? (float) ($matchedTier['amount'] ?? 0)
                    : (float) ($rule->amount_per_incident ?? 0);
                $amount = round($incidents * $tierAmount, 2);
            } else {
                $amount = round($incidents * (float) ($rule->amount_per_incident ?? 0), 2);
            }

            if ($amount <= 0) {
                continue;
            }

            if ($rule->penalty_type === 'unpaid_leave') {
                $handledUnpaidLeaveByRule = true;
                $unpaidLeaveDeduction += $amount;
            }

            $totalPenalty += $amount;
            $lines[] = [
                'employee_deduction_id' => null,
                'deduction_type' => $rule->penalty_type,
                'amount' => $amount,
                'reason' => "{$rule->name} ({$incidents} incident(s))",
                'comments' => null,
            ];
        }

        $unpaidLeaveDays = (int) ($periodStats['unpaid_leave_days'] ?? 0);
        if (! $handledUnpaidLeaveByRule && $unpaidLeaveDays > 0) {
            $unpaidAmount = round($unpaidLeaveDays * $dailyBaseRate, 2);
            if ($unpaidAmount > 0) {
                $totalPenalty += $unpaidAmount;
                $unpaidLeaveDeduction += $unpaidAmount;
                $lines[] = [
                    'employee_deduction_id' => null,
                    'deduction_type' => 'unpaid_leave',
                    'amount' => $unpaidAmount,
                    'reason' => "Unpaid leave deduction ({$unpaidLeaveDays} working day(s))",
                    'comments' => null,
                ];
            }
        }

        $halfDays = (int) ($periodStats['half_days'] ?? 0);
        if ($halfDays > 0) {
            $halfDayDeduction = round($halfDays * 0.5 * $dailyBaseRate, 2);
            if ($halfDayDeduction > 0) {
                $totalPenalty += $halfDayDeduction;
                $lines[] = [
                    'employee_deduction_id' => null,
                    'deduction_type' => 'other',
                    'amount' => $halfDayDeduction,
                    'reason' => "Half-day attendance deduction ({$halfDays} day(s))",
                    'comments' => null,
                ];
            }
        }

        return [
            'total' => round($totalPenalty, 2),
            'unpaidLeaveDeduction' => round($unpaidLeaveDeduction, 2),
            'lines' => $lines,
        ];
    }

    public function refreshRunTotals(PayrollRun $run): void
    {
        $run->update([
            'gross_total' => PayrollItem::query()
                ->where('payroll_run_id', $run->id)
                ->selectRaw('COALESCE(SUM(CASE WHEN total_gross_with_leave > 0 THEN total_gross_with_leave ELSE basic_salary + allowance_total + leave_allowance + bonus_total + overtime_amount END), 0) as total')
                ->value('total'),
            'deduction_total' => $run->items()->sum('total_deduction'),
            'net_total' => $run->items()->sum('net_payable'),
        ]);
    }
}
