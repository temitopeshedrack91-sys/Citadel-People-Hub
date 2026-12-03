<?php

namespace App\Services;

use App\Models\AttendancePenaltyRule;
use App\Models\AttendanceRecord;
use App\Models\Bonus;
use App\Models\Employee;
use App\Models\EmployeeDeduction;
use App\Models\EmployeeLoan;
use App\Models\EmployeeProrationRecord;
use App\Models\EmployeeProvidentFund;
use App\Models\EmployeeSalaryTemplate;
use App\Models\LeaveCategory;
use App\Models\LeaveRequest;
use App\Models\LoanInstallment;
use App\Models\Overtime;
use App\Models\PayrollItem;
use App\Models\PayrollItemDeduction;
use App\Models\PayrollRun;
use App\Models\ProvidentFundTransaction;
use App\Models\SalaryTemplate;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;
use RuntimeException;

/**
 * Payroll Service
 *
 * Core computation engine and ledger orchestration for Citadel People Hub payroll.
 * Handles salary structure definitions, effective-dated employee compensation
 * assignments, automated amortized loan schedules, statutory deductions (PAYE tax,
 * pension / provident fund), and idempotent draft payroll run generation and finalization.
 */
class PayrollService
{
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

        $workingDays = 0;
        $cursor = $periodStart;
        while ($cursor->lte($periodEnd)) {
            if (! $cursor->isWeekend()) {
                $workingDays++;
            }
            $cursor = $cursor->addDay();
        }
        $workingDays = max(1, $workingDays);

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
        return DB::transaction(function () use ($payload) {
            $periodStart = CarbonImmutable::parse($payload['period_start']);
            $periodEnd = CarbonImmutable::parse($payload['period_end']);
            $payFrequency = $payload['pay_frequency'] ?? 'monthly';

            $run = PayrollRun::query()
                ->where('pay_frequency', $payFrequency)
                ->where('period_start', $periodStart->toDateString())
                ->where('period_end', $periodEnd->toDateString())
                ->lockForUpdate()
                ->first();

            if ($run && $run->status !== 'draft') {
                throw new RuntimeException('This payroll period has already been finalized. Please create a new period.');
            }

            if (! $run) {
                $run = PayrollRun::query()->create([
                    'pay_frequency' => $payFrequency,
                    'period_start' => $periodStart->toDateString(),
                    'period_end' => $periodEnd->toDateString(),
                ]);
            }

            // Clear draft artifacts before regeneration
            ProvidentFundTransaction::query()->where('payroll_run_id', $run->id)->delete();
            $run->items()->delete();

            $run->update([
                'payroll_year' => $periodStart->year,
                'payroll_month' => $periodStart->month,
                'payroll_week' => $payload['payroll_week'] ?? null,
                'period_label' => $payload['period_label'] ?: $periodStart->format('M Y'),
                'pay_date' => ! empty($payload['pay_date']) ? $payload['pay_date'] : null,
                'status' => 'draft',
                'gross_total' => 0,
                'deduction_total' => 0,
                'net_total' => 0,
                'processed_by' => null,
                'processed_at' => null,
            ]);

            $query = Employee::query()->whereIn('status', ['Active', 'Confirmed', 'Probation', 'On Leave']);
            if (! empty($payload['employee_id'])) {
                $query->where('id', (int) $payload['employee_id']);
            }
            if (! empty($payload['entity_id'])) {
                $normalizedEntity = \App\Models\Entity::normalizeEntityId($payload['entity_id']) ?? $payload['entity_id'];
                $query->where('entity_id', $normalizedEntity);
            }
            if (! empty($payload['department_id'])) {
                $normalizedDept = \App\Models\Department::normalizeDepartmentId($payload['department_id']) ?? $payload['department_id'];
                $query->where('department_id', $normalizedDept);
            }

            $employees = $query->get();
            if ($employees->isEmpty()) {
                throw new RuntimeException('No active employees found matching the payroll scope.');
            }

            $employeeIds = $employees->pluck('id')->map(fn ($id) => (int) $id)->all();
            $defaultTemplate = SalaryTemplate::query()->where('is_active', true)->first();

            $allAssignments = EmployeeSalaryTemplate::query()
                ->whereIn('employee_id', $employeeIds)
                ->orderByDesc('effective_from')
                ->get()
                ->groupBy('employee_id');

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

            $overtimeRows = Overtime::query()
                ->whereIn('employee_id', $employeeIds)
                ->where('status', 'approved')
                ->where(function ($q) {
                    $q->whereNull('currency')->orWhereRaw("UPPER(currency) = 'NGN'");
                })
                ->whereBetween('date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->selectRaw('employee_id, COALESCE(SUM(hours), 0) as hours_total, COALESCE(SUM(amount), 0) as amount_total')
                ->groupBy('employee_id')
                ->get()
                ->keyBy('employee_id');

            $attendanceStatsByEmployee = $this->computeAttendanceAndLeaveStats($employeeIds, $periodStart, $periodEnd);
            $penaltyRules = AttendancePenaltyRule::query()->where('is_active', true)->get();
            $prorationsByEmployee = EmployeeProrationRecord::query()
                ->whereIn('employee_id', $employeeIds)
                ->where('period_start', '<=', $periodEnd->toDateString())
                ->where('period_end', '>=', $periodStart->toDateString())
                ->orderByDesc('id')
                ->get()
                ->groupBy('employee_id');

            $preloaded = [
                'defaultTemplate' => $defaultTemplate,
                'assignments' => $allAssignments,
                'providentFunds' => $providentFundsByEmployee,
                'deductions' => $deductionsByEmployee,
                'bonuses' => $bonusTotalsByEmployee,
                'loans' => $loanDeductionsByEmployee,
                'overtimes' => $overtimeRows,
                'attendanceStats' => $attendanceStatsByEmployee,
                'penaltyRules' => $penaltyRules,
                'prorations' => $prorationsByEmployee,
            ];

            foreach ($employees as $employee) {
                $this->createPayrollItem($run, $employee, $periodStart, $periodEnd, $preloaded);
            }

            $this->refreshRunTotals($run);

            return $run->refresh()->load('items.employee');
        });
    }

