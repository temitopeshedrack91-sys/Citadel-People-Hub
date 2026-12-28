<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\OffboardingRequest;
use App\Models\Overtime;
use App\Models\PayrollItem;
use App\Models\PayrollRun;
use App\Models\SalaryTemplate;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Phase B Remediation Verification Suite:
 * - PAY-01: Single authoritative App\Domain\Payroll\Engine\PayrollCalculator driving both Payroll Runs & Monthly Summary
 * - PAY-02: Multi-country entity currency/jurisdiction, DB-backed statutory tax rules (GET/PUT/verify),
 *           Legal+Finance verification guard before finalization, currency-aware overtime & explicit FX conversion
 * - PAY-03: Offboarding finalization persists termination_date, creates proration record, includes mid-period exit in final month only,
 *           and excludes terminated staff from subsequent pay periods
 */
class PhaseBPayrollConsolidationTest extends TestCase
{
    use RefreshDatabase;

    private Entity $ngEntity;

    private Entity $ghEntity;

    private Department $ngDept;

    private Department $ghDept;

    private Employee $ngEmployee;

    private Employee $ghEmployee;

    private User $hrUser;

    private User $financeApprover;

    protected function setUp(): void
    {
        parent::setUp();

        $this->ngEntity = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'tax_rule_set_code' => 'NG-PITA-2020',
            'is_active' => true,
        ]);

        $this->ghEntity = Entity::create([
            'id' => 'entity-ghana',
            'name' => 'Citadel Ghana Mission',
            'short_code' => 'CGH',
            'country_code' => 'GH',
            'currency' => 'GHS',
            'timezone' => 'Africa/Accra',
            'tax_rule_set_code' => null,
            'is_active' => true,
        ]);

        $this->ngDept = Department::create([
            'entity_id' => $this->ngEntity->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->ghDept = Department::create([
            'entity_id' => $this->ghEntity->id,
            'name' => 'Accra Operations',
            'code' => 'CGH-OPS',
            'is_active' => true,
        ]);

        $this->ngEmployee = Employee::create([
            'staff_id' => 'CGCC-010',
            'full_name' => 'Chinedu Okafor',
            'first_name' => 'Chinedu',
            'last_name' => 'Okafor',
            'email' => 'chinedu@citadel.ng',
            'entity_id' => $this->ngEntity->id,
            'department_id' => $this->ngDept->id,
            'job_title' => 'Senior Engineer',
            'employment_date' => '2025-01-01',
            'status' => 'Confirmed',
        ]);

        $this->ghEmployee = Employee::create([
            'staff_id' => 'CGH-001',
            'full_name' => 'Kwame Mensah',
            'first_name' => 'Kwame',
            'last_name' => 'Mensah',
            'email' => 'kwame@citadel.ng',
            'entity_id' => $this->ghEntity->id,
            'department_id' => $this->ghDept->id,
            'job_title' => 'Country Coordinator',
            'employment_date' => '2025-06-01',
            'status' => 'Confirmed',
        ]);

        $this->hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'PCCM_SUPER_ADMIN',
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        $this->financeApprover = User::create([
            'name' => 'Finance Controller',
            'email' => 'finance@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'ADMIN',
            'is_active' => true,
            'registration_status' => 'active',
        ]);
    }

    public function test_pay01_and_pay02_db_tax_rules_verification_gate_and_preview_run_reconciliation(): void
    {
        // 1. Seed & list DB-backed tax rules
        $rulesResp = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/payroll/tax-rules')
            ->assertOk();

        $pitaRule = collect($rulesResp->json('data'))->firstWhere('code', 'NG-PITA-2020');
        $this->assertNotNull($pitaRule);
        $this->assertFalse($pitaRule['is_fully_verified']);

        // 2. Assign salary structure to Nigerian employee (Basic 400k, Housing 200k, Transport 100k => BHT = 700k)
        $tmpl = SalaryTemplate::create([
            'name' => 'NG Senior Band',
            'code' => 'NG-SR',
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 200000,
            'conveyance_allowance' => 100000,
            'provident_fund_percent' => 8,
            'tax_percent' => 0,
        ]);
        EmployeeSalaryTemplate::create([
            'employee_id' => $this->ngEmployee->id,
            'salary_template_id' => $tmpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 200000,
            'conveyance_allowance' => 100000,
            'gross_salary' => 700000,
            'provident_fund_percent' => 8,
            'tax_percent' => 0,
            'effective_from' => '2026-01-01',
        ]);

        // 3. Monthly Summary & Generated Payroll Run MUST reconcile identically through PayrollCalculator!
        $summaryRow = collect(
            $this->actingAs($this->hrUser)
                ->getJson('/api/v1/payroll/monthly-summary?month=2026-11&employee_id='.$this->ngEmployee->id)
                ->assertOk()
                ->json('data')
        )->first();

        $runId = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'period_label' => 'November 2026 CGCC Statutory',
                'entity_id' => 'CGCC',
            ])
            ->assertCreated()
            ->json('data.id');

        $item = PayrollItem::where('payroll_run_id', $runId)->where('employee_id', $this->ngEmployee->id)->firstOrFail();

        // Exact reconciliation between Monthly Preview and Payroll Run
        $this->assertEquals((float) $summaryRow['payeTax'], (float) $item->tax_deduction);
        $this->assertEquals((float) $summaryRow['pensionEmployee'], (float) $item->provident_fund_deduction);
        $this->assertEquals((float) $summaryRow['nhfDeduction'], (float) $item->nhf_deduction);
        $this->assertEquals((float) $summaryRow['estimatedNet'], (float) $item->net_payable);
        $this->assertEquals('NG-PITA-2020', $item->tax_rule_code);
        $this->assertEquals(56000.00, (float) $item->provident_fund_deduction); // 8% of 700k BHT
        $this->assertEquals(70000.00, (float) $item->employer_pf_contribution); // 10% of 700k BHT
        $this->assertEquals(10000.00, (float) $item->nhf_deduction); // 2.5% of 400k Basic
        $this->assertEquals(7000.00, (float) $item->nsitf_contribution); // 1% of 700k Gross

        // 4. Submit & Approve run -> Finalization MUST block on unverified statutory rule set unless verified!
        $this->actingAs($this->hrUser)->postJson("/api/v1/payroll/runs/{$runId}/submit")->assertOk();
        $this->actingAs($this->financeApprover)->postJson("/api/v1/payroll/runs/{$runId}/approve")->assertOk();

        $this->actingAs($this->financeApprover)
            ->postJson("/api/v1/payroll/runs/{$runId}/finalize")
            ->assertStatus(422);

        // 5. Verify NG-PITA-2020 by Legal + Finance -> Finalization now succeeds!
        $this->actingAs($this->financeApprover)
            ->postJson('/api/v1/payroll/tax-rules/NG-PITA-2020/verify', [
                'verified_by_legal' => true,
                'verified_by_finance' => true,
                'notes' => 'Signed off by Citadel Tax Counsel & CFO for FY2026',
            ])
            ->assertOk();

        $this->actingAs($this->financeApprover)
            ->postJson("/api/v1/payroll/runs/{$runId}/finalize")
            ->assertOk()
            ->assertJsonPath('data.status', 'processed');
    }

    public function test_pay02_non_ngn_entity_overtime_and_explicit_fx_conversion(): void
    {
        $tmpl = SalaryTemplate::create([
            'name' => 'Ghana Coordinator Band',
            'code' => 'GH-01',
            'pay_frequency' => 'monthly',
            'basic_salary' => 12000,
            'house_rent' => 3000,
            'provident_fund_percent' => 5.5,
            'tax_percent' => 10,
        ]);
        EmployeeSalaryTemplate::create([
            'employee_id' => $this->ghEmployee->id,
            'salary_template_id' => $tmpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 12000,
            'house_rent' => 3000,
            'gross_salary' => 15000,
            'provident_fund_percent' => 5.5,
            'tax_percent' => 10,
            'effective_from' => '2026-01-01',
        ]);

        // Native GHS overtime (must be included — previously dropped by hardcoded NGN filter!)
        Overtime::create([
            'employee_id' => $this->ghEmployee->id,
            'date' => '2026-11-10',
            'hours' => 4,
            'rate' => 100,
            'currency' => 'GHS',
            'status' => 'approved',
        ]);

        // Foreign USD overtime with explicit FX rate (USD -> GHS @ 15.0 => 2 * 50 * 15 = 1,500 GHS)
        Overtime::create([
            'employee_id' => $this->ghEmployee->id,
            'date' => '2026-11-12',
            'hours' => 2,
            'rate' => 50,
            'currency' => 'USD',
            'fx_rate_to_payroll' => 15.0,
            'status' => 'approved',
        ]);

        $runResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'period_label' => 'November 2026 Ghana Payroll',
                'entity_id' => 'CGH',
            ])
            ->assertCreated();

        $this->assertEquals('GHS', $runResp->json('data.currency'));
        $item = PayrollItem::where('payroll_run_id', $runResp->json('data.id'))
            ->where('employee_id', $this->ghEmployee->id)
            ->firstOrFail();

        $this->assertEquals('GHS', $item->currency);
        // 400 GHS native + 1,500 GHS converted USD = 1,900 GHS total overtime
        $this->assertEquals(1900.00, (float) $item->overtime_amount);
        $this->assertCount(1, $item->snapshot_payload['fx_conversions'] ?? []);
    }

    public function test_pay03_offboarding_persists_termination_date_and_prorates_final_month_only(): void
    {
        $tmpl = SalaryTemplate::create([
            'name' => 'Exit Proration Band',
            'code' => 'EX-01',
            'pay_frequency' => 'monthly',
            'basic_salary' => 600000,
            'house_rent' => 0,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
        ]);
        EmployeeSalaryTemplate::create([
            'employee_id' => $this->ghEmployee->id,
            'salary_template_id' => $tmpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 600000,
            'gross_salary' => 600000,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
            'effective_from' => '2026-01-01',
        ]);

        // Create cleared offboarding request with last working day Nov 15, 2026 (15 / 30 days = 50%!)
        $exit = OffboardingRequest::create([
            'employee_id' => $this->ghEmployee->id,
            'resignation_date' => '2026-10-15',
            'proposed_last_day' => '2026-11-15',
            'notice_period_days' => 31,
            'notice_compliant' => true,
            'reason' => 'Relocation',
            'manager_endorsed' => true,
            'hr_verified' => true,
            'exit_interview' => ['date' => '2026-11-10', 'time' => '10:00', 'mode' => 'In-Person', 'interviewer' => 'HR'],
            'clearances' => ['it' => true, 'facilities' => true, 'finance' => true, 'hr' => true],
            'status' => 'CLEARANCE_IN_PROGRESS',
            'version' => 1,
        ]);

        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/offboarding/requests/{$exit->id}/finalize")
            ->assertOk();

        $this->ghEmployee->refresh();
        $this->assertEquals('Resigned', $this->ghEmployee->status);
        $this->assertEquals('2026-11-15', $this->ghEmployee->termination_date?->format('Y-m-d'));

        // November payroll MUST include the exiting employee prorated to 15/30 = 300,000.00!
        $novRun = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'entity_id' => 'CGH',
            ])
            ->assertCreated();

        $novItem = PayrollItem::where('payroll_run_id', $novRun->json('data.id'))
            ->where('employee_id', $this->ghEmployee->id)
            ->firstOrFail();
        $this->assertEquals(300000.00, (float) $novItem->basic_salary);
        $this->assertEquals(0.5, (float) $novItem->proration_factor);

        // December payroll (AFTER termination_date) MUST NOT include the resigned employee!
        $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-12-01',
                'period_end' => '2026-12-31',
                'entity_id' => 'CGH',
            ])
            ->assertStatus(422); // No active/exiting employees in CGH for December
    }
}
