<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Bonus;
use App\Models\Employee;
use App\Models\EmployeeDeduction;
use App\Models\EmployeeLoan;
use App\Models\EmployeeProvidentFund;
use App\Models\EmployeeProrationRecord;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\AttendancePenaltyRule;
use App\Models\PayrollItem;
use App\Models\PayrollRun;
use App\Models\PayrollAdjustment;
use App\Models\PayrollExcelTemplate;
use App\Models\PayrollImportBatch;
use App\Models\PayrollImportRow;
use App\Models\SalaryTemplate;
use App\Services\EmployeeProvisioningService;
use App\Services\PayrollService;
use App\Services\PayrollTaxRuleService;
use App\Services\RealtimeEventService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use PhpOffice\PhpSpreadsheet\IOFactory;
use PhpOffice\PhpSpreadsheet\Reader\Exception as SpreadsheetReaderException;
use InvalidArgumentException;
use RuntimeException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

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
    private const PAYROLL_IMPORT_FIELDS = [
        'staff_id', 'employee_id', 'email', 'full_name', 'basic_salary', 'house_rent',
        'medical_allowance', 'conveyance_allowance', 'other_allowance', 'leave_allowance',
        'bonus', 'overtime', 'tax_deduction', 'provident_fund_deduction', 'nhf_deduction',
        'employer_pf_contribution', 'nsitf_contribution', 'loan_deduction',
        'other_deduction', 'attendance_penalty',
    ];

    public function __construct(
        private readonly PayrollService $payrollService,
        private readonly PayrollTaxRuleService $taxRuleService = new PayrollTaxRuleService(),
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
        if (!empty($input['description']) && empty($input['notes'])) {
            $input['notes'] = $input['description'];
        }
        if (isset($input['allowances']) && is_array($input['allowances'])) {
            $house = (float) ($input['house_rent'] ?? 0);
            $medical = (float) ($input['medical_allowance'] ?? 0);
            $conveyance = (float) ($input['conveyance_allowance'] ?? 0);
            $other = (float) ($input['other_allowance'] ?? 0);
            $basicRef = (float) ($input['basic_salary'] ?? 0);
            foreach ($input['allowances'] as $entry) {
                if (! is_array($entry)) {
                    continue;
                }
                $label = strtolower((string) ($entry['name'] ?? ''));
                $rawAmt = (float) ($entry['amount'] ?? 0);
                $amt = ! empty($entry['is_percentage']) ? round(($basicRef * $rawAmt) / 100, 2) : $rawAmt;
                if (str_contains($label, 'hous') || str_contains($label, 'rent')) {
                    $house += $amt;
                } elseif (str_contains($label, 'med') || str_contains($label, 'health') || str_contains($label, 'util')) {
                    $medical += $amt;
                } elseif (str_contains($label, 'trans') || str_contains($label, 'convey')) {
                    $conveyance += $amt;
                } else {
                    $other += $amt;
                }
            }
            $input['house_rent'] ??= $house;
            $input['medical_allowance'] ??= $medical;
            $input['conveyance_allowance'] ??= $conveyance;
            $input['other_allowance'] ??= $other;
        }
        if (isset($input['deductions']) && is_array($input['deductions'])) {
            $basicRef = max(1.0, (float) ($input['basic_salary'] ?? 0));
            foreach ($input['deductions'] as $entry) {
                if (! is_array($entry)) {
                    continue;
                }
                $label = strtolower((string) ($entry['name'] ?? ''));
                $rawAmt = (float) ($entry['amount'] ?? 0);
                $pct = ! empty($entry['is_percentage']) ? $rawAmt : round(($rawAmt / $basicRef) * 100, 2);
                $pct = min(100, max(0, $pct));
                if ((str_contains($label, 'tax') || str_contains($label, 'paye')) && ! isset($input['tax_percent'])) {
                    $input['tax_percent'] = $pct;
                } elseif ((str_contains($label, 'pension') || str_contains($label, 'provident') || str_contains($label, 'pf')) && ! isset($input['provident_fund_percent'])) {
                    $input['provident_fund_percent'] = $pct;
                }
            }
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
        $tmpl = ! empty($input['salary_template_id']) ? SalaryTemplate::find($input['salary_template_id']) : null;
        if (empty($input['basic_salary'])) {
            if (isset($input['override_basic_salary']) && $input['override_basic_salary'] !== null && $input['override_basic_salary'] !== '') {
                $input['basic_salary'] = $input['override_basic_salary'];
            } elseif ($tmpl) {
                $input['basic_salary'] = $tmpl->basic_salary;
            }
        }
        if ($tmpl) {
            foreach ([
                'pay_frequency',
                'house_rent',
                'medical_allowance',
                'conveyance_allowance',
                'other_allowance',
                'provident_fund_percent',
                'tax_percent',
            ] as $inheritedField) {
                if (! array_key_exists($inheritedField, $input) || $input[$inheritedField] === null || $input[$inheritedField] === '') {
                    $input[$inheritedField] = $tmpl->{$inheritedField};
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
        $this->authorizePayrollApprover($request);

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
        if (isset($input['entity_id']) && $input['entity_id'] !== null && $input['entity_id'] !== '') {
            $input['entity_id'] = \App\Models\Entity::resolveStoredEntityId((string) $input['entity_id']) ?? $input['entity_id'];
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
            'calculation_mode' => ['nullable', Rule::in(['citadel_template', 'legacy'])],
            'run_type' => ['nullable', Rule::in(['regular', 'off_cycle'])],
            'days_in_month' => ['nullable', 'integer', 'min:1', 'max:31'],
            'employee_id' => ['nullable', 'integer', 'exists:employees,id'],
            'employee_ids' => ['nullable', 'array', 'min:1'],
            'employee_ids.*' => ['integer', 'exists:employees,id'],
            'employee_overrides' => ['nullable', 'array'],
            'employee_overrides.*.employee_id' => ['sometimes', 'integer', 'exists:employees,id'],
            'employee_overrides.*.days_in_month' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:31'],
            'employee_overrides.*.days_worked' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:31'],
            'employee_overrides.*.leave_allowance' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'employee_overrides.*.paye_etr' => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:100'],
            'employee_overrides.*.voluntary_pension_deduction' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'employee_overrides.*.development_levy_deduction' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'entity_id' => ['nullable', 'string'],
            'department_id' => ['nullable', 'integer'],
            'tax_rule_set' => ['nullable', 'string', 'max:64'],
            'currency' => ['nullable', 'string', 'size:3'],
            'fx_rates' => ['nullable', 'array'],
            'fx_rates.*' => ['numeric', 'gt:0'],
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
        $this->authorizePayrollApprover($request);

        $run->load([
            'items.employee:id,staff_id,first_name,last_name,full_name,entity_id,department_id,job_title,bank_payroll',
            'items.employee.entity:id,name,short_code',
            'items.employee.department:id,name',
            'items.deductions',
            'processor:id,name,email',
        ]);

        $this->attachQualifyingLeaveMetadata($run->items, $run);
        $this->attachEmployeeBankSummary($run->items);

        return response()->json(['data' => $run]);
    }

    /**
     * Update editable Citadel schedule inputs (days worked, leave allowance, ETR,
     * voluntary pension, development levy) for one employee inside a draft payroll run
     * and return the server-recalculated item & updated run totals.
     *
     * PATCH /api/v1/payroll/runs/{run}/items/{item}
     */
    public function updateRunItem(Request $request, PayrollRun $run, PayrollItem $item): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'days_in_month' => ['sometimes', 'integer', 'min:1', 'max:31'],
            'days_worked' => ['sometimes', 'integer', 'min:0', 'max:31'],
            'leave_allowance' => ['sometimes', 'numeric', 'min:0'],
            'paye_etr' => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:100'],
            'voluntary_pension_deduction' => ['sometimes', 'numeric', 'min:0'],
            'development_levy_deduction' => ['sometimes', 'numeric', 'min:0'],
            'loan_deduction' => ['sometimes', 'numeric', 'min:0'],
        ]);

        try {
            $updated = $this->payrollService->updateDraftPayrollItem($run, $item, $validated);
            $freshRun = $run->fresh();
            $this->attachQualifyingLeaveMetadata(collect([$updated]), $freshRun);

            AuditLogger::record(
                $request,
                'Payroll',
                'Updated draft payroll schedule item',
                (string) $updated->id,
                "Run {$freshRun->run_number} · Employee #{$updated->employee_id}",
                null,
                sprintf(
                    'Days: %d/%d, Leave Allow: %.2f, ETR: %.4f%%, Net: %.2f',
                    (int) $updated->days_worked,
                    (int) $updated->days_in_month,
                    (float) $updated->leave_allowance,
                    (float) ($updated->paye_etr ?? 0),
                    (float) $updated->net_payable
                )
            );
            RealtimeEventService::publish('payroll_items', 'UPDATE', $updated->id, ['payroll_run_id' => $freshRun->id], (int) $request->user()->id);
            RealtimeEventService::publish('payroll_runs', 'UPDATE', $freshRun->id, ['status' => $freshRun->status], (int) $request->user()->id);

            return response()->json([
                'data' => $updated,
                'run' => $freshRun,
            ]);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * Add an individual active employee to a draft payroll run with optional partial-month/ETR inputs.
     *
     * POST /api/v1/payroll/runs/{run}/items
     */
    public function addRunItem(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'days_in_month' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:31'],
            'days_worked' => ['sometimes', 'nullable', 'integer', 'min:0', 'max:31'],
            'leave_allowance' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'paye_etr' => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:100'],
            'voluntary_pension_deduction' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'development_levy_deduction' => ['sometimes', 'nullable', 'numeric', 'min:0'],
        ]);

        try {
            $item = $this->payrollService->addEmployeeToDraftRun($run, (int) $validated['employee_id'], $validated);
            $freshRun = $run->fresh();
            $this->attachQualifyingLeaveMetadata(collect([$item]), $freshRun);

            AuditLogger::record($request, 'Payroll', 'Added employee to draft payroll run', (string) $item->id, "Run {$freshRun->run_number} · Employee #{$item->employee_id}", null, 'Added');
            RealtimeEventService::publish('payroll_items', 'INSERT', $item->id, ['payroll_run_id' => $freshRun->id], (int) $request->user()->id);

            return response()->json([
                'data' => $item,
                'run' => $freshRun,
            ], 201);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * Remove an employee row from a draft payroll run and refresh run totals.
     *
     * DELETE /api/v1/payroll/runs/{run}/items/{item}
     */
    public function removeRunItem(Request $request, PayrollRun $run, PayrollItem $item): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        try {
            $removedId = $item->id;
            $empId = $item->employee_id;
            $this->payrollService->removeEmployeeFromDraftRun($run, $item);
            $freshRun = $run->fresh();

            AuditLogger::record($request, 'Payroll', 'Removed employee from draft payroll run', (string) $removedId, "Run {$freshRun->run_number} · Employee #{$empId}", 'Included', 'Removed');
            RealtimeEventService::publish('payroll_items', 'DELETE', $removedId, ['payroll_run_id' => $freshRun->id], (int) $request->user()->id);

            return response()->json([
                'message' => 'Employee removed from draft payroll run.',
                'run' => $freshRun,
            ]);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * Update metadata on a draft payroll run (finalized/paid runs are immutable).
     *
     * PATCH /api/v1/payroll/runs/{run}
     */
    public function updateRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        if ($run->status !== 'draft') {
            return response()->json([
                'message' => 'Only draft payroll runs can be edited. Finalized runs are immutable.',
                'error' => 'Validation Error',
                'errors' => ['status' => ['Only draft payroll runs can be edited.']],
            ], 422);
        }

        $validated = $request->validate([
            'period_label' => ['sometimes', 'nullable', 'string', 'max:160'],
            'title' => ['sometimes', 'nullable', 'string', 'max:160'],
            'period_start' => ['sometimes', 'date'],
            'period_end' => ['sometimes', 'date'],
            'pay_date' => ['sometimes', 'nullable', 'date'],
        ]);

        $start = $validated['period_start'] ?? (string) $run->period_start;
        $end = $validated['period_end'] ?? (string) $run->period_end;
        if ($end < $start) {
            return response()->json([
                'message' => 'Period end date must be on or after the period start date.',
                'error' => 'Validation Error',
                'errors' => ['period_end' => ['Period end date must be on or after the period start date.']],
            ], 422);
        }

        $label = $validated['period_label'] ?? $validated['title'] ?? $run->period_label;
        $previousLabel = $run->period_label;

        $run->update([
            'period_label' => $label,
            'period_start' => $start,
            'period_end' => $end,
            'pay_date' => array_key_exists('pay_date', $validated) ? $validated['pay_date'] : $run->pay_date,
        ]);

        AuditLogger::record($request, 'Payroll', 'Updated draft payroll run', (string) $run->id, "Run {$run->run_number}", $previousLabel, $run->period_label);
        RealtimeEventService::publish('payroll_runs', 'UPDATE', $run->id, ['status' => $run->status], (int) $request->user()->id);

        return response()->json(['data' => $run->fresh(), 'message' => 'Draft payroll run updated.']);
    }

    /**
     * Delete a draft payroll run and its draft items (finalized/paid runs cannot be deleted).
     *
     * DELETE /api/v1/payroll/runs/{run}
     */
    public function destroyRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        if ($run->status !== 'draft') {
            return response()->json([
                'message' => 'Only draft payroll runs can be deleted. Finalized runs are immutable.',
                'error' => 'Validation Error',
                'errors' => ['status' => ['Only draft payroll runs can be deleted.']],
            ], 422);
        }

        $runId = $run->id;
        $runNumber = $run->run_number;
        $label = $run->period_label;

        $run->items()->delete();
        $run->delete();

        AuditLogger::record($request, 'Payroll', 'Deleted draft payroll run', (string) $runId, "{$runNumber} ({$label})", 'draft', 'deleted');
        RealtimeEventService::publish('payroll_runs', 'DELETE', $runId, ['deleted' => true], (int) $request->user()->id);

        return response()->json(['message' => "Draft payroll run {$runNumber} deleted."]);
    }

    /**
     * PAY-05: Submit a draft payroll run for independent Finance/HR review.
     *
     * POST /api/v1/payroll/runs/{run}/submit
     */
    public function submitRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        try {
            $submitted = $this->payrollService->submitPayrollRun($run, (int) $request->user()->id);
            AuditLogger::record($request, 'Payroll', 'Submitted payroll run for approval', $submitted->id, "Period {$submitted->period_label}", 'draft', 'pending_approval');
            RealtimeEventService::publish('payroll_runs', 'UPDATE', $submitted->id, ['status' => 'pending_approval'], (int) $request->user()->id);

            return response()->json(['data' => $submitted, 'message' => 'Payroll run submitted for independent approval.']);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * PAY-05: Approve a submitted payroll run (maker-checker enforced: distinct approver required).
     *
     * POST /api/v1/payroll/runs/{run}/approve
     */
    public function approveRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizePayrollApprover($request);

        try {
            $approved = $this->payrollService->approvePayrollRun($run, (int) $request->user()->id);
            AuditLogger::record($request, 'Payroll', 'Approved payroll run', $approved->id, "Period {$approved->period_label}", 'pending_approval', 'approved');
            RealtimeEventService::publish('payroll_runs', 'UPDATE', $approved->id, ['status' => 'approved'], (int) $request->user()->id);

            return response()->json(['data' => $approved, 'message' => 'Payroll run approved and ready for finalization.']);
        } catch (HttpExceptionInterface $e) {
            throw $e;
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * PAY-05: Reject a submitted payroll run back to draft with an audit reason.
     *
     * POST /api/v1/payroll/runs/{run}/reject
     */
    public function rejectRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizePayrollApprover($request);

        $validated = $request->validate([
            'reason' => ['required', 'string', 'min:3', 'max:1000'],
        ]);

        try {
            $rejected = $this->payrollService->rejectPayrollRun($run, (int) $request->user()->id, $validated['reason']);
            AuditLogger::record($request, 'Payroll', 'Returned payroll run to draft', $rejected->id, "Period {$rejected->period_label}", 'pending_approval', 'draft', 'Warning');
            RealtimeEventService::publish('payroll_runs', 'UPDATE', $rejected->id, ['status' => 'draft'], (int) $request->user()->id);

            return response()->json(['data' => $rejected, 'message' => 'Payroll run returned to draft.']);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * PAY-05: Create an auditable adjustment payroll run referencing a finalized immutable parent run.
     *
     * POST /api/v1/payroll/runs/{run}/adjustments
     */
    public function createAdjustmentRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'reason' => ['required', 'string', 'min:5', 'max:1000'],
            'pay_date' => ['nullable', 'date_format:Y-m-d'],
            'adjustments' => ['required', 'array', 'min:1'],
            'adjustments.*.employee_id' => ['required', 'integer', 'exists:employees,id'],
            'adjustments.*.basic_salary' => ['nullable', 'numeric'],
            'adjustments.*.allowance_total' => ['nullable', 'numeric'],
            'adjustments.*.bonus_total' => ['nullable', 'numeric'],
            'adjustments.*.overtime_amount' => ['nullable', 'numeric'],
            'adjustments.*.tax_deduction' => ['nullable', 'numeric', 'min:0'],
            'adjustments.*.provident_fund_deduction' => ['nullable', 'numeric', 'min:0'],
            'adjustments.*.other_deduction' => ['nullable', 'numeric', 'min:0'],
        ]);

        try {
            $adjRun = $this->payrollService->createAdjustmentRun(
                $run,
                $validated['adjustments'],
                $validated['reason'],
                (int) $request->user()->id,
                $validated['pay_date'] ?? null
            );
            AuditLogger::record($request, 'Payroll', 'Created payroll adjustment run', $adjRun->id, "Parent Run #{$run->id}", null, 'draft');
            RealtimeEventService::publish('payroll_runs', 'INSERT', $adjRun->id, ['status' => 'draft', 'runType' => 'adjustment'], (int) $request->user()->id);

            return response()->json(['data' => $adjRun], 201);
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * Finalize and lock an independently approved payroll run, committing loan repayments and PF balances.
     *
     * POST /api/v1/payroll/runs/{run}/finalize
     */
    public function finalizeRun(Request $request, PayrollRun $run): JsonResponse
    {
        $this->authorizePayrollApprover($request);

        $validated = $request->validate([
            'allow_unverified_rule_exception' => ['sometimes', 'boolean'],
            'exception_reason' => ['nullable', 'string', 'max:1000'],
        ]);

        try {
            $allowException = (bool) ($validated['allow_unverified_rule_exception'] ?? false);
            $exceptionReason = $validated['exception_reason'] ?? null;

            $finalized = $this->payrollService->finalizePayrollRun(
                $run,
                (int) $request->user()->id,
                $allowException,
                $exceptionReason
            );
            AuditLogger::record(
                $request,
                'Payroll',
                $allowException ? 'Finalized payroll run (with audited unverified tax-rule exception)' : 'Finalized payroll run',
                $finalized->id,
                "Period {$finalized->period_label}",
                'approved',
                'processed',
                $allowException ? 'Warning' : 'Info'
            );
            RealtimeEventService::publish('payroll_runs', 'UPDATE', $finalized->id, ['status' => 'processed'], (int) $request->user()->id);

            return response()->json(['data' => $finalized, 'message' => 'Payroll run finalized successfully.']);
        } catch (HttpExceptionInterface $e) {
            throw $e;
        } catch (RuntimeException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
                'errors' => ['payroll' => [$e->getMessage()]],
            ], 422);
        }
    }

    /**
     * PAY-01 / PAY-02: List DB-backed statutory tax & contribution rule sets.
     *
     * GET /api/v1/payroll/tax-rules
     */
    public function taxRules(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $rules = $this->taxRuleService->listAll()->map(fn ($rule) => [
            'id' => $rule->id,
            'code' => $rule->code,
            'jurisdiction' => $rule->jurisdiction,
            'currency' => $rule->currency,
            'effective_from' => $rule->effective_from?->format('Y-m-d'),
            'effective_to' => $rule->effective_to?->format('Y-m-d'),
            'rounding_mode' => $rule->rounding_mode,
            'rules_payload' => $rule->rules_payload,
            'rule_hash' => $rule->rule_hash,
            'verified_by_legal' => (bool) $rule->verified_by_legal,
            'verified_by_finance' => (bool) $rule->verified_by_finance,
            'is_fully_verified' => $rule->isFullyVerified(),
            'verified_at' => $rule->verified_at?->toISOString(),
            'version' => (int) $rule->version,
            'notes' => $rule->notes,
        ]);

        return response()->json(['data' => $rules]);
    }

    /**
     * PAY-01 / PAY-02: Create or update a jurisdiction statutory rule set in DB (replaces browser localStorage).
     *
     * PUT /api/v1/payroll/tax-rules/{code}
     */
    public function upsertTaxRule(Request $request, string $code): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $validated = $request->validate([
            'jurisdiction' => ['sometimes', 'string', 'size:2'],
            'currency' => ['sometimes', 'string', 'size:3'],
            'effective_from' => ['sometimes', 'date_format:Y-m-d'],
            'effective_to' => ['sometimes', 'nullable', 'date_format:Y-m-d'],
            'rounding_mode' => ['sometimes', Rule::in(['half_up', 'half_even'])],
            'minimum_tax_rate' => ['sometimes', 'numeric', 'min:0', 'max:1'],
            'relief_strategy' => ['sometimes', Rule::in(['none', 'ng_cra', 'ng_rent_relief'])],
            'relief_params' => ['sometimes', 'array'],
            'brackets' => ['sometimes', 'array', 'min:1'],
            'brackets.*.band_width_annual' => ['nullable', 'numeric', 'gt:0'],
            'brackets.*.rate' => ['required_with:brackets', 'numeric', 'min:0', 'max:1'],
            'brackets.*.label' => ['nullable', 'string', 'max:150'],
            'statutory_rules' => ['sometimes', 'array'],
            'statutory_rules.*.code' => ['required_with:statutory_rules', 'string', 'max:40'],
            'statutory_rules.*.name' => ['required_with:statutory_rules', 'string', 'max:150'],
            'statutory_rules.*.rate' => ['required_with:statutory_rules', 'numeric', 'min:0', 'max:1'],
            'statutory_rules.*.base' => ['required_with:statutory_rules', Rule::in(['bht', 'basic', 'gross'])],
            'statutory_rules.*.side' => ['required_with:statutory_rules', Rule::in(['employee', 'employer'])],
            'statutory_rules.*.tax_deductible' => ['sometimes', 'boolean'],
            'statutory_rules.*.opt_in_flag' => ['nullable', 'string', 'max:40'],
            'notes' => ['sometimes', 'nullable', 'string', 'max:2000'],
        ]);

        try {
            $saved = $this->taxRuleService->upsertRuleSet($code, $validated);
            AuditLogger::record($request, 'Payroll', 'Updated statutory tax rule set', $saved->code, "{$saved->jurisdiction} v{$saved->version}", null, $saved->rule_hash);

            return response()->json(['data' => $saved]);
        } catch (InvalidArgumentException|\App\Domain\Payroll\Exceptions\PayrollValidationException $e) {
            return response()->json([
                'message' => $e->getMessage(),
                'error' => 'Validation Error',
            ], 422);
        }
    }

    /**
     * PAY-02: Record Legal & Finance verification sign-off on a statutory tax rule set.
     *
     * POST /api/v1/payroll/tax-rules/{code}/verify
     */
    public function verifyTaxRule(Request $request, string $code): JsonResponse
    {
        $this->authorizePayrollApprover($request);

        $validated = $request->validate([
            'verified_by_legal' => ['required', 'boolean'],
            'verified_by_finance' => ['required', 'boolean'],
            'notes' => ['nullable', 'string', 'max:2000'],
        ]);

        try {
            $verified = $this->taxRuleService->verifyRuleSet(
                $code,
                (bool) $validated['verified_by_legal'],
                (bool) $validated['verified_by_finance'],
                (int) $request->user()->id,
                $validated['notes'] ?? null
            );
            AuditLogger::record(
                $request,
                'Payroll',
                'Updated tax rule verification status',
                $verified->code,
                "Legal={$verified->verified_by_legal}, Finance={$verified->verified_by_finance}",
                null,
                $verified->isFullyVerified() ? 'VERIFIED' : 'UNVERIFIED'
            );

            return response()->json(['data' => $verified]);
        } catch (InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 404);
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
        $isFinanceApprover = ! $isHR && $this->isFinancePayrollApprover($user);

        $query = PayrollItem::query()
            ->with([
                'payrollRun',
                'employee:id,staff_id,first_name,last_name,full_name,job_title,entity_id,department_id,bank_payroll',
                'employee.entity:id,name',
                'employee.department:id,name',
                'deductions',
            ])
            ->orderByDesc('created_at');

        if ($isHR || $isFinanceApprover) {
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
            $query->where('employee_id', $employee->id)
                ->whereHas('payrollRun', fn ($q) => $q->whereIn('status', ['processed', 'paid']));
        }

        $items = $request->boolean('paginate') ? $query->paginate(50) : $query->limit(200)->get();
        $itemCollection = $items instanceof \Illuminate\Pagination\AbstractPaginator ? $items->getCollection() : $items;

        if (($isHR || $isFinanceApprover) && $request->filled('payroll_run_id') && ! $request->boolean('paginate')) {
            $targetRun = PayrollRun::query()->find($request->input('payroll_run_id'));
            if ($targetRun) {
                $this->attachQualifyingLeaveMetadata($itemCollection, $targetRun);
            }
        }
        $this->attachEmployeeBankSummary($itemCollection);

        return response()->json(['data' => $items]);
    }

    /**
     * Attach qualifying leave eligibility metadata to payroll items for a given run period
     * so HR knows which employees qualify for a leave allowance input in that payroll month.
     *
     * @param  iterable<int, PayrollItem>  $items
     */
    private function attachQualifyingLeaveMetadata(iterable $items, PayrollRun $run): void
    {
        $list = collect($items);
        if ($list->isEmpty()) {
            return;
        }

        $empIds = $list->pluck('employee_id')->map(fn ($id) => (int) $id)->unique()->values()->all();
        $periodStart = \Carbon\CarbonImmutable::parse($run->period_start);
        $periodEnd = \Carbon\CarbonImmutable::parse($run->period_end);
        $qualifyingMap = $this->payrollService->qualifyingLeaveMap($empIds, $periodStart, $periodEnd);

        foreach ($list as $item) {
            $leave = $qualifyingMap[(int) $item->employee_id] ?? null;
            $item->setAttribute('has_qualifying_leave', $leave !== null);
            $item->setAttribute('qualifying_leave_id', $leave?->id);
            $item->setAttribute('qualifying_leave_type', $leave?->leave_type);
            $item->setAttribute(
                'qualifying_leave_dates',
                $leave ? "{$leave->start_date} → {$leave->end_date} ({$leave->total_days}d)" : null
            );
        }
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
        $isHR = RoleAuthorization::isGlobalHrOrAdmin($user) || $this->isFinancePayrollApprover($user);

        $item->load([
            'payrollRun',
            'employee:id,staff_id,first_name,last_name,full_name,job_title,entity_id,department_id,bank_payroll',
            'employee.entity:id,name',
            'employee.department:id,name',
            'deductions',
        ]);

        if (! $isHR) {
            $employee = $this->resolveUserEmployee($user);
            abort_unless($employee && (int) $employee->id === (int) $item->employee_id, 403, 'Unauthorized access to payslip.');
            abort_unless(
                in_array((string) ($item->payrollRun?->status ?? ''), ['processed', 'paid'], true),
                403,
                'Draft or unfinalized payslips are not visible until payroll is finalized.'
            );
        }

        $this->attachEmployeeBankSummary(collect([$item]));

        return response()->json(['data' => $item]);
    }

    /**
     * Expose non-sensitive disbursement bank_name & account_number on loaded payroll item employees
     * while stripping raw bank_payroll JSON (which may contain BVN/TIN/tax IDs).
     *
     * @param  iterable<int, PayrollItem>  $items
     */
    private function attachEmployeeBankSummary(iterable $items): void
    {
        foreach ($items as $item) {
            $emp = $item->relationLoaded('employee') ? $item->employee : null;
            if (! $emp) {
                continue;
            }
            $bankData = is_array($emp->bank_payroll) ? $emp->bank_payroll : [];
            $bankName = trim((string) ($bankData['bankName'] ?? $bankData['bank_name'] ?? ''));
            $accountNumber = trim((string) ($bankData['accountNumber'] ?? $bankData['account_number'] ?? ''));
            $emp->setAttribute('bank_name', $bankName !== '' ? $bankName : null);
            $emp->setAttribute('account_number', $accountNumber !== '' ? $accountNumber : null);
            $emp->makeHidden(['bank_payroll']);
        }
    }

    private function resolveUserEmployee(\App\Models\User $user): ?Employee
    {
        return RoleAuthorization::resolveEmployee($user)
            ?? EmployeeProvisioningService::ensureForEmployeeUserIfMissing($user);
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
        } elseif ($request->filled('employee_id')) {
            $query->where('employee_id', (int) $request->input('employee_id'));
        }
        if ($request->filled('status') && strtolower((string) $request->input('status')) !== 'all') {
            $query->where('status', (string) $request->input('status'));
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
            $submittedEmpId = $request->input('employee_id');
            $isStaleUserId = $submittedEmpId !== null
                && (string) $submittedEmpId === (string) $user->id
                && ! Employee::query()->whereKey($submittedEmpId)->exists();
            if ($request->filled('employee_id') && ! $isStaleUserId && (int) $submittedEmpId !== (int) $selfEmployee->id) {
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
            'loan_type' => ['nullable', 'string', 'max:80'],
            'principal_amount' => ['required', 'numeric', 'min:1'],
            'interest_rate_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
            'installment_count' => ['required', 'integer', 'min:1', 'max:120'],
            'issued_date' => ['required', 'date_format:Y-m-d'],
            'first_installment_date' => ['nullable', 'date_format:Y-m-d'],
            'remarks' => ['nullable', 'string', 'max:1000'],
        ]);

        $loanTypeLabel = trim((string) ($validated['loan_type'] ?? ''));
        $rawRemarks = trim((string) ($validated['remarks'] ?? ''));
        if ($loanTypeLabel !== '') {
            $validated['remarks'] = $rawRemarks !== '' && ! str_starts_with($rawRemarks, "[{$loanTypeLabel}]")
                ? "[{$loanTypeLabel}] {$rawRemarks}"
                : ($rawRemarks !== '' ? $rawRemarks : "[{$loanTypeLabel}]");
        }
        unset($validated['loan_type']);

        $isSelfLoan = $selfEmployee !== null && (int) $selfEmployee->id === (int) $validated['employee_id'];
        $loan = ($isHR && ! $isSelfLoan)
            ? $this->payrollService->saveLoan($validated)
            : $this->payrollService->applyLoan($validated, (int) $user->id);

        AuditLogger::record($request, 'Payroll', ($isHR && ! $isSelfLoan) ? 'Created employee loan' : 'Submitted staff loan application', $loan->id, $loan->loan_reference, null, $loan->status);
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
     * Record manual/offboarding full payoff of an active employee loan, closing remaining installments.
     *
     * POST /api/v1/payroll/loans/{loan}/settle
     */
    public function settleLoan(Request $request, EmployeeLoan $loan): JsonResponse
    {
        $this->authorizePayrollApprover($request);

        $validated = $request->validate([
            'settlement_reference' => ['nullable', 'string', 'max:120'],
            'remarks' => ['nullable', 'string', 'max:1000'],
        ]);

        try {
            $settled = $this->payrollService->settleLoan(
                $loan,
                (int) $request->user()->id,
                $validated['settlement_reference'] ?? null,
                $validated['remarks'] ?? null
            );
            AuditLogger::record($request, 'Payroll', 'Settled staff loan early', $settled->id, $settled->loan_reference, 'active', 'closed');
            RealtimeEventService::publish('employee_loans', 'UPDATE', $settled->id, [
                'status' => $settled->status,
                'employeeId' => $settled->employee_id,
            ], (int) $request->user()->id);

            return response()->json(['data' => $settled, 'message' => 'Staff loan marked as settled and closed.']);
        } catch (RuntimeException|InvalidArgumentException $e) {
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

        $collection = $funds instanceof \Illuminate\Pagination\AbstractPaginator ? $funds->getCollection() : $funds;
        $employeeIds = $collection->pluck('employee_id')->filter()->unique()->values()->all();
        $txTotals = $employeeIds === []
            ? collect()
            : \App\Models\ProvidentFundTransaction::query()
                ->whereIn('employee_id', $employeeIds)
                ->selectRaw('employee_id, COALESCE(SUM(employee_contribution), 0) as emp_sum, COALESCE(SUM(employer_contribution), 0) as empr_sum, COALESCE(SUM(adjustment_amount), 0) as adj_sum, COALESCE(SUM(withdrawal_amount), 0) as with_sum')
                ->groupBy('employee_id')
                ->get()
                ->keyBy('employee_id');

        $collection->transform(function (EmployeeProvidentFund $fund) use ($txTotals) {
            $tx = $txTotals->get($fund->employee_id);
            $empContrib = round((float) ($tx->emp_sum ?? 0), 2);
            $emprContrib = round((float) ($tx->empr_sum ?? 0), 2);
            $adj = round((float) ($tx->adj_sum ?? 0), 2);
            $with = round((float) ($tx->with_sum ?? 0), 2);
            $fund->setAttribute('total_employee_contribution', $empContrib);
            $fund->setAttribute('total_employer_contribution', $emprContrib);
            $fund->setAttribute('current_balance', round((float) $fund->opening_balance + $empContrib + $emprContrib + $adj - $with, 2));

            return $fund;
        });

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
     * List discretionary or performance bonuses.
     *
     * GET /api/v1/payroll/bonuses
     */
    public function bonuses(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $query = Bonus::query()->with('employee:id,staff_id,full_name')->latest('bonus_date');
        if ($request->filled('employee_id')) {
            $query->where('employee_id', (int) $request->input('employee_id'));
        }

        $bonuses = $request->boolean('paginate') ? $query->paginate(50) : $query->get();

        return response()->json(['data' => $bonuses]);
    }

    /**
     * Record a discretionary or performance bonus for an employee.
     *
     * POST /api/v1/payroll/bonuses
     */
    public function storeBonus(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $input = $request->all();
        if (empty($input['bonus_name']) && ! empty($input['title'])) {
            $input['bonus_name'] = $input['title'];
        }
        $request->replace($input);

        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'bonus_name' => ['required', 'string', 'max:150'],
            'bonus_type' => ['sometimes', 'nullable', 'string', 'max:60'],
            'amount' => ['required', 'numeric', 'min:0.01'],
            'bonus_date' => ['required', 'date_format:Y-m-d'],
            'remarks' => ['nullable', 'string', 'max:1000'],
        ]);

        $bonus = $this->payrollService->saveBonus($validated, (int) $request->user()->id);
        AuditLogger::record($request, 'Payroll', 'Recorded employee bonus', $bonus->id, $bonus->title, null, (string) $bonus->amount);
        RealtimeEventService::publish('bonuses', 'INSERT', $bonus->id, ['employeeId' => $bonus->employee_id], (int) $request->user()->id);

        return response()->json(['data' => $bonus->load('employee:id,staff_id,full_name')], 201);
    }

    /**
     * Delete a bonus record.
     *
     * DELETE /api/v1/payroll/bonuses/{bonus}
     */
    public function destroyBonus(Request $request, Bonus $bonus): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $bonusId = $bonus->id;
        $bonusName = $bonus->title ?: $bonus->bonus_name;
        $bonus->delete();
        AuditLogger::record($request, 'Payroll', 'Deleted employee bonus', $bonusId, $bonusName, 'Active', 'Deleted');

        return response()->json([], 204);
    }

    public function excelTemplates(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $filters = $request->validate([
            'active_only' => ['sometimes', 'boolean'],
            'entity_id' => ['sometimes', 'nullable', 'string'],
        ]);
        $entityMatches = ! empty($filters['entity_id']) ? \App\Models\Entity::matchingEntityIds((string) $filters['entity_id']) : [];
        $templates = PayrollExcelTemplate::query()
            ->with(['creator:id,name,email', 'entity:id,name,short_code'])
            ->when(($filters['active_only'] ?? false), fn ($query) => $query->where('is_active', true))
            ->when($entityMatches !== [], fn ($query) => $query->whereIn('entity_id', $entityMatches))
            ->latest()
            ->get()
            ->map(fn (PayrollExcelTemplate $template) => $this->presentExcelTemplate($template));

        return response()->json(['data' => $templates]);
    }

    public function storeExcelTemplate(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        if ($request->filled('entity_id')) {
            $request->merge(['entity_id' => \App\Models\Entity::resolveStoredEntityId((string) $request->input('entity_id'))]);
        }
        $data = $request->validate([
            'name' => ['required', 'string', 'max:150'],
            'description' => ['nullable', 'string', 'max:1000'],
            'original_filename' => ['nullable', 'string', 'max:255'],
            'columns' => ['sometimes', 'array'],
            'columns.*' => ['string', 'max:180'],
            'mappings' => ['sometimes', 'array'],
            'mappings.*.excel_column' => ['required_with:mappings', 'string', 'max:180'],
            'mappings.*.payroll_field' => ['required_with:mappings', Rule::in(self::PAYROLL_IMPORT_FIELDS)],
            'mappings.*.field_type' => ['sometimes', Rule::in(['earning', 'deduction', 'identifier', 'info'])],
            'mappings.*.calculation_type' => ['nullable', Rule::in(['fixed', 'percentage', 'formula'])],
            'mappings.*.default_value' => ['nullable', 'numeric'],
            'mappings.*.is_required' => ['sometimes', 'boolean'],
            'mappings.*.is_identifier' => ['sometimes', 'boolean'],
            'mappings.*.sort_order' => ['sometimes', 'integer', 'min:0'],
            'sample_data' => ['nullable', 'array'],
            'is_active' => ['sometimes', 'boolean'],
            'is_default' => ['sometimes', 'boolean'],
            'entity_id' => ['nullable', 'string', 'exists:entities,id'],
        ]);
        $template = DB::transaction(function () use ($request, $data): PayrollExcelTemplate {
            $mappings = array_values($data['mappings'] ?? []);
            if (! empty($data['is_default'])) {
                PayrollExcelTemplate::query()
                    ->where('entity_id', $data['entity_id'] ?? null)
                    ->where('is_default', true)
                    ->update(['is_default' => false]);
            }
            $template = PayrollExcelTemplate::query()->create([
                'name' => trim($data['name']),
                'description' => $data['description'] ?? null,
                'original_filename' => $data['original_filename'] ?? null,
                'created_by' => $request->user()->id,
                'columns' => array_values($data['columns'] ?? []),
                'mappings' => $mappings,
                'sample_data' => $data['sample_data'] ?? null,
                'is_active' => $data['is_active'] ?? true,
                'is_default' => $data['is_default'] ?? false,
                'entity_id' => $data['entity_id'] ?? null,
            ]);
            foreach ($mappings as $index => $mapping) {
                $template->mappings()->create([
                    'excel_column' => $mapping['excel_column'],
                    'payroll_field' => $mapping['payroll_field'],
                    'field_type' => $mapping['field_type'] ?? 'info',
                    'calculation_type' => $mapping['calculation_type'] ?? null,
                    'default_value' => $mapping['default_value'] ?? null,
                    'is_required' => $mapping['is_required'] ?? false,
                    'is_identifier' => $mapping['is_identifier'] ?? false,
                    'sort_order' => $mapping['sort_order'] ?? $index,
                ]);
            }

            return $template->load(['creator:id,name,email', 'entity:id,name,short_code']);
        });
        AuditLogger::record($request, 'Payroll', 'Created payroll import template', $template->id, $template->name, null, 'Created');

        return response()->json(['data' => $this->presentExcelTemplate($template)], 201);
    }

    public function showExcelTemplate(Request $request, string $template): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $record = PayrollExcelTemplate::query()
            ->with(['creator:id,name,email', 'entity:id,name,short_code'])
            ->findOrFail($template);

        return response()->json(['data' => $this->presentExcelTemplate($record)]);
    }

    public function updateExcelTemplate(Request $request, string $template): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $record = PayrollExcelTemplate::query()->findOrFail($template);
        $data = $request->validate([
            'name' => ['sometimes', 'required', 'string', 'max:150'],
            'description' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'columns' => ['sometimes', 'array'],
            'columns.*' => ['string', 'max:180'],
            'mappings' => ['sometimes', 'array'],
            'mappings.*.excel_column' => ['required_with:mappings', 'string', 'max:180'],
            'mappings.*.payroll_field' => ['required_with:mappings', Rule::in(self::PAYROLL_IMPORT_FIELDS)],
            'mappings.*.field_type' => ['sometimes', Rule::in(['earning', 'deduction', 'identifier', 'info'])],
            'mappings.*.calculation_type' => ['nullable', Rule::in(['fixed', 'percentage', 'formula'])],
            'mappings.*.default_value' => ['nullable', 'numeric'],
            'mappings.*.is_required' => ['sometimes', 'boolean'],
            'mappings.*.is_identifier' => ['sometimes', 'boolean'],
            'mappings.*.sort_order' => ['sometimes', 'integer', 'min:0'],
            'sample_data' => ['sometimes', 'nullable', 'array'],
            'is_active' => ['sometimes', 'boolean'],
            'is_default' => ['sometimes', 'boolean'],
            'entity_id' => ['sometimes', 'nullable', 'string', 'exists:entities,id'],
        ]);
        $updated = DB::transaction(function () use ($record, $data): PayrollExcelTemplate {
            $locked = PayrollExcelTemplate::query()->lockForUpdate()->findOrFail($record->id);
            if (! empty($data['is_default'])) {
                PayrollExcelTemplate::query()
                    ->where('entity_id', $data['entity_id'] ?? $locked->entity_id)
                    ->where('is_default', true)
                    ->where('id', '!=', $locked->id)
                    ->update(['is_default' => false]);
            }
            $attributes = collect($data)->except('mappings')->all();
            if (isset($attributes['name'])) {
                $attributes['name'] = trim($attributes['name']);
            }
            $locked->update($attributes);
            if (array_key_exists('mappings', $data)) {
                $mappings = array_values($data['mappings']);
                $locked->mappings()->delete();
                foreach ($mappings as $index => $mapping) {
                    $locked->mappings()->create([
                        'excel_column' => $mapping['excel_column'],
                        'payroll_field' => $mapping['payroll_field'],
                        'field_type' => $mapping['field_type'] ?? 'info',
                        'calculation_type' => $mapping['calculation_type'] ?? null,
                        'default_value' => $mapping['default_value'] ?? null,
                        'is_required' => $mapping['is_required'] ?? false,
                        'is_identifier' => $mapping['is_identifier'] ?? false,
                        'sort_order' => $mapping['sort_order'] ?? $index,
                    ]);
                }
                $locked->update(['mappings' => $mappings]);
            }

            return $locked->fresh()->load(['creator:id,name,email', 'entity:id,name,short_code']);
        });

        return response()->json(['data' => $this->presentExcelTemplate($updated)]);
    }

    public function destroyExcelTemplate(Request $request, string $template): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $record = PayrollExcelTemplate::query()->findOrFail($template);
        $record->delete();

        return response()->json([], 204);
    }

    public function importBatches(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $batches = PayrollImportBatch::query()
            ->with(['template', 'uploader:id,name,email', 'payrollRun'])
            ->latest()
            ->limit(200)
            ->get();

        return response()->json(['data' => $batches]);
    }

    public function showImportBatch(Request $request, string $batch): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $record = PayrollImportBatch::query()
            ->with(['template', 'uploader:id,name,email', 'payrollRun', 'rows.employee:id,staff_id,full_name,email'])
            ->findOrFail($batch);

        return response()->json(['data' => $record]);
    }

    public function previewExcel(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $data = $request->validate([
            'file' => ['required', 'file', 'mimes:xlsx,xls,csv', 'max:20480'],
            'template_id' => ['nullable', 'integer', 'exists:payroll_excel_templates,id'],
        ]);
        $file = $data['file'];
        $parsed = $this->parsePayrollSpreadsheet($file);
        $template = ! empty($data['template_id'])
            ? PayrollExcelTemplate::query()->findOrFail($data['template_id'])
            : null;

        return response()->json([
            'data' => [
                'headers' => $parsed['headers'],
                'total_rows' => count($parsed['rows']),
                'preview_rows' => array_slice($parsed['rows'], 0, 10),
                'suggested_mappings' => $this->suggestPayrollMappings($parsed['headers']),
                'template' => $template ? $this->presentExcelTemplate($template) : null,
            ],
        ]);
    }

    public function importExcel(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        if ($request->has('save_as_template')) {
            $request->merge(['save_as_template' => $request->boolean('save_as_template')]);
        }
        $data = $request->validate([
            'file' => ['required', 'file', 'mimes:xlsx,xls,csv', 'max:20480'],
            'template_id' => ['nullable', 'integer', 'exists:payroll_excel_templates,id'],
            'mappings' => ['nullable', 'string', 'max:50000'],
            'save_as_template' => ['sometimes', 'boolean'],
            'template_name' => ['nullable', 'string', 'max:150'],
            'import_options' => ['nullable', 'string', 'max:10000'],
        ]);
        $file = $data['file'];
        $parsed = $this->parsePayrollSpreadsheet($file);
        $template = ! empty($data['template_id'])
            ? PayrollExcelTemplate::query()->findOrFail($data['template_id'])
            : null;
        $mappings = [];
        if (! empty($data['mappings'])) {
            $decoded = json_decode($data['mappings'], true);
            if (! is_array($decoded)) {
                throw ValidationException::withMessages(['mappings' => ['Mappings must be valid JSON containing an array.']]);
            }
            $mappings = $decoded;
        } elseif ($template !== null) {
            $mappings = $template->mappings ?? [];
        }
        $mappings = validator(['mappings' => $mappings], [
            'mappings' => ['required', 'array', 'min:1'],
            'mappings.*.excel_column' => ['required', 'string', 'max:180'],
            'mappings.*.payroll_field' => ['required', Rule::in(self::PAYROLL_IMPORT_FIELDS)],
            'mappings.*.field_type' => ['sometimes', Rule::in(['earning', 'deduction', 'identifier', 'info'])],
            'mappings.*.default_value' => ['nullable', 'numeric'],
            'mappings.*.is_required' => ['sometimes', 'boolean'],
            'mappings.*.is_identifier' => ['sometimes', 'boolean'],
        ])->validate()['mappings'];
        $importOptions = [];
        if (! empty($data['import_options'])) {
            $decodedOptions = json_decode($data['import_options'], true);
            if (! is_array($decodedOptions)) {
                throw ValidationException::withMessages(['import_options' => ['Import options must be a valid JSON object.']]);
            }
            $importOptions = $decodedOptions;
        }
        $rowResults = $this->mapPayrollImportRows($parsed, $mappings);

        $batch = DB::transaction(function () use ($request, $data, $file, $template, $mappings, $importOptions, $parsed, $rowResults): PayrollImportBatch {
            $templateId = $template?->id;
            if (! empty($data['save_as_template'])) {
                $templateRecord = PayrollExcelTemplate::query()->create([
                    'name' => $data['template_name'] ?: pathinfo($file->getClientOriginalName(), PATHINFO_FILENAME),
                    'description' => null,
                    'original_filename' => $file->getClientOriginalName(),
                    'created_by' => $request->user()->id,
                    'columns' => $parsed['headers'],
                    'mappings' => $mappings,
                    'sample_data' => array_slice($parsed['rows'], 0, 5),
                    'is_active' => true,
                    'is_default' => false,
                ]);
                $templateId = $templateRecord->id;
            }

            $validRows = collect($rowResults)->whereIn('status', ['matched', 'warning'])->count();
            $errorRows = collect($rowResults)->whereIn('status', ['error', 'unmatched'])->count();
            $batch = PayrollImportBatch::query()->create([
                'template_id' => $templateId,
                'original_filename' => $file->getClientOriginalName(),
                'uploaded_by' => $request->user()->id,
                'status' => 'preview',
                'total_rows' => count($rowResults),
                'valid_rows' => $validRows,
                'error_rows' => $errorRows,
                'warning_rows' => collect($rowResults)->where('status', 'warning')->count(),
                'validation_errors' => collect($rowResults)
                    ->filter(fn (array $row) => $row['errors'] !== [])
                    ->map(fn (array $row) => ['row' => $row['row_number'], 'errors' => $row['errors']])
                    ->values()
                    ->all(),
                'validation_warnings' => [],
                'import_options' => $importOptions,
            ]);
            foreach ($rowResults as $row) {
                $batch->rows()->create([
                    'row_number' => $row['row_number'],
                    'raw_data' => $row['raw_data'],
                    'mapped_data' => $row['mapped_data'],
                    'employee_id' => $row['employee_id'],
                    'match_method' => $row['match_method'],
                    'match_confidence' => $row['match_confidence'],
                    'status' => $row['status'],
                    'errors' => $row['errors'],
                    'warnings' => [],
                    'calculated_fields' => [],
                ]);
            }

            return $batch->load('rows');
        });
        AuditLogger::record($request, 'Payroll', 'Imported payroll spreadsheet preview', $batch->id, $file->getClientOriginalName(), null, 'Preview');

        return response()->json(['data' => $batch], 201);
    }

    public function updateImportRow(Request $request, string $row): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $data = $request->validate([
            'employee_id' => ['sometimes', 'nullable', 'integer', 'exists:employees,id'],
            'mapped_data' => ['sometimes', 'array'],
            'status' => ['sometimes', Rule::in(['matched', 'unmatched', 'error', 'warning'])],
        ]);
        $updated = DB::transaction(function () use ($row, $data): PayrollImportRow {
            $record = PayrollImportRow::query()->lockForUpdate()->findOrFail($row);
            $batch = PayrollImportBatch::query()->lockForUpdate()->findOrFail($record->batch_id);
            abort_unless(in_array($batch->status, ['preview', 'validated'], true), 409, 'Rows can only be edited while an import batch is awaiting processing.');
            $attributes = $data;
            if (array_key_exists('employee_id', $data) && $data['employee_id'] !== null) {
                $attributes['match_method'] = 'manual';
                $attributes['match_confidence'] = 'high';
                $attributes['status'] = $data['status'] ?? 'matched';
            }
            $record->update($attributes);
            $this->refreshImportBatchCounts($batch);

            return $record->fresh()->load('employee:id,staff_id,full_name,email');
        });

        return response()->json(['data' => $updated]);
    }

    public function processImportBatch(Request $request, string $batch): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $data = $request->validate([
            'payroll_run_id' => ['sometimes', 'nullable', 'integer', 'exists:payroll_runs,id'],
            'create_payroll_run' => ['sometimes', 'boolean'],
            'period_start' => ['required_if:create_payroll_run,true', 'date_format:Y-m-d'],
            'period_end' => ['required_if:create_payroll_run,true', 'date_format:Y-m-d', 'after_or_equal:period_start'],
            'pay_date' => ['nullable', 'date_format:Y-m-d'],
            'pay_frequency' => ['sometimes', Rule::in(['monthly', 'weekly'])],
            'period_label' => ['nullable', 'string', 'max:100'],
            'entity_id' => ['sometimes', 'nullable', 'string', 'max:60'],
            'currency' => ['sometimes', 'nullable', 'string', 'size:3'],
        ]);
        $processed = DB::transaction(function () use ($request, $batch, $data): PayrollImportBatch {
            $lockedBatch = PayrollImportBatch::query()->lockForUpdate()->findOrFail($batch);
            abort_unless(in_array($lockedBatch->status, ['preview', 'validated'], true), 409, 'This import batch has already been processed.');

            $resolvedEntityId = ! empty($data['entity_id']) ? Entity::resolveStoredEntityId((string) $data['entity_id']) : null;
            $runCurrency = strtoupper((string) ($data['currency'] ?? 'NGN'));
            $run = null;
            if (! empty($data['payroll_run_id'])) {
                $run = PayrollRun::query()->lockForUpdate()->findOrFail($data['payroll_run_id']);
            } elseif (! empty($data['create_payroll_run'])) {
                $start = $data['period_start'];
                $end = $data['period_end'];
                $frequency = $data['pay_frequency'] ?? ($lockedBatch->import_options['pay_frequency'] ?? 'monthly');
                $existingQuery = PayrollRun::query()
                    ->where('pay_frequency', $frequency)
                    ->where('run_type', 'regular')
                    ->whereDate('period_start', $start)
                    ->whereDate('period_end', $end);
                if ($resolvedEntityId !== null) {
                    $existingQuery->whereIn('entity_id', Entity::matchingEntityIds($resolvedEntityId));
                } else {
                    $existingQuery->whereNull('entity_id');
                }
                $run = $existingQuery->lockForUpdate()->first();
                if ($run === null) {
                    $run = PayrollRun::query()->create([
                        'pay_frequency' => $frequency,
                        'entity_id' => $resolvedEntityId,
                        'currency' => $runCurrency,
                        'run_type' => 'regular',
                        'payroll_year' => (int) date('Y', strtotime($start)),
                        'payroll_month' => (int) date('n', strtotime($start)),
                        'period_label' => $data['period_label'] ?? null,
                        'period_start' => $start,
                        'period_end' => $end,
                        'pay_date' => $data['pay_date'] ?? null,
                        'status' => 'draft',
                        'created_by' => (int) $request->user()->id,
                    ]);
                } elseif ($run->created_by === null) {
                    $run->update(['created_by' => (int) $request->user()->id]);
                }
            }
            abort_if($run === null, 422, 'Select an existing draft payroll run or provide a period to create one.');
            abort_unless($run->status === 'draft', 409, 'Imported payroll rows can only be applied to a draft payroll run.');

            $rows = $lockedBatch->rows()->whereIn('status', ['matched', 'warning'])->whereNotNull('employee_id')->orderBy('row_number')->get();
            abort_if($rows->isEmpty(), 422, 'The import batch has no matched employee rows to process.');
            $duplicateEmployeeIds = $rows->pluck('employee_id')->duplicates();
            abort_if($duplicateEmployeeIds->isNotEmpty(), 422, 'An employee appears more than once in this import batch.');

            foreach ($rows as $row) {
                abort_if(
                    PayrollItem::query()->where('payroll_run_id', $run->id)->where('employee_id', $row->employee_id)->exists(),
                    409,
                    "Employee {$row->employee_id} already has a payslip in this payroll run."
                );
                $mapped = is_array($row->mapped_data) ? $row->mapped_data : [];
                $basic = round((float) ($mapped['basic_salary'] ?? 0), 2);
                $housing = round((float) ($mapped['house_rent'] ?? 0), 2);
                $transport = round((float) ($mapped['conveyance_allowance'] ?? 0), 2);
                $otherMonthlyAllow = round((float) ($mapped['medical_allowance'] ?? 0) + (float) ($mapped['other_allowance'] ?? 0), 2);
                $leaveAllow = round((float) ($mapped['leave_allowance'] ?? 0), 2);
                $allowances = round($housing + $transport + $otherMonthlyAllow + $leaveAllow, 2);
                $overtimeAmount = round((float) ($mapped['overtime'] ?? 0), 2);
                $bonus = round((float) ($mapped['bonus'] ?? 0), 2);
                $loan = round((float) ($mapped['loan_deduction'] ?? 0), 2);
                $tax = round((float) ($mapped['tax_deduction'] ?? 0), 2);
                $pf = round((float) ($mapped['provident_fund_deduction'] ?? 0), 2);
                $nhf = round((float) ($mapped['nhf_deduction'] ?? 0), 2);
                $employerPf = round((float) ($mapped['employer_pf_contribution'] ?? 0), 2);
                $nsitf = round((float) ($mapped['nsitf_contribution'] ?? 0), 2);
                $other = round((float) ($mapped['other_deduction'] ?? 0) + (float) ($mapped['attendance_penalty'] ?? 0), 2);
                $totalDeduction = round($loan + $tax + $pf + $nhf + $other, 2);
                $monthGross = round($basic + $housing + $transport + $otherMonthlyAllow, 2);
                $totalGrossWithLeave = round($monthGross + $leaveAllow, 2);
                $gross = round($basic + $allowances + $bonus + $overtimeAmount, 2);
                $daysInMonth = max(1, min(31, (int) ($run->days_in_month ?: \Carbon\CarbonImmutable::parse($run->period_start)->diffInDays(\Carbon\CarbonImmutable::parse($run->period_end)) + 1)));
                $etrPct = $totalGrossWithLeave > 0 ? round(($tax / $totalGrossWithLeave) * 100, 4) : 0;
                PayrollItem::query()->create([
                    'payroll_run_id' => $run->id,
                    'employee_id' => $row->employee_id,
                    'pay_frequency' => $run->pay_frequency,
                    'currency' => $run->currency ?: $runCurrency,
                    'basic_monthly' => $basic,
                    'housing_monthly' => $housing,
                    'transport_monthly' => $transport,
                    'other_monthly_allowance' => $otherMonthlyAllow,
                    'monthly_gross' => $monthGross,
                    'days_in_month' => $daysInMonth,
                    'days_worked' => $daysInMonth,
                    'earning_per_day' => round($monthGross / $daysInMonth, 2),
                    'month_gross' => $monthGross,
                    'leave_allowance' => $leaveAllow,
                    'total_gross_with_leave' => $totalGrossWithLeave,
                    'basic_salary' => $basic,
                    'allowance_total' => $allowances,
                    'bonus_total' => $bonus,
                    'overtime_amount' => $overtimeAmount,
                    'loan_deduction' => $loan,
                    'other_deduction' => $other,
                    'provident_fund_deduction' => $pf,
                    'employer_pf_contribution' => $employerPf,
                    'paye_etr' => $etrPct,
                    'tax_deduction' => $tax,
                    'nhf_deduction' => $nhf,
                    'nsitf_contribution' => $nsitf,
                    'total_deduction' => $totalDeduction,
                    'net_payable' => max(0, round($gross - $totalDeduction, 2)),
                    'payment_status' => 'pending',
                ]);
            }

            $this->payrollService->refreshRunTotals($run);
            $lockedBatch->update([
                'status' => 'completed',
                'payroll_run_id' => $run->id,
                'processed_at' => now(),
            ]);

            return $lockedBatch->fresh()->load(['template', 'uploader:id,name,email', 'payrollRun', 'rows.employee:id,staff_id,full_name,email']);
        });
        AuditLogger::record($request, 'Payroll', 'Processed payroll import batch', $processed->id, $processed->original_filename, 'preview', 'completed');
        RealtimeEventService::publish('payroll_runs', 'UPDATE', $processed->payroll_run_id, ['status' => 'draft'], (int) $request->user()->id);

        return response()->json([
            'data' => [
                'batch' => $processed,
                'payroll_run' => $processed->payrollRun,
                'processed_count' => $processed->valid_rows,
            ],
        ]);
    }

    public function adjustments(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $filters = $request->validate([
            'payroll_run_id' => ['sometimes', 'integer', 'exists:payroll_runs,id'],
            'employee_id' => ['sometimes', 'integer', 'exists:employees,id'],
        ]);
        $adjustments = PayrollAdjustment::query()
            ->with(['employee:id,staff_id,full_name', 'adjuster:id,name,email'])
            ->when(isset($filters['payroll_run_id']), fn ($query) => $query->where('payroll_run_id', $filters['payroll_run_id']))
            ->when(isset($filters['employee_id']), fn ($query) => $query->where('employee_id', $filters['employee_id']))
            ->latest('adjusted_at')
            ->limit(500)
            ->get();

        return response()->json(['data' => $adjustments]);
    }

    public function storeAdjustment(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $fields = [
            'basic_salary' => 'earning',
            'allowance_total' => 'earning',
            'bonus_total' => 'earning',
            'overtime_amount' => 'earning',
            'loan_deduction' => 'deduction',
            'other_deduction' => 'deduction',
            'provident_fund_deduction' => 'deduction',
            'tax_deduction' => 'deduction',
            'employer_pf_contribution' => 'other',
        ];
        $data = $request->validate([
            'payroll_item_id' => ['required', 'integer', 'exists:payroll_items,id'],
            'field_name' => ['required', Rule::in(array_keys($fields))],
            'adjusted_value' => ['required', 'numeric', 'min:0'],
            'reason' => ['required', 'string', 'min:3', 'max:1000'],
        ]);
        $adjustment = DB::transaction(function () use ($request, $data, $fields): PayrollAdjustment {
            $item = PayrollItem::query()->lockForUpdate()->findOrFail($data['payroll_item_id']);
            $run = PayrollRun::query()->lockForUpdate()->findOrFail($item->payroll_run_id);
            abort_unless($run->status === 'draft', 409, 'Payroll adjustments are only allowed for draft runs.');
            $field = $data['field_name'];
            $original = (float) $item->{$field};
            $updatedValue = (float) $data['adjusted_value'];
            $item->update([$field => $updatedValue]);
            $gross = (float) $item->basic_salary + (float) $item->allowance_total + (float) $item->bonus_total + (float) $item->overtime_amount;
            $deduction = (float) $item->loan_deduction + (float) $item->other_deduction + (float) $item->provident_fund_deduction + (float) $item->tax_deduction;
            $item->update(['total_deduction' => $deduction, 'net_payable' => max(0, $gross - $deduction)]);
            $record = PayrollAdjustment::query()->create([
                'payroll_item_id' => $item->id,
                'payroll_run_id' => $run->id,
                'employee_id' => $item->employee_id,
                'field_name' => $field,
                'field_category' => $fields[$field],
                'original_value' => $original,
                'adjusted_value' => $updatedValue,
                'difference' => $updatedValue - $original,
                'reason' => trim($data['reason']),
                'adjusted_by' => $request->user()->id,
                'adjusted_at' => now(),
                'is_system_generated' => false,
            ]);
            $this->payrollService->refreshRunTotals($run);

            return $record->load(['employee:id,staff_id,full_name', 'adjuster:id,name,email']);
        });
        AuditLogger::record($request, 'Payroll', 'Created payroll adjustment', $adjustment->id, $adjustment->field_name, (string) $adjustment->original_value, (string) $adjustment->adjusted_value);

        return response()->json(['data' => $adjustment], 201);
    }

    public function penaltyRules(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $filters = $request->validate([
            'entity_id' => ['sometimes', 'nullable', 'string'],
            'active_only' => ['sometimes', 'boolean'],
        ]);
        $entityMatches = ! empty($filters['entity_id']) ? \App\Models\Entity::matchingEntityIds((string) $filters['entity_id']) : [];
        $rules = AttendancePenaltyRule::query()
            ->with('entity:id,name,short_code')
            ->when($entityMatches !== [], fn ($query) => $query->whereIn('entity_id', $entityMatches))
            ->when(($filters['active_only'] ?? false), fn ($query) => $query->where('is_active', true))
            ->orderBy('name')
            ->get();

        return response()->json(['data' => $rules]);
    }

    public function storePenaltyRule(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        if ($request->filled('entity_id')) {
            $request->merge(['entity_id' => \App\Models\Entity::resolveStoredEntityId((string) $request->input('entity_id'))]);
        }
        $data = $request->validate($this->penaltyRuleRules());
        $rule = AttendancePenaltyRule::query()->create($data)->load('entity:id,name,short_code');
        AuditLogger::record($request, 'Payroll', 'Created attendance penalty rule', $rule->id, $rule->name, null, 'Active');

        return response()->json(['data' => $rule], 201);
    }

    public function updatePenaltyRule(Request $request, string $rule): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $record = AttendancePenaltyRule::query()->findOrFail($rule);
        $data = $request->validate($this->penaltyRuleRules(true));
        $updated = DB::transaction(function () use ($record, $data): AttendancePenaltyRule {
            $locked = AttendancePenaltyRule::query()->lockForUpdate()->findOrFail($record->id);
            $locked->update($data);

            return $locked->fresh()->load('entity:id,name,short_code');
        });

        return response()->json(['data' => $updated]);
    }

    public function destroyPenaltyRule(Request $request, string $rule): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $record = AttendancePenaltyRule::query()->findOrFail($rule);
        $record->delete();

        return response()->json([], 204);
    }

    public function prorationRecords(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $filters = $request->validate([
            'payroll_run_id' => ['sometimes', 'integer', 'exists:payroll_runs,id'],
            'employee_id' => ['sometimes', 'integer', 'exists:employees,id'],
        ]);
        $records = EmployeeProrationRecord::query()
            ->with('employee:id,staff_id,full_name')
            ->when(isset($filters['payroll_run_id']), fn ($query) => $query->where('payroll_run_id', $filters['payroll_run_id']))
            ->when(isset($filters['employee_id']), fn ($query) => $query->where('employee_id', $filters['employee_id']))
            ->latest()
            ->limit(500)
            ->get();

        return response()->json(['data' => $records]);
    }

    public function storeProrationRecord(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);
        $validated = $request->validate([
            'employee_id' => ['required', 'integer', 'exists:employees,id'],
            'period_start' => ['required', 'date_format:Y-m-d'],
            'period_end' => ['required', 'date_format:Y-m-d', 'after_or_equal:period_start'],
            'effective_start' => ['nullable', 'date_format:Y-m-d'],
            'effective_end' => ['nullable', 'date_format:Y-m-d'],
            'proration_reason' => ['nullable', 'string', 'max:80'],
            'calculation_method' => ['nullable', Rule::in(['calendar_days', 'working_days', 'custom'])],
            'proration_factor' => ['nullable', 'numeric', 'gt:0', 'lte:1'],
            'full_basic_salary' => ['nullable', 'numeric', 'min:0'],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $record = $this->payrollService->saveProrationRecord($validated);
        AuditLogger::record($request, 'Payroll', 'Recorded employee salary proration', $record->id, "Employee {$record->employee_id}", null, (string) $record->proration_factor);

        return response()->json(['data' => $record->load('employee:id,staff_id,full_name')], 201);
    }

    /** @return array{name: array<int, string>, description: array<int, string>, entity_id: array<int, string>, penalty_type: array<int, string>, calculation_method: array<int, string>, amount_per_incident: array<int, string>, percentage_of_daily_rate: array<int, string>, tiered_rules: array<int, string>, grace_period_minutes: array<int, string>, max_incidents_per_period: array<int, string>, apply_to_gross: array<int, string>, is_active: array<int, string>} */
    private function penaltyRuleRules(bool $partial = false): array
    {
        $required = $partial ? 'sometimes' : 'required';

        return [
            'name' => [$required, 'string', 'max:150'],
            'description' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'entity_id' => ['sometimes', 'nullable', 'string', 'exists:entities,id'],
            'penalty_type' => [$required, Rule::in(['lateness', 'unapproved_absence', 'unpaid_leave'])],
            'calculation_method' => [$required, Rule::in(['fixed_per_incident', 'percentage_of_daily_rate', 'tiered'])],
            'amount_per_incident' => ['sometimes', 'numeric', 'min:0'],
            'percentage_of_daily_rate' => ['sometimes', 'numeric', 'min:0', 'max:100'],
            'tiered_rules' => ['sometimes', 'nullable', 'array'],
            'tiered_rules.*.threshold_minutes' => ['required_with:tiered_rules', 'integer', 'min:0'],
            'tiered_rules.*.amount' => ['required_with:tiered_rules', 'numeric', 'min:0'],
            'grace_period_minutes' => ['sometimes', 'integer', 'min:0', 'max:1440'],
            'max_incidents_per_period' => ['sometimes', 'nullable', 'integer', 'min:1'],
            'apply_to_gross' => ['sometimes', 'boolean'],
            'is_active' => ['sometimes', 'boolean'],
        ];
    }

    /**
     * @return array{headers: array<int, string>, rows: array<int, array<string, mixed>>}
     */
    private function parsePayrollSpreadsheet(UploadedFile $file): array
    {
        try {
            $spreadsheet = IOFactory::load($file->getRealPath());
        } catch (SpreadsheetReaderException|\PhpOffice\PhpSpreadsheet\Exception $exception) {
            throw ValidationException::withMessages(['file' => ['The uploaded spreadsheet could not be read.']]);
        }

        $matrix = $spreadsheet->getActiveSheet()->toArray(null, true, true, false);
        $spreadsheet->disconnectWorksheets();
        if ($matrix === []) {
            throw ValidationException::withMessages(['file' => ['The uploaded spreadsheet is empty.']]);
        }

        $headerRow = array_shift($matrix);
        $headers = [];
        foreach (array_values($headerRow) as $index => $header) {
            $value = trim((string) $header);
            $headers[] = $value !== '' ? $value : 'Column '.($index + 1);
        }
        $rows = [];
        foreach ($matrix as $row) {
            $values = array_values($row);
            $values = array_pad(array_slice($values, 0, count($headers)), count($headers), null);
            if (count(array_filter($values, fn ($value) => $value !== null && trim((string) $value) !== '')) === 0) {
                continue;
            }
            $rows[] = array_combine($headers, $values);
            if (count($rows) > 10000) {
                throw ValidationException::withMessages(['file' => ['Payroll uploads may contain at most 10,000 data rows.']]);
            }
        }

        return ['headers' => $headers, 'rows' => $rows];
    }

    /** @param array<int, string> $headers
     *  @return array<int, array{excel_column: string, suggested_field: string|null, confidence: string}>
     */
    private function suggestPayrollMappings(array $headers): array
    {
        $aliases = [
            'staff_id' => ['staff id', 'staff_id', 'employee code', 'employee number', 'staff number'],
            'employee_id' => ['employee id', 'employee_id'],
            'email' => ['email', 'email address'],
            'full_name' => ['name', 'full name', 'employee name'],
            'basic_salary' => ['basic salary', 'basic_salary', 'basic pay'],
            'house_rent' => ['housing allowance', 'house rent', 'house_rent', 'hra'],
            'medical_allowance' => ['medical allowance', 'medical_allowance'],
            'conveyance_allowance' => ['transport allowance', 'conveyance allowance', 'conveyance_allowance'],
            'other_allowance' => ['other allowance', 'other_allowance'],
            'leave_allowance' => ['leave allowance', 'leave alowance', 'leave_allowance'],
            'bonus' => ['bonus', 'bonus amount'],
            'tax_deduction' => ['tax', 'tax deduction', 'paye', 'paye tax', 'monthly tax', 'tax_deduction'],
            'loan_deduction' => ['loan deduction', 'loan repayment', 'loan_deduction'],
            'provident_fund_deduction' => ['provident fund', 'pension', 'monthly pension', 'pension employee 8', 'pf deduction'],
            'nhf_deduction' => ['nhf', 'nhf deduction', 'nhf_deduction'],
            'employer_pf_contribution' => ['employer pension', 'employer pf', 'employer_pf_contribution'],
            'nsitf_contribution' => ['nsitf', 'nsitf contribution', 'nsitf_contribution'],
        ];

        return array_map(function (string $header) use ($aliases): array {
            $normalized = strtolower(trim(preg_replace('/[^a-z0-9]+/i', ' ', $header) ?? ''));
            $suggested = null;
            foreach ($aliases as $field => $names) {
                if (in_array($normalized, $names, true)) {
                    $suggested = $field;
                    break;
                }
            }

            return [
                'excel_column' => $header,
                'suggested_field' => $suggested,
                'confidence' => $suggested === null ? 'low' : 'high',
            ];
        }, $headers);
    }

    /**
     * @param  array{headers: array<int, string>, rows: array<int, array<string, mixed>>}  $parsed
     * @param  array<int, array<string, mixed>>  $mappings
     * @return array<int, array<string, mixed>>
     */
    private function mapPayrollImportRows(array $parsed, array $mappings): array
    {
        $mappedRows = [];
        foreach ($parsed['rows'] as $index => $rawData) {
            $mapped = [];
            $errors = [];
            foreach ($mappings as $mapping) {
                $field = (string) $mapping['payroll_field'];
                $column = (string) $mapping['excel_column'];
                $value = $this->payrollSpreadsheetValue($rawData, $parsed['headers'], $column);
                if (($value === null || trim((string) $value) === '') && isset($mapping['default_value'])) {
                    $value = $mapping['default_value'];
                }
                if (($value === null || trim((string) $value) === '') && ! empty($mapping['is_required'])) {
                    $errors[] = "Required field '{$field}' is missing.";
                    continue;
                }
                if ($value !== null && in_array($field, array_diff(self::PAYROLL_IMPORT_FIELDS, ['staff_id', 'employee_id', 'email', 'full_name']), true)) {
                    $cleaned = is_string($value)
                        ? preg_replace('/[^\d.\-]/', '', str_replace(['₦', '$', '£', '€', 'NGN', 'USD', 'GBP', 'EUR', ',', ' '], '', trim($value)))
                        : $value;
                    if ($cleaned === '' || ! is_numeric($cleaned)) {
                        $errors[] = "Field '{$field}' must be numeric.";
                        continue;
                    }
                    $value = (float) $cleaned;
                }
                if ($value !== null && trim((string) $value) !== '') {
                    $mapped[$field] = $value;
                }
            }
            $mappedRows[] = [
                'row_number' => $index + 2,
                'raw_data' => $rawData,
                'mapped_data' => $mapped,
                'employee_id' => null,
                'match_method' => null,
                'match_confidence' => 'none',
                'status' => 'pending',
                'errors' => $errors,
            ];
        }

        $staffIds = array_values(array_unique(array_filter(array_map(fn (array $row) => $row['mapped_data']['staff_id'] ?? null, $mappedRows))));
        $emails = array_values(array_unique(array_filter(array_map(fn (array $row) => $row['mapped_data']['email'] ?? null, $mappedRows))));
        $names = array_values(array_unique(array_filter(array_map(fn (array $row) => $row['mapped_data']['full_name'] ?? null, $mappedRows))));
        $employeeIds = array_values(array_unique(array_filter(array_map(fn (array $row) => $row['mapped_data']['employee_id'] ?? null, $mappedRows), fn ($id) => is_numeric($id))));
        $employees = Employee::query()
            ->whereIn('staff_id', $staffIds ?: [''])
            ->orWhereIn('email', $emails ?: [''])
            ->orWhereIn('full_name', $names ?: [''])
            ->when($employeeIds !== [], fn ($query) => $query->orWhereIn('id', $employeeIds))
            ->get(['id', 'staff_id', 'email', 'full_name']);
        $byStaffId = $employees->filter(fn (Employee $employee) => $employee->staff_id !== null)->keyBy(fn (Employee $employee) => strtolower((string) $employee->staff_id));
        $byEmail = $employees->filter(fn (Employee $employee) => $employee->email !== null)->keyBy(fn (Employee $employee) => strtolower((string) $employee->email));
        $byId = $employees->keyBy('id');
        $byName = $employees->groupBy(fn (Employee $employee) => strtolower(trim((string) $employee->full_name)));

        foreach ($mappedRows as &$row) {
            $mapped = $row['mapped_data'];
            $employee = null;
            $method = null;
            foreach ([
                'employee_id' => 'employee_id',
                'staff_id' => 'staff_id',
                'email' => 'email',
                'full_name' => 'full_name',
            ] as $field => $methodName) {
                if (! empty($mapped[$field])) {
                    $key = strtolower(trim((string) $mapped[$field]));
                    $employee = match ($methodName) {
                        'employee_id' => $byId->get($key),
                        'staff_id' => $byStaffId->get($key),
                        'email' => $byEmail->get($key),
                        default => ($byName->get($key)?->count() === 1 ? $byName->get($key)->first() : null),
                    };
                    if ($employee !== null) {
                        $method = $methodName;
                        break;
                    }
                }
            }
            if ($employee !== null) {
                $row['employee_id'] = $employee->id;
                $row['match_method'] = $method;
                $row['match_confidence'] = 'high';
                $row['status'] = $row['errors'] === [] ? 'matched' : 'error';
            } elseif ($row['errors'] !== []) {
                $row['status'] = 'error';
            } else {
                $row['status'] = 'unmatched';
                $row['errors'][] = 'No employee matched the supplied employee identifier.';
            }
        }
        unset($row);

        return $mappedRows;
    }

    /**
     * @param  array<string, mixed>  $row
     * @param  array<int, string>  $headers
     */
    private function payrollSpreadsheetValue(array $row, array $headers, string $column): mixed
    {
        foreach ($headers as $header) {
            if (strcasecmp($header, $column) === 0) {
                return $row[$header] ?? null;
            }
        }
        if (preg_match('/^[A-Z]+$/i', $column) === 1) {
            $columnIndex = 0;
            foreach (str_split(strtoupper($column)) as $letter) {
                $columnIndex = ($columnIndex * 26) + (ord($letter) - 64);
            }

            return $row[$headers[$columnIndex - 1] ?? ''] ?? null;
        }

        return null;
    }

    private function presentExcelTemplate(PayrollExcelTemplate $template): array
    {
        $template->loadMissing(['creator:id,name,email', 'entity:id,name,short_code']);
        $mappedRows = $template->mappings()
            ->orderBy('sort_order')
            ->orderBy('id')
            ->get()
            ->map(fn ($mapping) => $mapping->toArray())
            ->all();

        return array_merge($template->toArray(), [
            'mappings' => $mappedRows !== [] ? $mappedRows : (is_array($template->getAttribute('mappings')) ? $template->getAttribute('mappings') : []),
        ]);
    }

    private function refreshImportBatchCounts(PayrollImportBatch $batch): void
    {
        $rows = $batch->rows()->get(['row_number', 'status', 'errors']);
        $batch->update([
            'total_rows' => $rows->count(),
            'valid_rows' => $rows->whereIn('status', ['matched', 'warning'])->count(),
            'error_rows' => $rows->whereIn('status', ['error', 'unmatched'])->count(),
            'warning_rows' => $rows->where('status', 'warning')->count(),
            'validation_errors' => $rows
                ->filter(fn (PayrollImportRow $row) => ! empty($row->errors))
                ->map(fn (PayrollImportRow $row) => ['row' => $row->row_number, 'errors' => $row->errors])
                ->values()
                ->all(),
        ]);
    }

    /**
     * Preview monthly payroll cards with attendance, approved leaves, and approved overtime totals.
     *
     * GET /api/v1/payroll/monthly-summary
     */
    public function monthlySummary(Request $request): JsonResponse
    {
        $this->authorizeRole($request, self::HR_ROLES);

        $data = $request->validate([
            'month' => ['sometimes', 'regex:/^\d{4}-\d{2}$/'],
            'period_start' => ['sometimes', 'date_format:Y-m-d'],
            'period_end' => ['sometimes', 'date_format:Y-m-d', 'after_or_equal:period_start'],
            'employee_id' => ['sometimes', 'nullable', 'integer', 'exists:employees,id'],
            'entity_id' => ['sometimes', 'nullable', 'string'],
            'department_id' => ['sometimes', 'nullable', 'integer'],
        ]);

        if (! empty($data['period_start']) && ! empty($data['period_end'])) {
            $start = \Carbon\CarbonImmutable::parse($data['period_start']);
            $end = \Carbon\CarbonImmutable::parse($data['period_end']);
        } else {
            $month = $data['month'] ?? now()->format('Y-m');
            $start = \Carbon\CarbonImmutable::createFromFormat('Y-m', $month)->startOfMonth();
            $end = $start->endOfMonth();
        }

        $summary = $this->payrollService->getMonthlySummary(
            $start,
            $end,
            isset($data['employee_id']) ? (int) $data['employee_id'] : null,
            $data['entity_id'] ?? null,
            isset($data['department_id']) ? (int) $data['department_id'] : null
        );

        return response()->json(['data' => $summary]);
    }

    private function isFinancePayrollApprover(\App\Models\User $user): bool
    {
        $role = strtoupper(trim((string) $user->role));
        $emp = RoleAuthorization::resolveEmployee($user);
        $deptName = strtolower(trim((string) ($emp?->department?->name ?? '')));

        return in_array($role, ['FINANCE', 'FINANCE_HEAD', 'FINANCE_APPROVER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD'], true)
            && (str_contains($role, 'FINANCE') || str_contains($deptName, 'finance'));
    }

    /**
     * Authorize payroll reviewers/approvers: HR/Admin OR Finance Department/Business Head.
     */
    private function authorizePayrollApprover(Request $request): void
    {
        $user = $request->user();
        if (RoleAuthorization::isGlobalHrOrAdmin($user) || in_array($user->role, self::HR_ROLES, true)) {
            return;
        }

        abort_unless($this->isFinancePayrollApprover($user), 403, 'Only authorized Finance or HR/Admin approvers may perform this payroll action.');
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
