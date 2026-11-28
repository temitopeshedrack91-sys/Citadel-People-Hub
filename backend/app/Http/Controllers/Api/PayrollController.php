<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Employee;
use App\Models\EmployeeDeduction;
use App\Models\EmployeeLoan;
use App\Models\EmployeeProvidentFund;
use App\Models\EmployeeSalaryTemplate;
use App\Models\PayrollItem;
use App\Models\PayrollRun;
use App\Models\SalaryTemplate;
use App\Services\PayrollService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use InvalidArgumentException;
use RuntimeException;

/**
 * Manages payroll operations: salary structures, assignments, runs, payslips, loans, and deductions.
 *
 * Administrative and HR roles (PCCM_SUPER_ADMIN, HR_STAFF, ADMIN) can create structures,
 * generate cycles, approve loans, and record disbursements. Regular employees can view their
 * own issued payslips and personal active loan records.
 */
class PayrollController extends Controller
{
    private const HR_ROLES = ['PCCM_SUPER_ADMIN', 'HR_STAFF', 'ADMIN'];

    public function __construct(
        private readonly PayrollService $payrollService
    ) {}

    /**
     * List all active or configured salary structures.
     *
     * GET /api/v1/payroll/templates
     * Query params:
     * - active_only: boolean (optional, default true)
     *
     * Response:
     * - data: Array of SalaryTemplate objects.
     */
    public function templates(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $templates = SalaryTemplate::query()
            ->when($request->boolean('active_only', true), fn ($q) => $q->where('is_active', true))
            ->orderBy('name')
            ->get();

        return response()->json(['data' => $templates]);
    }

    /**
     * Create a new standardized salary template structure.
     *
     * POST /api/v1/payroll/templates
     *
     * Request body:
     * - name: Unique string (required, max 100).
     * - code: Unique identifier code (required, max 30).
     * - pay_frequency: 'monthly' | 'weekly' (required).
     * - basic_salary: Baseline pay number (required, min:0).
     * - house_rent: Housing allowance (nullable, min:0).
     * - medical_allowance: Health allowance (nullable, min:0).
     * - conveyance_allowance: Transport allowance (nullable, min:0).
     * - other_allowance: Miscellaneous allowance (nullable, min:0).
     * - provident_fund_percent: PF rate (nullable, 0-100).
     * - tax_percent: Statutory PAYE estimate rate (nullable, 0-100).
     * - notes: Internal notes (nullable, max 2000).
     *
     * Response:
     * - data: Created SalaryTemplate record (201 Created).
     */
    public function storeTemplate(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $input = $request->all();
        if (empty($input['code']) && !empty($input['name'])) {
            $input['code'] = strtoupper(substr(preg_replace('/[^A-Za-z0-9]/', '', $input['name']), 0, 10)) . '-' . rand(100, 999);
        }
        if (empty($input['pay_frequency'])) {
            $input['pay_frequency'] = 'monthly';
        }
        $request->replace($input);

        $validated = $request->validate([
            'name' => ['required', 'string', 'max:100', 'unique:salary_templates,name'],
            'code' => ['required', 'string', 'max:30', 'unique:salary_templates,code'],
            'pay_frequency' => ['required', Rule::in(['monthly', 'weekly'])],
            'basic_salary' => ['required', 'numeric', 'min:0'],
            'house_rent' => ['nullable', 'numeric', 'min:0'],
            'medical_allowance' => ['nullable', 'numeric', 'min:0'],
            'conveyance_allowance' => ['nullable', 'numeric', 'min:0'],
            'other_allowance' => ['nullable', 'numeric', 'min:0'],
            'provident_fund_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'tax_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'notes' => ['nullable', 'string', 'max:2000'],
        ]);

        $template = $this->payrollService->saveSalaryTemplate($validated);
        AuditLogger::record($request, 'Payroll', 'Created salary template', $template->id, $template->name, null, 'Created');
        RealtimeEventService::publish('salary_templates', 'INSERT', $template->id, ['name' => $template->name], (int) $request->user()->id);

        return response()->json(['data' => $template], 201);
    }

