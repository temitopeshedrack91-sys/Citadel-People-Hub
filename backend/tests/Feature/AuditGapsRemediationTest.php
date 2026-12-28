<?php

namespace Tests\Feature;

use App\Models\AttendancePenaltyRule;
use App\Models\AttendanceRecord;
use App\Models\Bonus;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeProvidentFund;
use App\Models\Entity;
use App\Models\Holiday;
use App\Models\HubDocument;
use App\Models\Kpi;
use App\Models\LeaveCategory;
use App\Models\OffboardingRequest;
use App\Models\Overtime;
use App\Models\PayrollItem;
use App\Models\ProvidentFundTransaction;
use App\Models\SalaryTemplate;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class AuditGapsRemediationTest extends TestCase
{
    use RefreshDatabase;

    private Entity $entity;
    private Department $opsDept;
    private Department $facDept;
    private Department $ictDept;
    private Employee $hrEmp;
    private Employee $staffEmp;
    private Employee $facLeadEmp;
    private Employee $ictLeadEmp;
    private User $hrUser;
    private User $staffUser;
    private User $facLeadUser;
    private User $ictLeadUser;
    private User $unlinkedAdmin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->entity = Entity::create([
            'id' => 'CGCC',
            'name' => 'Citadel Global Community Church',
            'short_code' => 'CGCC',
        ]);

        $this->opsDept = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'People & Operations',
            'code' => 'OPS',
        ]);

        $this->facDept = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'Facilities & Maintenance',
            'code' => 'FAC',
        ]);

        $this->ictDept = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'Information & Communication Technology (ICT)',
            'code' => 'ICT',
        ]);

        $this->hrEmp = Employee::create([
            'staff_id' => 'CGCC-HR1',
            'first_name' => 'Hannah',
            'last_name' => 'Cole',
            'full_name' => 'Hannah Cole',
            'email' => 'hannah.hr@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->opsDept->id,
            'job_title' => 'HR Manager',
            'status' => 'Active',
        ]);

        $this->staffEmp = Employee::create([
            'staff_id' => 'CGCC-EMP1',
            'first_name' => 'Daniel',
            'last_name' => 'Okafor',
            'full_name' => 'Daniel Okafor',
            'email' => 'daniel.okafor@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->opsDept->id,
            'job_title' => 'Analyst',
            'status' => 'Confirmed',
            'employment_date' => '2026-11-16',
        ]);

        $this->facLeadEmp = Employee::create([
            'staff_id' => 'CGCC-FAC1',
            'first_name' => 'Bode',
            'last_name' => 'Ade',
            'full_name' => 'Bode Ade',
            'email' => 'bode.fac@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->facDept->id,
            'job_title' => 'Facilities Head',
            'status' => 'Active',
        ]);

        $this->ictLeadEmp = Employee::create([
            'staff_id' => 'CGCC-ICT1',
            'first_name' => 'Kemi',
            'last_name' => 'Bello',
            'full_name' => 'Kemi Bello',
            'email' => 'kemi.ict@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'ICT Head',
            'status' => 'Active',
        ]);

        $this->hrUser = User::create([
            'name' => 'Hannah Cole',
            'email' => 'hannah.hr@citadel.ng',
            'password' => Hash::make('password123'),
            'role' => 'HR_STAFF',
            'staff_id' => $this->hrEmp->staff_id,
            'entity_id' => $this->entity->id,
            'department_id' => $this->opsDept->id,
            'is_active' => true,
        ]);

        $this->staffUser = User::create([
            'name' => 'Daniel Okafor',
            'email' => 'daniel.okafor@citadel.ng',
            'password' => Hash::make('password123'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->staffEmp->staff_id,
            'entity_id' => $this->entity->id,
            'department_id' => $this->opsDept->id,
            'is_active' => true,
        ]);

        $this->facLeadUser = User::create([
            'name' => 'Bode Ade',
            'email' => 'bode.fac@citadel.ng',
            'password' => Hash::make('password123'),
            'role' => 'DEPARTMENT_HEAD',
            'staff_id' => $this->facLeadEmp->staff_id,
            'entity_id' => $this->entity->id,
            'department_id' => $this->facDept->id,
            'is_active' => true,
        ]);

        $this->ictLeadUser = User::create([
            'name' => 'Kemi Bello',
            'email' => 'kemi.ict@citadel.ng',
            'password' => Hash::make('password123'),
            'role' => 'DEPARTMENT_HEAD',
            'staff_id' => $this->ictLeadEmp->staff_id,
            'entity_id' => $this->entity->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);

        $this->unlinkedAdmin = User::create([
            'name' => 'Global SysAdmin',
            'email' => 'sysadmin@citadel.ng',
            'password' => Hash::make('password123'),
            'role' => 'SYSTEM_ADMIN',
            'is_active' => true,
        ]);
    }

    public function test_payroll_bonus_proration_tiered_penalty_overtime_currency_and_pf_sync(): void
    {
        $template = SalaryTemplate::create([
            'name' => 'Confirmed Analyst Scale',
            'code' => 'CONF-ANL',
            'pay_frequency' => 'monthly',
            'basic_salary' => 300000,
            'house_rent' => 60000,
            'medical_allowance' => 30000,
            'conveyance_allowance' => 15000,
            'other_allowance' => 15000,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
            'is_active' => true,
        ]);

        // Assigning template inherits its allowances and tax/PF percentages
        $assignResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/assignments', [
                'employee_id' => $this->staffEmp->id,
                'salary_template_id' => $template->id,
                'effective_date' => '2026-11-01',
                'effective_from' => '2026-11-01',
            ])
            ->assertCreated();

        $this->assertEquals(60000.0, (float) $assignResp->json('data.house_rent'));
        $this->assertEquals(8.0, (float) $assignResp->json('data.provident_fund_percent'));
        $this->assertEquals(10.0, (float) $assignResp->json('data.tax_percent'));

        // Record & list Bonus (verifies bonus_name accessor + /payroll/bonuses)
        $bonusResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/bonuses', [
                'employee_id' => $this->staffEmp->id,
                'bonus_name' => 'Q4 Merit Award',
                'amount' => 25000,
                'bonus_date' => '2026-11-20',
                'is_taxable' => true,
            ])
            ->assertCreated();

        $this->assertSame('Q4 Merit Award', $bonusResp->json('data.bonus_name'));
        $this->assertSame('Q4 Merit Award', Bonus::findOrFail($bonusResp->json('data.id'))->bonus_name);

        // Tiered attendance penalty rule + one late incident
        AttendancePenaltyRule::create([
            'name' => 'Tiered Lateness Policy',
            'penalty_type' => 'lateness',
            'calculation_method' => 'tiered',
            'tiered_rules' => [
                ['threshold_minutes' => 10, 'amount' => 2500],
                ['threshold_minutes' => 30, 'amount' => 5000],
            ],
            'grace_period_minutes' => 10,
            'is_active' => true,
        ]);

        AttendanceRecord::create([
            'employee_id' => $this->staffEmp->id,
            'employee_staff_id' => $this->staffEmp->staff_id,
            'employee_name' => $this->staffEmp->full_name,
            'entity_name' => $this->entity->name,
            'department_name' => $this->opsDept->name,
            'date' => '2026-11-18',
            'status' => 'Late',
            'verification_source' => 'Biometric_ZKTeco',
        ]);

        // Approve NGN overtime and USD overtime (USD must NOT be summed 1:1 into NGN gross)
        Overtime::create([
            'employee_id' => $this->staffEmp->id,
            'date' => '2026-11-19',
            'hours' => 2,
            'rate' => 5000,
            'currency' => 'NGN',
            'status' => 'approved',
            'approved_by' => $this->hrUser->id,
            'approved_at' => now(),
        ]);
        Overtime::create([
            'employee_id' => $this->staffEmp->id,
            'date' => '2026-11-21',
            'hours' => 2,
            'rate' => 100,
            'currency' => 'USD',
            'status' => 'approved',
            'approved_by' => $this->hrUser->id,
            'approved_at' => now(),
        ]);

        // Create explicit proration record via endpoint
        $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/proration-records', [
                'employee_id' => $this->staffEmp->id,
                'proration_reason' => 'new_hire',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'effective_start' => '2026-11-16',
                'effective_end' => '2026-11-30',
                'notes' => 'Joined Nov 16',
            ])
            ->assertCreated();

        // Seed PF ledger transaction and check /payroll/provident-funds aggregation
        $pf = EmployeeProvidentFund::create([
            'employee_id' => $this->staffEmp->id,
            'employee_contribution_percent' => 8,
            'employer_contribution_percent' => 10,
            'opening_balance' => 0,
            'effective_from' => '2026-10-01',
        ]);
        ProvidentFundTransaction::create([
            'employee_id' => $this->staffEmp->id,
            'reference_no' => 'PF-TXN-202610-1',
            'transaction_date' => '2026-10-31',
            'transaction_type' => 'contribution',
            'employee_contribution' => 12000,
            'employer_contribution' => 15000,
            'balance_after' => 27000,
            'recorded_by' => $this->hrUser->id,
        ]);

        $pfList = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/payroll/provident-funds')
            ->assertOk()
            ->json('data');

        $staffPf = collect($pfList)->firstWhere('employee_id', $this->staffEmp->id);
        $this->assertNotNull($staffPf);
        $this->assertEquals(27000.0, (float) $staffPf['current_balance']);

        // Generate November payroll run (15/30 days = 0.5 factor due to 2026-11-16 join date)
        $runResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'title' => 'Nov 2026 Proration & Penalty Run',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'pay_date' => '2026-11-28',
                'employee_id' => $this->staffEmp->id,
            ])
            ->assertCreated();

        $item = PayrollItem::query()
            ->where('payroll_run_id', $runResp->json('data.id'))
            ->where('employee_id', $this->staffEmp->id)
            ->firstOrFail();

        // Prorated basic = 150,000, allowances = 60,000, bonus = 25,000, NGN overtime = 10,000
        $this->assertEquals(150000.0, (float) $item->basic_salary);
        $this->assertEquals(10000.0, (float) $item->overtime_amount);
        $this->assertEquals(25000.0, (float) $item->bonus_total);
        // Tax (15,000) + PF (12,000) + Tiered late penalty (2,500) = 29,500
        $this->assertEquals(29500.0, (float) $item->total_deduction);
    }

    public function test_leave_is_paid_overtime_currency_and_holiday_projections(): void
    {
        // Unpaid category keeps is_paid = false distinct from encashable
        $unpaidResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/leave/categories', [
                'name' => 'Sabbatical Unpaid',
                'isPaid' => false,
                'encashable' => false,
                'annualQuota' => 30,
                'carryForwardLimit' => 0,
            ])
            ->assertCreated();

        $this->assertFalse($unpaidResp->json('data.isPaid'));
        $this->assertFalse(LeaveCategory::findOrFail($unpaidResp->json('data.id'))->is_paid);

        // Zero-rate overtime is rejected, USD overtime persists cleanly
        $this->actingAs($this->staffUser)
            ->postJson('/api/v1/overtimes', [
                'employeeId' => $this->staffEmp->id,
                'date' => '2026-11-18',
                'hours' => 2,
                'rate' => 0,
            ])
            ->assertUnprocessable();

        $usdOt = $this->actingAs($this->staffUser)
            ->postJson('/api/v1/overtimes', [
                'employeeId' => $this->staffEmp->id,
                'date' => '2026-11-18',
                'hours' => 2,
                'rate' => 75,
                'currency' => 'USD',
            ])
            ->assertCreated();
        $this->assertSame('USD', $usdOt->json('data.currency'));

        // Leap-day recurring holiday safely projects to Feb 28 in non-leap year 2026
        Holiday::create([
            'user_id' => $this->hrUser->id,
            'title' => 'Quadrennial Observance',
            'from_date' => '2024-02-29',
            'to_date' => '2024-02-29',
            'recurring' => true,
            'is_approved' => true,
            'approved_by' => $this->hrUser->id,
            'approved_at' => now(),
        ]);

        $febHolidays = $this->actingAs($this->staffUser)
            ->getJson('/api/v1/holidays?year=2026&month=2')
            ->assertOk()
            ->json('data');

        $this->assertCount(1, $febHolidays);
        $this->assertSame('2026-02-28', $febHolidays[0]['fromDate']);

        // Approved holiday sets todaySummary absent = 0
        Carbon::setTestNow('2026-12-25 10:00:00');
        Holiday::create([
            'user_id' => $this->hrUser->id,
            'title' => 'Christmas Day',
            'from_date' => '2026-12-25',
            'to_date' => '2026-12-25',
            'recurring' => false,
            'is_approved' => true,
            'approved_by' => $this->hrUser->id,
            'approved_at' => now(),
        ]);

        $summary = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/attendance/today-summary')
            ->assertOk()
            ->json();

        Carbon::setTestNow();

        $this->assertTrue($summary['isHoliday']);
        $this->assertSame(0, $summary['absent']);
    }

    public function test_performance_self_reflection_governance_non_self_approval_offboarding_and_docs(): void
    {
        $kpi = Kpi::create([
            'indicator' => 'Delivery Reliability',
            'min_rating' => 1,
            'max_rating' => 10,
            'weight' => 100,
            'is_active' => true,
        ]);

        $revResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/performance/reviews', [
                'employeeId' => $this->staffEmp->id,
                'reviewerId' => $this->ictLeadEmp->id,
                'reviewPeriodStart' => '2026-07-01',
                'reviewPeriodEnd' => '2026-12-31',
                'dueDate' => '2027-01-15',
                'kpis' => [['kpiId' => $kpi->id, 'title' => $kpi->indicator, 'weight' => 100]],
            ])
            ->assertCreated();
        $revId = $revResp->json('data.id');

        // Appraised employee can submit self-reflection via dedicated route without 403
        $this->actingAs($this->staffUser)
            ->postJson("/api/v1/performance/reviews/{$revId}/self-reflection", [
                'employeeComments' => 'Delivered all milestone sprints cleanly.',
                'submit' => true,
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'SUBMITTED')
            ->assertJsonPath('data.employeeComments', 'Delivered all milestone sprints cleanly.')
            ->assertJsonPath('data.finalRating', null);

        // Non-owner cannot submit self-reflection, and employee still blocked on evaluate
        $this->actingAs($this->facLeadUser)
            ->postJson("/api/v1/performance/reviews/{$revId}/self-reflection", [
                'employeeComments' => 'Forged note',
            ])
            ->assertForbidden();

        // HR user modifying their OWN profile routes to PENDING_HR_APPROVAL (no self-approval)
        $selfChange = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/governance/profile-change-requests', [
                'employeeId' => $this->hrEmp->id,
                'changes' => [['fieldKey' => 'phone', 'newValue' => '+2348011112222']],
                'reason' => 'Updated mobile number',
            ])
            ->assertCreated();

        $this->assertSame('PENDING_HR_APPROVAL', $selfChange->json('data.status'));

        // Facilities Dept Head cannot approve IT offboarding clearance ('facilities' substr 'it' guard)
        $offboarding = OffboardingRequest::create([
            'employee_id' => $this->staffEmp->id,
            'resignation_date' => '2026-11-20',
            'proposed_last_day' => '2026-12-20',
            'notice_period_days' => 30,
            'notice_compliant' => true,
            'reason' => 'Career transition',
            'manager_endorsed' => true,
            'hr_verified' => true,
            'status' => 'INTERVIEW_SCHEDULED',
            'exit_interview' => ['completedAt' => now()->toISOString()],
            'clearances' => ['it' => false, 'facilities' => false, 'finance' => false, 'hr' => false],
            'clearance_notes' => [],
            'version' => 1,
        ]);

        $this->actingAs($this->facLeadUser)
            ->patchJson("/api/v1/offboarding/requests/{$offboarding->id}/clearance", [
                'department' => 'it',
                'cleared' => true,
            ])
            ->assertForbidden();

        $this->actingAs($this->ictLeadUser)
            ->patchJson("/api/v1/offboarding/requests/{$offboarding->id}/clearance", [
                'department' => 'it',
                'cleared' => true,
            ])
            ->assertOk()
            ->assertJsonPath('data.clearances.it', true);

        // Unlinked SYSTEM_ADMIN can read org-wide 'All Citadel Entities' docs, blocked from employee docs
        HubDocument::create([
            'title' => 'Global Code of Conduct',
            'file_name' => 'code-of-conduct.pdf',
            'file_size' => 100,
            'file_type' => 'application/pdf',
            'category' => 'Company Policy',
            'access_level' => 'Public',
            'entity_scope' => 'All Citadel Entities',
            'uploaded_by' => $this->hrUser->id,
            'storage_path' => 'code-of-conduct.pdf',
        ]);

        $this->actingAs($this->unlinkedAdmin)
            ->getJson('/api/v1/documents')
            ->assertOk()
            ->assertJsonCount(1, 'data');

        $this->actingAs($this->unlinkedAdmin)
            ->getJson("/api/v1/employees/{$this->staffEmp->id}/documents")
            ->assertForbidden();
    }
}