    /**
     * Finalize payroll run: executes loan deductions, posts provident fund balances, and locks run.
     *
     * Transitions status from 'draft' to 'processed'. Marks pending loan installments
     * as paid and posts permanent provident fund ledger contribution records.
     *
     * @param  PayrollRun  $run  The draft payroll run to lock and finalize.
     * @param  int  $processedBy  ID of the authorized administrator executing finalization.
     * @return PayrollRun The finalized payroll run.
     *
     * @throws RuntimeException If the run is not in 'draft' status or contains zero payslip items.
     */
    public function finalizePayrollRun(PayrollRun $run, int $processedBy): PayrollRun
    {
        return DB::transaction(function () use ($run, $processedBy) {
            $lockedRun = PayrollRun::query()->lockForUpdate()->with('items')->findOrFail($run->id);

            if ($lockedRun->status !== 'draft') {
                throw new RuntimeException('Only draft payroll runs can be finalized.');
            }

            if ($lockedRun->items->isEmpty()) {
                throw new RuntimeException('Cannot finalize an empty payroll run with no payslips.');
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
     * Compute and create an individual payslip item for an employee within a run.
     */
    /**
     * @param  array<string, mixed>  $preloaded
     */
    private function createPayrollItem(PayrollRun $run, Employee $employee, CarbonImmutable $periodStart, CarbonImmutable $periodEnd, array $preloaded = []): PayrollItem
    {
        $empAssignments = $preloaded['assignments'][$employee->id] ?? null;
        if ($empAssignments !== null) {
            $periodEndStr = $periodEnd->toDateString();
            $assignment = $empAssignments->first(function (EmployeeSalaryTemplate $a) use ($periodEndStr) {
                $from = $a->effective_from?->toDateString();
                $to = $a->effective_to?->toDateString();

                return ($from === null || $from <= $periodEndStr) && ($to === null || $to >= $periodEndStr);
            }) ?? $empAssignments->first();
        } else {
            $assignment = $this->activeSalaryAssignment($employee->id, $periodEnd);
            if (! $assignment) {
                $assignment = EmployeeSalaryTemplate::query()->where('employee_id', $employee->id)->latest('effective_from')->first();
            }
        }
        if (! $assignment) {
            $defaultTmpl = array_key_exists('defaultTemplate', $preloaded)
                ? $preloaded['defaultTemplate']
                : SalaryTemplate::query()->where('is_active', true)->first();
            if ($defaultTmpl) {
                $assignment = new EmployeeSalaryTemplate([
                    'employee_id' => $employee->id,
                    'salary_template_id' => $defaultTmpl->id,
                    'pay_frequency' => $defaultTmpl->pay_frequency ?? 'monthly',
                    'basic_salary' => $defaultTmpl->basic_salary,
                    'house_rent' => $defaultTmpl->house_rent ?? 0,
                    'medical_allowance' => $defaultTmpl->medical_allowance ?? 0,
                    'conveyance_allowance' => $defaultTmpl->conveyance_allowance ?? 0,
                    'other_allowance' => $defaultTmpl->other_allowance ?? 0,
                    'provident_fund_percent' => $defaultTmpl->provident_fund_percent ?? 0,
                    'tax_percent' => $defaultTmpl->tax_percent ?? 0,
                    'effective_from' => $periodStart->toDateString(),
                ]);
            }
        }
        if (! $assignment) {
            throw new RuntimeException("No active salary structure found for {$employee->full_name} ({$employee->staff_id}) for period {$periodStart->toDateString()} to {$periodEnd->toDateString()}.");
        }

        $fullBasicSalary = (float) $assignment->basic_salary;
        $fullAllowanceTotal = (float) (
            ($assignment->house_rent ?? 0) +
            ($assignment->medical_allowance ?? 0) +
            ($assignment->conveyance_allowance ?? 0) +
            ($assignment->other_allowance ?? 0)
        );

        $basicSalary = $fullBasicSalary;
        $allowanceTotal = $fullAllowanceTotal;

        // Apply configured EmployeeProrationRecord or mid-period hire/exit proration
        $prorationRecord = ($preloaded['prorations'][$employee->id] ?? collect())->first();
        $prorationFactor = 1.0;
        if ($prorationRecord && (float) $prorationRecord->proration_factor > 0 && (float) $prorationRecord->proration_factor < 1.0) {
            $prorationFactor = (float) $prorationRecord->proration_factor;
        } else {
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
                $prorationFactor = round($eligibleDays / $calendarDays, 6);
            }
        }
        if ($prorationFactor < 1.0) {
            $basicSalary = round($fullBasicSalary * $prorationFactor, 2);
            $allowanceTotal = round($fullAllowanceTotal * $prorationFactor, 2);
        }

        $bonusTotal = array_key_exists('bonuses', $preloaded)
            ? (float) ($preloaded['bonuses'][$employee->id] ?? 0)
            : (float) Bonus::query()
                ->where('employee_id', $employee->id)
                ->whereBetween('bonus_date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->sum('amount');

        $loanDeduction = array_key_exists('loans', $preloaded)
            ? (float) ($preloaded['loans'][$employee->id] ?? 0)
            : (float) LoanInstallment::query()
                ->whereHas('loan', fn ($q) => $q->where('employee_id', $employee->id)->where('status', 'active'))
                ->whereBetween('due_date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->where('status', 'pending')
                ->sum('amount');

        $hasPreloadedFunds = array_key_exists('providentFunds', $preloaded);
        $fund = $hasPreloadedFunds
            ? ($preloaded['providentFunds'][$employee->id] ?? collect())->first()
            : null;
        $pf = $this->calculateProvidentFund($employee->id, $basicSalary, $assignment, $periodEnd, $fund, $hasPreloadedFunds);
        $pfDeduction = $pf['employee'];
        $pfEmployer = $pf['employer'];

        $taxPercent = (float) ($assignment->tax_percent ?? 0);
        $taxDeduction = round(($basicSalary * $taxPercent) / 100, 2);

        $overtimeRow = $preloaded['overtimes'][$employee->id] ?? null;
        if ($overtimeRow !== null) {
            $overtimeHours = round((float) ($overtimeRow->hours_total ?? 0), 2);
            $overtimeAmount = round((float) ($overtimeRow->amount_total ?? 0), 2);
        } else {
            $otAgg = Overtime::query()
                ->where('employee_id', $employee->id)
                ->where('status', 'approved')
                ->where(function ($q) {
                    $q->whereNull('currency')->orWhereRaw("UPPER(currency) = 'NGN'");
                })
                ->whereBetween('date', [$periodStart->toDateString(), $periodEnd->toDateString()])
                ->selectRaw('COALESCE(SUM(hours), 0) as hours_total, COALESCE(SUM(amount), 0) as amount_total')
                ->first();
            $overtimeHours = round((float) ($otAgg->hours_total ?? 0), 2);
            $overtimeAmount = round((float) ($otAgg->amount_total ?? 0), 2);
        }

        $periodStats = $preloaded['attendanceStats'][$employee->id]
            ?? ($this->computeAttendanceAndLeaveStats([$employee->id], $periodStart, $periodEnd)[$employee->id] ?? [
                'attendance_days' => 0,
                'work_duration_hours' => 0.0,
                'leave_days' => 0,
            ]);

        $item = PayrollItem::query()->create([
            'payroll_run_id' => $run->id,
            'employee_id' => $employee->id,
            'pay_frequency' => $run->pay_frequency,
            'basic_salary' => $basicSalary,
            'allowance_total' => $allowanceTotal,
            'bonus_total' => $bonusTotal,
            'overtime_hours' => $overtimeHours,
            'overtime_amount' => $overtimeAmount,
            'attendance_days' => (int) ($periodStats['attendance_days'] ?? 0),
            'work_duration_hours' => round((float) ($periodStats['work_duration_hours'] ?? 0), 2),
            'leave_days' => (int) ($periodStats['leave_days'] ?? 0),
            'loan_deduction' => $loanDeduction,
            'provident_fund_deduction' => $pfDeduction,
            'employer_pf_contribution' => $pfEmployer,
            'tax_deduction' => $taxDeduction,
            'payment_status' => 'pending',
        ]);

        $gross = $basicSalary + $allowanceTotal + $bonusTotal + $overtimeAmount;
        $preloadedDeductions = array_key_exists('deductions', $preloaded)
            ? ($preloaded['deductions'][$employee->id] ?? collect())
            : null;
        $otherDeduction = $this->attachActiveDeductions(
            $item,
            $employee->id,
            $periodStart,
            $periodEnd,
            $basicSalary,
            $run->pay_frequency,
            $preloadedDeductions
        );

        // Apply active AttendancePenaltyRules & unpaid leave deductions
        $penaltyRules = $preloaded['penaltyRules'] ?? AttendancePenaltyRule::query()->where('is_active', true)->get();
        $penaltyTotal = $this->applyAttendancePenaltiesAndUnpaidLeave(
            $item,
            $employee,
            $basicSalary,
            $allowanceTotal,
            $periodStart,
            $periodEnd,
            $periodStats,
            $penaltyRules
        );
        $otherDeduction = round($otherDeduction + $penaltyTotal, 2);

        $totalDeduction = round($loanDeduction + $otherDeduction + $pfDeduction + $taxDeduction, 2);

        $item->update([
            'other_deduction' => $otherDeduction,
            'total_deduction' => $totalDeduction,
            'net_payable' => max(0, round($gross - $totalDeduction, 2)),
        ]);

        if ($prorationRecord) {
            $prorationRecord->update([
                'payroll_item_id' => $item->id,
                'payroll_run_id' => $run->id,
            ]);
        }

        return $item->refresh();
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
        $installmentAmount = $this->calculateInstallmentAmount($payload);

        for ($i = 1; $i <= (int) $payload['installment_count']; $i++) {
            LoanInstallment::query()->create([
                'employee_loan_id' => $loan->id,
                'installment_no' => $i,
                'due_date' => $firstDueDate->addMonthsNoOverflow($i - 1)->toDateString(),
                'amount' => $installmentAmount,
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
        $query = Employee::query()
            ->whereIn('status', ['Active', 'Confirmed', 'Probation', 'On Leave'])
            ->with(['department:id,name', 'entity:id,name,short_code', 'shift:id,name,start_time,end_time']);

        if ($employeeId !== null) {
            $query->where('id', $employeeId);
        }
        if (! empty($entityId)) {
            $query->where('entity_id', \App\Models\Entity::normalizeEntityId($entityId) ?? $entityId);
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
        $overtimesByEmp = Overtime::query()
            ->whereIn('employee_id', $employeeIds)
            ->where('status', 'approved')
            ->where(function ($q) {
                $q->whereNull('currency')->orWhereRaw("UPPER(currency) = 'NGN'");
            })
            ->whereBetween('date', [$periodStart->toDateString(), $periodEnd->toDateString()])
            ->selectRaw('employee_id, COALESCE(SUM(hours), 0) as hours_total, COALESCE(SUM(amount), 0) as amount_total')
            ->groupBy('employee_id')
            ->get()
            ->keyBy('employee_id');

        $assignmentsByEmp = EmployeeSalaryTemplate::query()
            ->whereIn('employee_id', $employeeIds)
            ->orderByDesc('effective_from')
            ->get()
            ->groupBy('employee_id');

        $defaultTemplate = SalaryTemplate::query()->where('is_active', true)->first();

        return $employees->map(function (Employee $emp) use ($statsByEmp, $overtimesByEmp, $assignmentsByEmp, $defaultTemplate, $periodEnd) {
            $empAssignments = $assignmentsByEmp[$emp->id] ?? collect();
            $periodEndStr = $periodEnd->toDateString();
            $assignment = $empAssignments->first(function (EmployeeSalaryTemplate $a) use ($periodEndStr) {
                $from = $a->effective_from?->toDateString();
                $to = $a->effective_to?->toDateString();

                return ($from === null || $from <= $periodEndStr) && ($to === null || $to >= $periodEndStr);
            }) ?? $empAssignments->first();

            $basic = (float) ($assignment?->basic_salary ?? $defaultTemplate?->basic_salary ?? 0);
            $allowances = (float) (
                ($assignment?->house_rent ?? $defaultTemplate?->house_rent ?? 0) +
                ($assignment?->medical_allowance ?? $defaultTemplate?->medical_allowance ?? 0) +
                ($assignment?->conveyance_allowance ?? $defaultTemplate?->conveyance_allowance ?? 0) +
                ($assignment?->other_allowance ?? $defaultTemplate?->other_allowance ?? 0)
            );
            $ot = $overtimesByEmp[$emp->id] ?? null;
            $otHours = round((float) ($ot?->hours_total ?? 0), 2);
            $otAmount = round((float) ($ot?->amount_total ?? 0), 2);
            $stat = $statsByEmp[$emp->id] ?? ['attendance_days' => 0, 'work_duration_hours' => 0.0, 'leave_days' => 0];

            return [
                'employeeId' => (string) $emp->id,
                'staffId' => $emp->staff_id,
                'employeeName' => $emp->full_name,
                'departmentName' => $emp->department?->name ?? '',
                'entityName' => $emp->entity?->name ?? '',
                'shiftName' => $emp->shift?->name,
                'basicSalary' => $basic,
                'allowanceTotal' => $allowances,
                'overtimeHours' => $otHours,
                'overtimeAmount' => $otAmount,
                'attendanceDays' => (int) $stat['attendance_days'],
                'workDurationHours' => round((float) $stat['work_duration_hours'], 2),
                'leaveDays' => (int) $stat['leave_days'],
                'estimatedGross' => round($basic + $allowances + $otAmount, 2),
            ];
        })->values()->all();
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

        $leaveDatesByEmp = [];
        $unpaidLeaveDatesByEmp = [];
        foreach ($leaves as $leave) {
            $empId = (int) $leave->employee_id;
            $typeLower = strtolower(trim((string) ($leave->leave_type ?? '')));
            $isUnpaid = in_array($typeLower, $unpaidCategoryNames, true) || str_contains($typeLower, 'unpaid');
            $cur = $leave->start_date->greaterThan($periodStart) ? CarbonImmutable::parse($leave->start_date) : $periodStart;
            $end = $leave->end_date->lessThan($periodEnd) ? CarbonImmutable::parse($leave->end_date) : $periodEnd;
            while ($cur->lte($end)) {
                $dStr = $cur->toDateString();
                if (! isset($datesByEmp[$empId][$dStr])) {
                    $leaveDatesByEmp[$empId][$dStr] = true;
                    if ($isUnpaid && ! $cur->isWeekend()) {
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
     * @param  array<string, mixed>  $periodStats
     * @param  iterable<int, AttendancePenaltyRule>  $penaltyRules
     */
    private function applyAttendancePenaltiesAndUnpaidLeave(
        PayrollItem $item,
        Employee $employee,
        float $basicSalary,
        float $allowanceTotal,
        CarbonImmutable $periodStart,
        CarbonImmutable $periodEnd,
        array $periodStats,
        iterable $penaltyRules
    ): float {
        $workingDays = 0;
        $cursor = $periodStart;
        while ($cursor->lte($periodEnd)) {
            if (! $cursor->isWeekend()) {
                $workingDays++;
            }
            $cursor = $cursor->addDay();
        }
        $workingDays = max(1, $workingDays);

        $dailyBaseRate = ($basicSalary + $allowanceTotal) / $workingDays;
        $dailyBasicRate = $basicSalary / $workingDays;
        $totalPenalty = 0.0;
        $handledUnpaidLeaveByRule = false;

        foreach ($penaltyRules as $rule) {
            if (! $rule->is_active) {
                continue;
            }
            if ($rule->entity_id !== null && (string) $rule->entity_id !== (string) $employee->entity_id) {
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
                // Estimate per-incident tier when tiered_rules uses threshold_minutes; default to lowest configured tier above grace period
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
            }

            $totalPenalty += $amount;
            PayrollItemDeduction::query()->create([
                'payroll_item_id' => $item->id,
                'deduction_type' => $rule->penalty_type,
                'amount' => $amount,
                'reason' => "{$rule->name} ({$incidents} incident(s))",
            ]);
        }

        $unpaidLeaveDays = (int) ($periodStats['unpaid_leave_days'] ?? 0);
        if (! $handledUnpaidLeaveByRule && $unpaidLeaveDays > 0) {
            $unpaidAmount = round($unpaidLeaveDays * $dailyBaseRate, 2);
            if ($unpaidAmount > 0) {
                $totalPenalty += $unpaidAmount;
                PayrollItemDeduction::query()->create([
                    'payroll_item_id' => $item->id,
                    'deduction_type' => 'unpaid_leave',
                    'amount' => $unpaidAmount,
                    'reason' => "Unpaid leave deduction ({$unpaidLeaveDays} working day(s))",
                ]);
            }
        }

        $halfDays = (int) ($periodStats['half_days'] ?? 0);
        if ($halfDays > 0) {
            $halfDayDeduction = round($halfDays * 0.5 * $dailyBaseRate, 2);
            if ($halfDayDeduction > 0) {
                $totalPenalty += $halfDayDeduction;
                PayrollItemDeduction::query()->create([
                    'payroll_item_id' => $item->id,
                    'deduction_type' => 'other',
                    'amount' => $halfDayDeduction,
                    'reason' => "Half-day attendance deduction ({$halfDays} day(s))",
                ]);
            }
        }

        return round($totalPenalty, 2);
    }

    public function refreshRunTotals(PayrollRun $run): void
    {
        $run->update([
            'gross_total' => PayrollItem::query()
                ->where('payroll_run_id', $run->id)
                ->selectRaw('COALESCE(SUM(basic_salary + allowance_total + bonus_total + overtime_amount), 0) as total')
                ->value('total'),
            'deduction_total' => $run->items()->sum('total_deduction'),
            'net_total' => $run->items()->sum('net_payable'),
        ]);
    }
}