    /**
     * List employee salary assignments with pagination.
     *
     * GET /api/v1/payroll/assignments
     * Query params:
     * - employeeId: integer (optional filter for single employee)
     * - page: integer (optional pagination)
     *
     * Response:
     * - data: Paginated EmployeeSalaryTemplate records with loaded employee and template relationships.
     */
    public function assignments(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $query = EmployeeSalaryTemplate::query()
            ->with(['employee:id,staff_id,full_name,entity_id,department_id', 'salaryTemplate:id,name,code'])
            ->orderByDesc('effective_from');

        if ($request->filled('employeeId')) {
            $query->where('employee_id', $request->input('employeeId'));
        }

        $assignments = $request->boolean('paginate') ? $query->paginate(50) : $query->get();

        return response()->json(['data' => $assignments]);
    }

    /**
     * Assign a salary template to an employee with effective dates.
     *
     * POST /api/v1/payroll/assignments
     * Closes prior open-ended assignments and rejects overlapping ranges.
     *
     * Request body:
     * - employee_id: Employee ID (required, exists:employees,id).
     * - salary_template_id: Template ID (required, exists:salary_templates,id).
     * - basic_salary: Override or default basic salary (required, min:0).
     * - effective_from: ISO date string YYYY-MM-DD (required).
     * - effective_to: ISO date string YYYY-MM-DD (nullable, after_or_equal:effective_from).
     * - house_rent, medical_allowance, conveyance_allowance, other_allowance: Optional numbers.
     * - provident_fund_percent, tax_percent: Optional percentages (0-100).
     *
     * Response:
     * - data: Created/updated assignment record (201 Created).
     */
    public function assignTemplate(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $input = $request->all();
        if (isset($input['effective_date']) && empty($input['effective_from'])) {
            $input['effective_from'] = $input['effective_date'];
        }
        if (empty($input['basic_salary'])) {
            if (isset($input['override_basic_salary']) && $input['override_basic_salary'] !== null) {
                $input['basic_salary'] = $input['override_basic_salary'];
            } elseif (!empty($input['salary_template_id'])) {
                $tmpl = SalaryTemplate::find($input['salary_template_id']);
                if ($tmpl) {
                    $input['basic_salary'] = $tmpl->basic_salary;
                }
            }
        }
        $request->replace($input);

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'salary_template_id' => ['required', 'integer', 'exists:salary_templates,id'],
            'pay_frequency' => ['nullable', Rule::in(['monthly', 'weekly'])],
            'basic_salary' => ['required', 'numeric', 'min:0'],
            'house_rent' => ['nullable', 'numeric', 'min:0'],
            'medical_allowance' => ['nullable', 'numeric', 'min:0'],
            'conveyance_allowance' => ['nullable', 'numeric', 'min:0'],
            'other_allowance' => ['nullable', 'numeric', 'min:0'],
            'provident_fund_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'tax_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'ctc_amount' => ['nullable', 'numeric', 'min:0'],
            'notes' => ['nullable', 'string', 'max:2000'],
            'effective_from' => ['required', 'date_format:Y-m-d'],
            'effective_to' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:effective_from'],
        ]);

        try {
            $assignment = $this->payrollService->assignSalaryTemplate($validated);
            AuditLogger::record($request, 'Payroll', 'Assigned salary template', $assignment->id, "Employee {$assignment->employee_id}", null, 'Assigned');
            RealtimeEventService::publish('salary_templates', 'UPDATE', $assignment->id, ['employeeId' => $assignment->employee_id], (int) $request->user()->id);

            return response()->json(['data' => $assignment->load(['employee', 'salaryTemplate'])], 201);
        } catch (InvalidArgumentException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * List payroll runs and payment cycles.
     *
     * GET /api/v1/payroll/runs
     */
    public function runs(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $query = PayrollRun::query()
            ->with(['processor:id,name,email'])
            ->withCount('items')
            ->orderByDesc('period_start');

        $runs = $request->boolean('paginate') ? $query->paginate(20) : $query->get();

        return response()->json(['data' => $runs]);
    }

    /**
     * Generate a new draft payroll run cycle.
     *
     * POST /api/v1/payroll/runs
     * Calculates baseline earnings, active recurring deductions, loan installments,
     * statutory pension, and PAYE tax estimates for all eligible employees.
     *
     * Request body:
     * - pay_frequency: 'monthly' | 'weekly' (required).
     * - period_start: YYYY-MM-DD (required).
     * - period_end: YYYY-MM-DD (required).
     * - period_label: Human-readable title (optional).
     * - pay_date: Scheduled disbursement date (optional).
     */
    public function generateRun(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $input = $request->all();
        if (empty($input['pay_frequency'])) {
            $input['pay_frequency'] = 'monthly';
        }
        if (!empty($input['title']) && empty($input['period_label'])) {
            $input['period_label'] = $input['title'];
        }
        if (isset($input['entity_id'])) {
            $input['entity_id'] = \App\Models\Entity::normalizeEntityId($input['entity_id']) ?? $input['entity_id'];
        }
        if (isset($input['department_id'])) {
            $input['department_id'] = \App\Models\Department::normalizeDepartmentId($input['department_id']) ?? $input['department_id'];
        }
        $request->replace($input);

        $validated = $request->validate([
            'pay_frequency' => ['required', Rule::in(['monthly', 'weekly'])],
            'period_start' => ['required', 'date_format:Y-m-d'],
            'period_end' => ['required', 'date_format:Y-m-d', 'after_or_equal:period_start'],
            'period_label' => ['nullable', 'string', 'max:100'],
            'pay_date' => ['nullable', 'date_format:Y-m-d'],
            'payroll_week' => ['nullable', 'integer', 'min:1', 'max:53'],
            'employee_id' => ['nullable', 'integer', 'exists:employees,id'],
            'entity_id' => ['nullable', 'string'],
            'department_id' => ['nullable', 'integer'],
        ]);

        try {
            $run = $this->payrollService->generatePayrollRun($validated, (int) $request->user()->id);
            AuditLogger::record($request, 'Payroll', 'Generated payroll run draft', $run->id, "Period {$run->period_label}", null, 'Draft');
            RealtimeEventService::publish('payroll_runs', 'INSERT', $run->id, ['status' => $run->status], (int) $request->user()->id);

            return response()->json(['data' => $run], 201);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * Inspect a payroll run with itemized line items and deductions.
     *
     * GET /api/v1/payroll/runs/{run}
     */
    public function showRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $run->load([
            'items.employee:id,staff_id,full_name,entity_id,department_id,job_title',
            'items.employee.entity:id,name,short_code',
            'items.employee.department:id,name',
            'items.deductions',
            'processor:id,name,email',
        ]);

        return response()->json(['data' => $run]);
    }

    /**
     * Finalize and approve a draft payroll run, committing loan repayments and PF balances.
     *
     * POST /api/v1/payroll/runs/{run}/finalize
     */
    public function finalizeRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        try {
            $finalized = $this->payrollService->finalizePayrollRun($run, (int) $request->user()->id);
            AuditLogger::record($request, 'Payroll', 'Finalized payroll run', $finalized->id, "Period {$finalized->period_label}", 'draft', 'processed');
            RealtimeEventService::publish('payroll_runs', 'UPDATE', $finalized->id, ['status' => 'processed'], (int) $request->user()->id);

            return response()->json(['data' => $finalized, 'message' => 'Payroll run finalized successfully.']);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * List payslips visible to the authenticated user.
     *
     * GET /api/v1/payroll/payslips
     * HR/Admin can view all payslips (with optional employee_id or payroll_run_id filters).
     * Non-HR employees receive strictly their own payslips only.
     */
    public function payslips(Request $request): JsonResponse
    {
        $user = $request->user();
        $isHR = RoleAuthorization::isGlobalHrOrAdmin($user);

        $query = PayrollItem::query()
            ->with([
                'payrollRun',
                'employee:id,staff_id,full_name,job_title,entity_id,department_id',
                'employee.entity:id,name',
                'employee.department:id,name',
                'deductions',
            ])
            ->orderByDesc('created_at');

        if ($isHR) {
            if ($request->filled('employee_id')) {
                $query->where('employee_id', $request->input('employee_id'));
            }
            if ($request->filled('payroll_run_id')) {
                $query->where('payroll_run_id', $request->input('payroll_run_id'));
            }
        } else {
            $employee = $this->resolveUserEmployee($user);
            if (! $employee) {
                return response()->json(['data' => []]);
            }
            $query->where('employee_id', $employee->id);
        }

        $items = $request->boolean('paginate') ? $query->paginate(50) : $query->limit(200)->get();

        return response()->json(['data' => $items]);
    }

    /**
     * Retrieve official payslip details for an itemized employee pay record.
     *
     * GET /api/v1/payroll/payslips/{item}
     * Self-service employees are restricted to viewing only their own payslips.
     */
    public function showPayslip(Request $request, PayrollItem $item): JsonResponse
    {
        $user = $request->user();
        $isHR = RoleAuthorization::isGlobalHrOrAdmin($user);

        if (! $isHR) {
            $employee = $this->resolveUserEmployee($user);
            abort_unless($employee && (int) $employee->id === (int) $item->employee_id, 403, 'Unauthorized access to payslip.');
        }

        $item->load([
            'payrollRun',
            'employee:id,staff_id,full_name,job_title,entity_id,department_id',
            'employee.entity:id,name',
            'employee.department:id,name',
            'deductions',
        ]);

        return response()->json(['data' => $item]);
    }

    private function resolveUserEmployee(\App\Models\User $user): ?Employee
    {
        if (! empty($user->staff_id)) {
            $byStaff = Employee::query()->where('staff_id', $user->staff_id)->first();
            if ($byStaff) {
                return $byStaff;
            }
        }
        if (! empty($user->email)) {
            return Employee::query()->whereRaw('LOWER(email) = ?', [strtolower($user->email)])->first();
        }

        return null;
    }

    /**
     * Mark an individual payslip as paid/disbursed with a banking reference.
     *
     * PATCH /api/v1/payroll/payslips/{item}/paid
     */
    public function markPayslipPaid(Request $request, PayrollItem $item): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'payment_reference' => ['nullable', 'string', 'max:255'],
            'payment_method' => ['nullable', 'string', 'max:100'],
        ]);

        try {
            $paidItem = $this->payrollService->markItemPaid($item, $validated['payment_reference'] ?? $validated['payment_method'] ?? null);
            AuditLogger::record($request, 'Payroll', 'Marked payslip as paid', $paidItem->id, "Employee {$paidItem->employee_id}", 'pending', 'paid');
            RealtimeEventService::publish('payroll_items', 'UPDATE', $paidItem->id, [
                'status' => 'paid',
                'employeeId' => $paidItem->employee_id,
            ], (int) $request->user()->id);

            return response()->json(['data' => $paidItem, 'message' => 'Payment reference recorded and payslip marked as paid.']);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * List employee loans and installment schedules.
     *
     * GET /api/v1/payroll/loans
     * Non-HR employees receive only their personal loan records.
     */
    public function loans(Request $request): JsonResponse
    {
        $user = $request->user();
        $isHR = RoleAuthorization::isGlobalHrOrAdmin($user);

        $query = EmployeeLoan::query()->with(['employee:id,staff_id,full_name', 'installments']);
        if (! $isHR) {
            $employee = $this->resolveUserEmployee($user);
            $query->where('employee_id', $employee?->id ?? 0);
        }

        $loans = $request->boolean('paginate') ? $query->latest('issued_date')->paginate(20) : $query->latest('issued_date')->get();

        return response()->json(['data' => $loans]);
    }

    /**
     * Issue a new staff loan or salary advance with automated installment amortization.
     *
     * POST /api/v1/payroll/loans
     */
    public function storeLoan(Request $request): JsonResponse
    {
        $user = $request->user();
        abort_if(RoleAuthorization::canonical($user->role) === 'VIEWER', 403, 'Read-only users cannot submit loan applications.');

        $isHR = RoleAuthorization::isGlobalHrOrAdmin($user) || in_array($user->role, self::HR_ROLES, true);
        $selfEmployee = $this->resolveUserEmployee($user);

        if (! $isHR) {
            abort_unless($selfEmployee !== null, 403, 'No employee record is linked to your account.');
            if ($request->filled('employee_id') && (int) $request->input('employee_id') !== (int) $selfEmployee->id) {
                abort(403, 'You can only submit loan applications for your own employee record.');
            }
        }

        $input = $request->all();
        if (! $isHR && $selfEmployee) {
            $input['employee_id'] = $selfEmployee->id;
        }
        if (empty($input['loan_reference'])) {
            $year = date('Y');
            $prefix = "LN-{$year}-";
            $input['loan_reference'] = \App\Services\DocumentSequenceService::nextCode('LN', $year, 4, function () use ($prefix): int {
                $latest = EmployeeLoan::query()
                    ->where('loan_reference', 'like', $prefix.'%')
                    ->orderByDesc('loan_reference')
                    ->lockForUpdate()
                    ->value('loan_reference');
                if (is_string($latest) && preg_match('/^LN-\d{4}-(\d+)$/', $latest, $m)) {
                    return (int) $m[1];
                }

                return 0;
            });
            while (EmployeeLoan::query()->where('loan_reference', $input['loan_reference'])->exists()) {
                $input['loan_reference'] = \App\Services\DocumentSequenceService::nextCode('LN', $year, 4);
            }
        }
        if (!isset($input['installment_count']) && isset($input['total_installments'])) {
            $input['installment_count'] = (int) $input['total_installments'];
        }
        if (!isset($input['interest_rate_percent']) && isset($input['interest_rate'])) {
            $input['interest_rate_percent'] = (float) $input['interest_rate'];
        }
        if (empty($input['issued_date'])) {
            $input['issued_date'] = $input['disbursed_at'] ?? $input['start_date'] ?? date('Y-m-d');
        }
        $request->replace($input);

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'loan_reference' => ['required', 'string', 'max:60', 'unique:employee_loans,loan_reference'],
            'principal_amount' => ['required', 'numeric', 'min:1'],
            'interest_rate_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'installment_count' => ['required', 'integer', 'min:1', 'max:120'],
            'issued_date' => ['required', 'date_format:Y-m-d'],
            'first_installment_date' => ['nullable', 'date_format:Y-m-d'],
            'remarks' => ['nullable', 'string', 'max:1000'],
        ]);

        $loan = $isHR
            ? $this->payrollService->saveLoan($validated)
            : $this->payrollService->applyLoan($validated, (int) $user->id);

        AuditLogger::record($request, 'Payroll', $isHR ? 'Created employee loan' : 'Submitted staff loan application', $loan->id, $loan->loan_reference, null, $loan->status);
        RealtimeEventService::publish('employee_loans', 'INSERT', $loan->id, [
            'status' => $loan->status,
            'employeeId' => $loan->employee_id,
        ], (int) $request->user()->id);

        return response()->json(['data' => $loan->load('installments')], 201);
    }

    /**
     * Approve a pending staff loan stage ('supervisor' or 'final').
     *
     * PATCH /api/v1/payroll/loans/{loan}/approve
     */
    public function approveLoan(Request $request, EmployeeLoan $loan): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $selfEmployee = $this->resolveUserEmployee($request->user());
        abort_if(
            $selfEmployee && (int) $selfEmployee->id === (int) $loan->employee_id,
            403,
            'You cannot approve your own loan application.'
        );

        $validated = $request->validate([
            'step' => ['required', Rule::in(['supervisor', 'final'])],
            'remarks' => ['nullable', 'string', 'max:1000'],
        ]);

        try {
            $approved = $this->payrollService->approveLoan($loan, $validated['step'], (int) $request->user()->id, $validated['remarks'] ?? null);
            AuditLogger::record($request, 'Payroll', "Approved loan ({$validated['step']})", $approved->id, $approved->loan_reference, null, $approved->status);
            RealtimeEventService::publish('employee_loans', 'UPDATE', $approved->id, [
                'status' => $approved->status,
                'employeeId' => $approved->employee_id,
            ], (int) $request->user()->id);

            return response()->json(['data' => $approved]);
        } catch (InvalidArgumentException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * List employee recurring and one-time deductions.
     *
     * GET /api/v1/payroll/deductions
     */
    public function deductions(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $query = EmployeeDeduction::query()->with('employee:id,staff_id,full_name');
        if ($request->filled('employee_id')) {
            $query->where('employee_id', $request->input('employee_id'));
        }

        $deductions = $request->boolean('paginate') ? $query->paginate(50) : $query->get();

        return response()->json(['data' => $deductions]);
    }

    /**
     * Create a recurring or one-time payroll deduction for an employee.
     *
     * POST /api/v1/payroll/deductions
     */
    public function storeDeduction(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'deduction_type' => ['required', 'string', 'max:50'],
            'calculation_type' => ['required', Rule::in(['fixed', 'percent'])],
            'amount' => ['required', 'numeric', 'min:0'],
            'effective_from' => ['required', 'date_format:Y-m-d'],
            'effective_to' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:effective_from'],
            'frequency' => ['required', Rule::in(['monthly', 'weekly', 'one_time'])],
            'reason' => ['nullable', 'string', 'max:255'],
            'comments' => ['nullable', 'string', 'max:1000'],
        ]);

        $deduction = $this->payrollService->saveDeduction($validated);
        AuditLogger::record($request, 'Payroll', 'Created employee deduction', $deduction->id, $deduction->deduction_type, null, 'Active');

        return response()->json(['data' => $deduction], 201);
    }

    /**
     * List employee provident fund reserve balances.
     *
     * GET /api/v1/payroll/provident-funds
     */
    public function providentFunds(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $query = EmployeeProvidentFund::query()->with('employee:id,staff_id,full_name');
        $funds = $request->boolean('paginate') ? $query->paginate(50) : $query->get();

        return response()->json(['data' => $funds]);
    }

    /**
     * Configure or adjust an employee's statutory provident fund rates and opening balance.
     *
     * POST /api/v1/payroll/provident-funds
     */
    public function storeProvidentFund(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'employee_contribution_percent' => ['required', 'numeric', 'min:0', 'max:100'],
            'employer_contribution_percent' => ['required', 'numeric', 'min:0', 'max:100'],
            'opening_balance' => ['nullable', 'numeric', 'min:0'],
            'effective_from' => ['nullable', 'date_format:Y-m-d'],
        ]);

        $fund = $this->payrollService->saveProvidentFund($validated);
        AuditLogger::record($request, 'Payroll', 'Configured employee provident fund', $fund->id, "Employee {$fund->employee_id}", null, 'Configured');

        return response()->json(['data' => $fund], 201);
    }

    /**
     * Guard access against unauthorized caller roles.
     *
     * @param  array<int, string>  $roles
     */
    private function authorizeRole(Request $request, array $roles): void
    {
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($request->user()) || in_array($request->user()->role, $roles, true),
            403,
            'Unauthorized access.'
        );
    }
}
