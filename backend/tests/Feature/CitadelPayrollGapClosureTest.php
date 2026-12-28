<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLoan;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\LeaveRequest;
use App\Models\LoanInstallment;
use App\Models\PayrollItem;
use App\Models\PayrollRun;
use App\Models\SalaryTemplate;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Citadel People Hub — Payroll Module Gap Closure, Formula Verification & Approval Flow Validation
 *
 * Covers every functional test case (Tests 1–7) and all regression scenarios required by
 * Sussan Afuwape's HR review notes and the authoritative December 2026 Citadel Payroll Template.
 */
class CitadelPayrollGapClosureTest extends TestCase
{
    use RefreshDatabase;

    private Entity $entity;

    private Department $department;

    private User $hrPreparer;

    private User $higherApprover;

    private User $regularEmployeeUser;

    private Employee $empA;

    private Employee $empB;

    private Employee $empC;

    private Employee $unassignedEmp;

    private SalaryTemplate $citadel300kTemplate;

    protected function setUp(): void
    {
        parent::setUp();

        $this->entity = Entity::create([
            'id' => 'entity-csog',
            'name' => 'The Citadel School of Government',
            'short_code' => 'CSOG',
            'currency' => 'NGN',
            'country_code' => 'NG',
            'is_active' => true,
        ]);

        $this->department = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'Academic & Administration',
            'code' => 'CSOG-ADM',
            'is_active' => true,
        ]);

        // 40% Basic (120,000) / 30% Housing (90,000) / 30% Transport (90,000) = 300,000 Gross
        $this->citadel300kTemplate = SalaryTemplate::create([
            'code' => 'CIT-300K',
            'name' => 'Citadel Standard 300k (40/30/30)',
            'pay_frequency' => 'monthly',
            'basic_salary' => 120000,
            'house_rent' => 90000,
            'conveyance_allowance' => 90000,
            'medical_allowance' => 0,
            'other_allowance' => 0,
            'provident_fund_percent' => 8,
            'tax_percent' => 0,
            'is_active' => true,
        ]);

        $this->empA = Employee::create([
            'staff_id' => 'CSOG/001',
            'full_name' => 'Adaeze Okafor',
            'first_name' => 'Adaeze',
            'last_name' => 'Okafor',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Senior Programme Officer',
            'employment_date' => '2025-01-10',
            'status' => 'Active',
        ]);

        $this->empB = Employee::create([
            'staff_id' => 'CSOG/002',
            'full_name' => 'Chinedu Balogun',
            'first_name' => 'Chinedu',
            'last_name' => 'Balogun',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Operations Officer',
            'employment_date' => '2025-02-01',
            'status' => 'Active',
        ]);

        $this->empC = Employee::create([
            'staff_id' => 'CSOG/003',
            'full_name' => 'Kemi Adeyemi',
            'first_name' => 'Kemi',
            'last_name' => 'Adeyemi',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Intern Analyst',
            'employment_date' => '2025-06-01',
            'status' => 'Active',
        ]);

        $this->unassignedEmp = Employee::create([
            'staff_id' => 'CSOG/004',
            'full_name' => 'Unassigned Staff',
            'first_name' => 'Unassigned',
            'last_name' => 'Staff',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Consultant',
            'employment_date' => '2025-08-01',
            'status' => 'Active',
        ]);

        foreach ([$this->empA, $this->empB, $this->empC] as $emp) {
            EmployeeSalaryTemplate::create([
                'employee_id' => $emp->id,
                'salary_template_id' => $this->citadel300kTemplate->id,
                'pay_frequency' => 'monthly',
                'basic_salary' => 120000,
                'house_rent' => 90000,
                'conveyance_allowance' => 90000,
                'medical_allowance' => 0,
                'other_allowance' => 0,
                'gross_salary' => 300000,
                'provident_fund_percent' => 8,
                'tax_percent' => 0,
                'effective_from' => '2026-01-01',
            ]);
        }

        $this->hrPreparer = User::create([
            'name' => 'Sussan Afuwape',
            'email' => 'sussan.hr@citadel.ng',
            'password' => Hash::make('SecretPassword123!'),
            'role' => 'HR_STAFF',
            'is_active' => true,
        ]);

        $this->higherApprover = User::create([
            'name' => 'Executive Finance Approver',
            'email' => 'approver@citadel.ng',
            'password' => Hash::make('SecretPassword123!'),
            'role' => 'PCCM_SUPER_ADMIN',
            'is_active' => true,
        ]);

        $this->regularEmployeeUser = User::create([
            'name' => 'Chinedu Balogun',
            'email' => 'chinedu@citadel.ng',
            'password' => Hash::make('SecretPassword123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->empB->staff_id,
            'is_active' => true,
        ]);
    }

    /**
     * TEST 1 (Part A): Exact parity check against Row 7 of the attached December 2026 Citadel Excel Template.
     *
     * Row 7 inputs: Basic=5, Housing=6, Transport=7 => Gross=18; Days=30/30; ETR=14.9071%; Loan=0; DevLevy=0.
     * Exact Excel outputs:
     *  - Earning Per Day (N7)       = 18 / 30           = 0.60
     *  - Month Gross (O7)           = 0.60 * 30         = 18.00
     *  - Total Gross w/ Leave (U7)  = 18.00 + 0.00      = 18.00
     *  - Monthly Pension (V7)       = (5+6+7) * 0.08    = 1.44
     *  - Monthly Tax PAYE (X7)      = 18 * 14.9071/100  = 2.68 (2.683278 rounded HALF_UP)
     *  - Total Deductions (AA7)     = 1.44 + 2.68       = 4.12
     *  - Monthly Net Salary (AB7)   = 18.00 - 4.12      = 13.88
     *  - Employer Pension (AC7)     = (5+6+7) * 0.10    = 1.80 (benefit, NOT deducted)
     *  - NSITF (AD7)                = 18.00 * 0.01      = 0.18 (benefit, NOT deducted)
     */
    public function test_1a_exact_parity_with_original_citadel_december_spreadsheet_row_7(): void
    {
        $excelSampleEmp = Employee::create([
            'staff_id' => 'CSOG/EXCEL7',
            'full_name' => 'Spreadsheet Parity',
            'first_name' => 'Parity',
            'last_name' => 'Spreadsheet',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Sample Row 7',
            'employment_date' => '2025-01-01',
            'status' => 'Active',
        ]);

        $tpl = SalaryTemplate::create([
            'code' => 'CIT-EXCEL7',
            'name' => 'Excel Row 7 Template',
            'pay_frequency' => 'monthly',
            'basic_salary' => 5,
            'house_rent' => 6,
            'conveyance_allowance' => 7,
            'provident_fund_percent' => 8,
            'tax_percent' => 0,
            'is_active' => true,
        ]);

        EmployeeSalaryTemplate::create([
            'employee_id' => $excelSampleEmp->id,
            'salary_template_id' => $tpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 5,
            'house_rent' => 6,
            'conveyance_allowance' => 7,
            'gross_salary' => 18,
            'provident_fund_percent' => 8,
            'tax_percent' => 0,
            'effective_from' => '2026-01-01',
        ]);

        $res = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'December 2026 Excel Parity',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'employee_ids' => [$excelSampleEmp->id],
            'employee_overrides' => [
                [
                    'employee_id' => $excelSampleEmp->id,
                    'days_worked' => 30,
                    'paye_etr' => 14.9071,
                ],
            ],
        ])->assertCreated();

        $item = $res->json('data.items.0');
        $this->assertEquals(5.00, (float) $item['basic_monthly']);
        $this->assertEquals(6.00, (float) $item['housing_monthly']);
        $this->assertEquals(7.00, (float) $item['transport_monthly']);
        $this->assertEquals(18.00, (float) $item['monthly_gross']);
        $this->assertEquals(30, (int) $item['days_in_month']);
        $this->assertEquals(30, (int) $item['days_worked']);
        $this->assertEquals(0.60, (float) $item['earning_per_day']);
        $this->assertEquals(18.00, (float) $item['month_gross']);
        $this->assertEquals(0.00, (float) $item['leave_allowance']);
        $this->assertEquals(18.00, (float) $item['total_gross_with_leave']);
        $this->assertEquals(1.44, (float) $item['provident_fund_deduction']);
        $this->assertEquals(0.00, (float) $item['voluntary_pension_deduction']);
        $this->assertEquals(14.9071, (float) $item['paye_etr']);
        $this->assertEquals(2.68, (float) $item['tax_deduction']);
        $this->assertEquals(0.00, (float) $item['loan_deduction']);
        $this->assertEquals(0.00, (float) $item['development_levy_deduction']);
        $this->assertEquals(4.12, (float) $item['total_deduction']);
        $this->assertEquals(13.88, (float) $item['net_payable']);
        $this->assertEquals(1.80, (float) $item['employer_pf_contribution']);
        $this->assertEquals(0.18, (float) $item['nsitf_contribution']);
    }

    /**
     * TEST 1 (Part B) & TEST 2: Full-month (30/30) and Partial-month (15/30) in the same payroll run,
     * plus custom 31-day month support (not hardcoded to 30) and individual employee run.
     */
    public function test_1b_and_2_full_month_and_partial_month_proration_calculations(): void
    {
        $res = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'November 2026 Payroll',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-11-01',
            'period_end' => '2026-11-30',
            'employee_ids' => [$this->empA->id, $this->empB->id],
            'employee_overrides' => [
                [
                    'employee_id' => $this->empA->id,
                    'days_worked' => 30,
                    'paye_etr' => 10,
                ],
                [
                    'employee_id' => $this->empB->id,
                    'days_worked' => 15,
                    'paye_etr' => 10,
                ],
            ],
        ])->assertCreated();

        $items = collect($res->json('data.items'))->keyBy('employee_id');

        // Employee A: Full month (30/30) on ₦300,000
        $itemA = $items[$this->empA->id];
        $this->assertEquals(300000.00, (float) $itemA['monthly_gross']);
        $this->assertEquals(30, (int) $itemA['days_in_month']);
        $this->assertEquals(30, (int) $itemA['days_worked']);
        $this->assertEquals(10000.00, (float) $itemA['earning_per_day']);
        $this->assertEquals(300000.00, (float) $itemA['month_gross']);
        $this->assertEquals(300000.00, (float) $itemA['total_gross_with_leave']);
        $this->assertEquals(24000.00, (float) $itemA['provident_fund_deduction']); // 8% of 300k
        $this->assertEquals(30000.00, (float) $itemA['tax_deduction']); // 10% ETR * 300k
        $this->assertEquals(54000.00, (float) $itemA['total_deduction']);
        $this->assertEquals(246000.00, (float) $itemA['net_payable']);
        $this->assertEquals(30000.00, (float) $itemA['employer_pf_contribution']); // 10% of 300k
        $this->assertEquals(3000.00, (float) $itemA['nsitf_contribution']); // 1% of 300k

        // Employee B: Partial month (15/30) on ₦300,000
        $itemB = $items[$this->empB->id];
        $this->assertEquals(300000.00, (float) $itemB['monthly_gross']);
        $this->assertEquals(30, (int) $itemB['days_in_month']);
        $this->assertEquals(15, (int) $itemB['days_worked']);
        $this->assertEquals(10000.00, (float) $itemB['earning_per_day']);
        $this->assertEquals(150000.00, (float) $itemB['month_gross']);
        $this->assertEquals(150000.00, (float) $itemB['total_gross_with_leave']);
        $this->assertEquals(12000.00, (float) $itemB['provident_fund_deduction']); // 8% of 150k
        $this->assertEquals(15000.00, (float) $itemB['tax_deduction']); // 10% ETR * 150k
        $this->assertEquals(27000.00, (float) $itemB['total_deduction']);
        $this->assertEquals(123000.00, (float) $itemB['net_payable']);
        $this->assertEquals(15000.00, (float) $itemB['employer_pf_contribution']); // 10% of 150k
        $this->assertEquals(1500.00, (float) $itemB['nsitf_contribution']); // 1% of 150k

        // Verify 31-day calendar month is NOT hardcoded to 30
        $octRes = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'October 2026 Individual Run',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'period_start' => '2026-10-01',
            'period_end' => '2026-10-31',
            'employee_id' => $this->empC->id,
        ])->assertCreated();

        $this->assertCount(1, $octRes->json('data.items'));
        $this->assertEquals(31, (int) $octRes->json('data.days_in_month'));
        $this->assertEquals(31, (int) $octRes->json('data.items.0.days_in_month'));
        $this->assertEquals(31, (int) $octRes->json('data.items.0.days_worked'));
        $this->assertEquals(9677.42, (float) $octRes->json('data.items.0.earning_per_day')); // 300000 / 31
    }

    /**
     * TEST 3: Qualifying leave allowance eligibility, formula cascade, non-qualifying rejection,
     * and duplicate leave allowance prevention.
     */
    public function test_3_leave_allowance_applies_only_with_qualifying_leave_and_blocks_duplicates(): void
    {
        $approvedLeave = LeaveRequest::create([
            'employee_id' => $this->empA->id,
            'employee_staff_id' => $this->empA->staff_id,
            'employee_name' => $this->empA->full_name,
            'entity_name' => $this->entity->name,
            'department_name' => $this->department->name,
            'leave_type' => 'Annual Leave',
            'start_date' => '2026-12-07',
            'end_date' => '2026-12-18',
            'total_days' => 10,
            'reason' => 'Annual vacation',
            'status' => 'Approved',
            'applied_date' => '2026-11-25',
        ]);

        // Employee B only has a Pending leave request — must NOT qualify
        LeaveRequest::create([
            'employee_id' => $this->empB->id,
            'employee_staff_id' => $this->empB->staff_id,
            'employee_name' => $this->empB->full_name,
            'entity_name' => $this->entity->name,
            'department_name' => $this->department->name,
            'leave_type' => 'Annual Leave',
            'start_date' => '2026-12-10',
            'end_date' => '2026-12-15',
            'total_days' => 4,
            'reason' => 'Pending request',
            'status' => 'Pending',
            'applied_date' => '2026-11-28',
        ]);

        $runRes = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'December 2026 Payroll',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'employee_ids' => [$this->empA->id, $this->empB->id],
        ])->assertCreated();

        $runId = $runRes->json('data.id');
        $showRes = $this->actingAs($this->hrPreparer)->getJson("/api/v1/payroll/runs/{$runId}")->assertOk();
        $items = collect($showRes->json('data.items'))->keyBy('employee_id');

        $this->assertTrue((bool) $items[$this->empA->id]['has_qualifying_leave']);
        $this->assertFalse((bool) $items[$this->empB->id]['has_qualifying_leave']);

        // HR enters ₦50,000 leave allowance + 10% ETR on qualifying Employee A
        $itemAId = $items[$this->empA->id]['id'];
        $updateRes = $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$itemAId}", [
            'leave_allowance' => 50000,
            'paye_etr' => 10,
        ])->assertOk();

        $updatedA = $updateRes->json('data');
        $this->assertEquals(300000.00, (float) $updatedA['month_gross']);
        $this->assertEquals(50000.00, (float) $updatedA['leave_allowance']);
        $this->assertEquals($approvedLeave->id, (int) $updatedA['leave_request_id']);
        $this->assertEquals(350000.00, (float) $updatedA['total_gross_with_leave']); // O + T
        $this->assertEquals(24000.00, (float) $updatedA['provident_fund_deduction']); // 8% of BHT (300k)
        $this->assertEquals(35000.00, (float) $updatedA['tax_deduction']); // 10% of U (350k)
        $this->assertEquals(59000.00, (float) $updatedA['total_deduction']); // 24k + 35k
        $this->assertEquals(291000.00, (float) $updatedA['net_payable']); // 350k - 59k
        $this->assertEquals(3000.00, (float) $updatedA['nsitf_contribution']); // 1% of Month Gross (300k, excluding leave)

        // Employee B (Pending leave only) attempting leave allowance MUST be rejected with 422
        $itemBId = $items[$this->empB->id]['id'];
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$itemBId}", [
            'leave_allowance' => 25000,
        ])->assertStatus(422)->assertJsonValidationErrors(['leave_allowance']);

        // Duplicate leave allowance in another active payroll run for the same leave/month MUST be blocked
        $secondRun = PayrollRun::create([
            'pay_frequency' => 'monthly',
            'entity_id' => $this->entity->id,
            'currency' => 'NGN',
            'run_type' => 'regular',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'payroll_year' => 2026,
            'payroll_month' => 12,
            'period_label' => 'December 2026 Supplementary',
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'status' => 'draft',
            'created_by' => $this->hrPreparer->id,
        ]);

        $dupItem = PayrollItem::create([
            'payroll_run_id' => $secondRun->id,
            'employee_id' => $this->empA->id,
            'pay_frequency' => 'monthly',
            'currency' => 'NGN',
            'basic_monthly' => 120000,
            'housing_monthly' => 90000,
            'transport_monthly' => 90000,
            'monthly_gross' => 300000,
            'days_in_month' => 30,
            'days_worked' => 30,
            'earning_per_day' => 10000,
            'month_gross' => 300000,
            'leave_allowance' => 0,
            'total_gross_with_leave' => 300000,
            'basic_salary' => 120000,
            'allowance_total' => 180000,
            'total_deduction' => 24000,
            'net_payable' => 276000,
            'payment_status' => 'pending',
        ]);

        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$secondRun->id}/items/{$dupItem->id}", [
            'leave_allowance' => 50000,
        ])->assertStatus(422)->assertJsonValidationErrors(['leave_allowance']);
    }

    /**
     * TEST 4: Different ETR values on identical salaries (including 0% PAYE-exempt staff).
     */
    public function test_4_different_etr_values_produce_distinct_paye_on_identical_salaries(): void
    {
        $res = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'December 2026 ETR Test',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'employee_ids' => [$this->empA->id, $this->empB->id, $this->empC->id],
            'employee_overrides' => [
                ['employee_id' => $this->empA->id, 'paye_etr' => 8.0],
                ['employee_id' => $this->empB->id, 'paye_etr' => 15.0],
                ['employee_id' => $this->empC->id, 'paye_etr' => 0.0], // PAYE-exempt
            ],
        ])->assertCreated();

        $items = collect($res->json('data.items'))->keyBy('employee_id');

        $this->assertEquals(24000.00, (float) $items[$this->empA->id]['tax_deduction']); // 8% of 300k
        $this->assertEquals(8.0, (float) $items[$this->empA->id]['paye_etr']);

        $this->assertEquals(45000.00, (float) $items[$this->empB->id]['tax_deduction']); // 15% of 300k
        $this->assertEquals(15.0, (float) $items[$this->empB->id]['paye_etr']);

        $this->assertEquals(0.00, (float) $items[$this->empC->id]['tax_deduction']); // 0% exempt
        $this->assertEquals(0.0, (float) $items[$this->empC->id]['paye_etr']);
    }

    /**
     * TEST 5 & TEST 6: Voluntary pension, Loan deduction, Development levy, and separate Employer Benefits
     * (Employer Pension + NSITF never deducted from employee Net Pay).
     */
    public function test_5_and_6_voluntary_pension_loan_dev_levy_and_separate_employer_benefits(): void
    {
        $loan = EmployeeLoan::create([
            'employee_id' => $this->empA->id,
            'loan_reference' => 'LN-CSOG-2026-001',
            'principal_amount' => 150000,
            'interest_rate_percent' => 0,
            'installment_count' => 10,
            'installment_amount' => 15000,
            'issued_date' => '2026-10-01',
            'first_installment_date' => '2026-12-01',
            'status' => 'active',
        ]);

        LoanInstallment::create([
            'employee_loan_id' => $loan->id,
            'installment_no' => 1,
            'due_date' => '2026-12-15',
            'amount' => 15000,
            'paid_amount' => 0,
            'status' => 'pending',
        ]);

        $res = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'December 2026 Deductions & Benefits',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'employee_ids' => [$this->empA->id],
            'employee_overrides' => [
                [
                    'employee_id' => $this->empA->id,
                    'days_worked' => 30,
                    'paye_etr' => 10.0,
                    'voluntary_pension_deduction' => 10000,
                    'development_levy_deduction' => 500,
                ],
            ],
        ])->assertCreated();

        $item = $res->json('data.items.0');

        // Employee deductions = Pension (24,000) + Voluntary Pension (10,000) + PAYE (30,000) + Loan (15,000) + Dev Levy (500) = 79,500
        $this->assertEquals(24000.00, (float) $item['provident_fund_deduction']);
        $this->assertEquals(10000.00, (float) $item['voluntary_pension_deduction']);
        $this->assertEquals(30000.00, (float) $item['tax_deduction']);
        $this->assertEquals(15000.00, (float) $item['loan_deduction']);
        $this->assertEquals(500.00, (float) $item['development_levy_deduction']);
        $this->assertEquals(79500.00, (float) $item['total_deduction']);

        // Net Pay = 300,000 - 79,500 = 220,500 (Employer Pension 30,000 & NSITF 3,000 NOT deducted!)
        $this->assertEquals(220500.00, (float) $item['net_payable']);

        // Separate Employer Benefits
        $this->assertEquals(30000.00, (float) $item['employer_pf_contribution']);
        $this->assertEquals(3000.00, (float) $item['nsitf_contribution']);
    }

    /**
     * TEST 7: Full approval workflow preservation + anti-self-approval + unauthorized guard +
     * post-approval immutability + rejection round-trip.
     */
    public function test_7_approval_workflow_self_approval_prevention_and_post_approval_immutability(): void
    {
        $runRes = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'December 2026 Approval Flow',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'employee_ids' => [$this->empA->id],
        ])->assertCreated();

        $runId = $runRes->json('data.id');
        $itemId = $runRes->json('data.items.0.id');

        // HR edits draft before submission
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$itemId}", [
            'days_worked' => 20,
            'paye_etr' => 12.5,
        ])->assertOk()
            ->assertJsonPath('data.days_worked', 20);

        // Reopen before approval: edited values persisted
        $reopenedDraft = $this->actingAs($this->hrPreparer)->getJson("/api/v1/payroll/runs/{$runId}")->assertOk();
        $this->assertEquals(20, (int) $reopenedDraft->json('data.items.0.days_worked'));
        $this->assertEquals(12.5, (float) $reopenedDraft->json('data.items.0.paye_etr'));
        $this->assertEquals(200000.00, (float) $reopenedDraft->json('data.items.0.month_gross'));
        $this->assertEquals(25000.00, (float) $reopenedDraft->json('data.items.0.tax_deduction'));

        // HR submits payroll for higher-level approval
        $this->actingAs($this->hrPreparer)
            ->postJson("/api/v1/payroll/runs/{$runId}/submit")
            ->assertOk()
            ->assertJsonPath('data.status', 'pending_approval');

        // Submitted run cannot be edited
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$itemId}", [
            'days_worked' => 25,
        ])->assertStatus(422);

        // Preparer CANNOT self-approve (403 enforced on backend)
        $this->actingAs($this->hrPreparer)
            ->postJson("/api/v1/payroll/runs/{$runId}/approve")
            ->assertForbidden();

        // Unauthorized regular employee CANNOT approve (403)
        $this->actingAs($this->regularEmployeeUser)
            ->postJson("/api/v1/payroll/runs/{$runId}/approve")
            ->assertForbidden();

        // Higher approver can reject back to draft with audit reason
        $this->actingAs($this->higherApprover)
            ->postJson("/api/v1/payroll/runs/{$runId}/reject", ['reason' => 'Verify ETR for December'])
            ->assertOk()
            ->assertJsonPath('data.status', 'draft')
            ->assertJsonPath('data.rejection_reason', 'Verify ETR for December');

        // HR updates ETR and resubmits
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$itemId}", [
            'paye_etr' => 11.0,
        ])->assertOk();

        $this->actingAs($this->hrPreparer)
            ->postJson("/api/v1/payroll/runs/{$runId}/submit")
            ->assertOk()
            ->assertJsonPath('data.status', 'pending_approval');

        // Distinct higher approver approves
        $this->actingAs($this->higherApprover)
            ->postJson("/api/v1/payroll/runs/{$runId}/approve")
            ->assertOk()
            ->assertJsonPath('data.status', 'approved');

        // Approved run is immutable — edit, add, and remove MUST fail with 422
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$itemId}", [
            'days_worked' => 30,
        ])->assertStatus(422);

        $this->actingAs($this->hrPreparer)->postJson("/api/v1/payroll/runs/{$runId}/items", [
            'employee_id' => $this->empB->id,
        ])->assertStatus(422);

        $this->actingAs($this->hrPreparer)->deleteJson("/api/v1/payroll/runs/{$runId}/items/{$itemId}")
            ->assertStatus(422);

        // Finalize approved run
        $this->actingAs($this->higherApprover)
            ->postJson("/api/v1/payroll/runs/{$runId}/finalize")
            ->assertOk()
            ->assertJsonPath('data.status', 'processed');

        // Reopen after approval/finalization — historical values remain preserved
        $reopenedFinal = $this->actingAs($this->hrPreparer)->getJson("/api/v1/payroll/runs/{$runId}")->assertOk();
        $this->assertEquals(20, (int) $reopenedFinal->json('data.items.0.days_worked'));
        $this->assertEquals(11.0, (float) $reopenedFinal->json('data.items.0.paye_etr'));
        $this->assertEquals(22000.00, (float) $reopenedFinal->json('data.items.0.tax_deduction'));
    }

    /**
     * REGRESSION SUITE: Zero days worked, negative days, exceeding days, invalid ETR,
     * unassigned employee, duplicate employee, add/remove on draft, and two-period historical isolation.
     */
    public function test_regression_edge_cases_validation_and_historical_period_isolation(): void
    {
        // Unassigned employee rejected on run generation
        $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'Unassigned Guard',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-11-01',
            'period_end' => '2026-11-30',
            'employee_ids' => [$this->unassignedEmp->id],
        ])->assertStatus(422);

        // Duplicate employee_ids rejected on generation
        $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'Duplicate Guard',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-11-01',
            'period_end' => '2026-11-30',
            'employee_ids' => [$this->empA->id, $this->empA->id],
        ])->assertStatus(422);

        // Generate valid Period 1 (November 2026) with empA
        $novRes = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'November 2026',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-11-01',
            'period_end' => '2026-11-30',
            'employee_ids' => [$this->empA->id],
        ])->assertCreated();

        $novRunId = $novRes->json('data.id');
        $novItemId = $novRes->json('data.items.0.id');

        // Zero days worked (0/30) yields zero prorated gross, pension, PAYE, net, employer benefits
        $zeroRes = $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$novRunId}/items/{$novItemId}", [
            'days_worked' => 0,
            'paye_etr' => 10,
        ])->assertOk();
        $this->assertEquals(0, (int) $zeroRes->json('data.days_worked'));
        $this->assertEquals(0.00, (float) $zeroRes->json('data.month_gross'));
        $this->assertEquals(0.00, (float) $zeroRes->json('data.provident_fund_deduction'));
        $this->assertEquals(0.00, (float) $zeroRes->json('data.tax_deduction'));
        $this->assertEquals(0.00, (float) $zeroRes->json('data.net_payable'));
        $this->assertEquals(0.00, (float) $zeroRes->json('data.employer_pf_contribution'));
        $this->assertEquals(0.00, (float) $zeroRes->json('data.nsitf_contribution'));

        // Invalid negative days -> 422
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$novRunId}/items/{$novItemId}", [
            'days_worked' => -1,
        ])->assertStatus(422);

        // Days exceeding payroll period (31 in a 30-day month) -> 422
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$novRunId}/items/{$novItemId}", [
            'days_worked' => 31,
        ])->assertStatus(422);

        // Invalid ETR (< 0 or > 100) -> 422
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$novRunId}/items/{$novItemId}", [
            'paye_etr' => -5,
        ])->assertStatus(422);
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$novRunId}/items/{$novItemId}", [
            'paye_etr' => 105,
        ])->assertStatus(422);

        // Add duplicate employee to draft run -> 422
        $this->actingAs($this->hrPreparer)->postJson("/api/v1/payroll/runs/{$novRunId}/items", [
            'employee_id' => $this->empA->id,
        ])->assertStatus(422);

        // Add unassigned employee to draft run -> 422
        $this->actingAs($this->hrPreparer)->postJson("/api/v1/payroll/runs/{$novRunId}/items", [
            'employee_id' => $this->unassignedEmp->id,
        ])->assertStatus(422);

        // Add eligible empB with partial days (15/30), then remove empB
        $addedB = $this->actingAs($this->hrPreparer)->postJson("/api/v1/payroll/runs/{$novRunId}/items", [
            'employee_id' => $this->empB->id,
            'days_worked' => 15,
        ])->assertCreated();
        $this->assertEquals(150000.00, (float) $addedB->json('data.month_gross'));

        $addedBId = $addedB->json('data.id');
        $this->actingAs($this->hrPreparer)->deleteJson("/api/v1/payroll/runs/{$novRunId}/items/{$addedBId}")
            ->assertOk();

        // Restore empA to 30 days & 9% ETR, approve & finalize November run
        $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$novRunId}/items/{$novItemId}", [
            'days_worked' => 30,
            'paye_etr' => 9.0,
        ])->assertOk();
        $this->actingAs($this->hrPreparer)->postJson("/api/v1/payroll/runs/{$novRunId}/submit")->assertOk();
        $this->actingAs($this->higherApprover)->postJson("/api/v1/payroll/runs/{$novRunId}/approve")->assertOk();
        $this->actingAs($this->higherApprover)->postJson("/api/v1/payroll/runs/{$novRunId}/finalize")->assertOk();

        // Generate Period 2 (December 2026) with different ETR (14%) & partial days (20/30)
        $decRes = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'December 2026',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-30',
            'employee_ids' => [$this->empA->id],
            'employee_overrides' => [
                ['employee_id' => $this->empA->id, 'days_worked' => 20, 'paye_etr' => 14.0],
            ],
        ])->assertCreated();

        $this->assertEquals(20, (int) $decRes->json('data.items.0.days_worked'));
        $this->assertEquals(14.0, (float) $decRes->json('data.items.0.paye_etr'));
        $this->assertEquals(28000.00, (float) $decRes->json('data.items.0.tax_deduction'));

        // Verify Period 1 (November) historical snapshot remained completely untouched!
        $novSnapshot = $this->actingAs($this->hrPreparer)->getJson("/api/v1/payroll/runs/{$novRunId}")->assertOk();
        $this->assertEquals(30, (int) $novSnapshot->json('data.items.0.days_worked'));
        $this->assertEquals(9.0, (float) $novSnapshot->json('data.items.0.paye_etr'));
        $this->assertEquals(27000.00, (float) $novSnapshot->json('data.items.0.tax_deduction'));
        $this->assertEquals('processed', $novSnapshot->json('data.status'));
    }

    /**
     * GAP 1 REGRESSION: Mid-month new hire and mid-month resignation automatically prorated
     * within the same payroll period, and HR can subsequently adjust days worked, ETR, and leave allowance.
     */
    public function test_mid_month_new_hire_and_mid_month_resignation_proration_and_post_generation_edits(): void
    {
        $newHire = Employee::create([
            'staff_id' => 'CSOG/NEW01',
            'full_name' => 'Tunde Bakare',
            'first_name' => 'Tunde',
            'last_name' => 'Bakare',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'New Analyst',
            'employment_date' => '2026-11-16', // 15 days in 30-day Nov (Nov 16..30)
            'status' => 'Active',
        ]);

        $resigningStaff = Employee::create([
            'staff_id' => 'CSOG/EXIT01',
            'full_name' => 'Ngozi Eze',
            'first_name' => 'Ngozi',
            'last_name' => 'Eze',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Exiting Officer',
            'employment_date' => '2024-01-10',
            'termination_date' => '2026-11-10', // 10 days in 30-day Nov (Nov 1..10)
            'status' => 'Resigned',
        ]);

        foreach ([$newHire, $resigningStaff] as $emp) {
            EmployeeSalaryTemplate::create([
                'employee_id' => $emp->id,
                'salary_template_id' => $this->citadel300kTemplate->id,
                'pay_frequency' => 'monthly',
                'basic_salary' => 120000,
                'house_rent' => 90000,
                'conveyance_allowance' => 90000,
                'gross_salary' => 300000,
                'provident_fund_percent' => 8,
                'tax_percent' => 0,
                'effective_from' => '2026-01-01',
            ]);
        }

        $res = $this->actingAs($this->hrPreparer)->postJson('/api/v1/payroll/runs', [
            'entity_id' => $this->entity->id,
            'period_label' => 'November 2026 Joiners & Leavers',
            'pay_frequency' => 'monthly',
            'calculation_mode' => 'citadel_template',
            'days_in_month' => 30,
            'period_start' => '2026-11-01',
            'period_end' => '2026-11-30',
            'employee_ids' => [$newHire->id, $resigningStaff->id],
        ])->assertCreated();

        $items = collect($res->json('data.items'))->keyBy('employee_id');

        // Mid-month new hire (Nov 16..30 = 15 days of 30) -> Month Gross = ₦150,000
        $this->assertEquals(15, (int) $items[$newHire->id]['days_worked']);
        $this->assertEquals(150000.00, (float) $items[$newHire->id]['month_gross']);

        // Mid-month resignation (Nov 1..10 = 10 days of 30) -> Month Gross = ₦100,000
        $this->assertEquals(10, (int) $items[$resigningStaff->id]['days_worked']);
        $this->assertEquals(100000.00, (float) $items[$resigningStaff->id]['month_gross']);

        // HR edits exiting staff's days worked (12) and ETR (5%) post-generation
        $runId = $res->json('data.id');
        $exitItemId = $items[$resigningStaff->id]['id'];
        $edited = $this->actingAs($this->hrPreparer)->patchJson("/api/v1/payroll/runs/{$runId}/items/{$exitItemId}", [
            'days_worked' => 12,
            'paye_etr' => 5.0,
        ])->assertOk();

        $this->assertEquals(12, (int) $edited->json('data.days_worked'));
        $this->assertEquals(120000.00, (float) $edited->json('data.month_gross'));
        $this->assertEquals(6000.00, (float) $edited->json('data.tax_deduction')); // 5% of 120k
    }
}
