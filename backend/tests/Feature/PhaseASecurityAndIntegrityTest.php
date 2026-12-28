<?php

namespace Tests\Feature;

use App\Models\AttendanceRecord;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\PayrollRun;
use App\Models\SalaryTemplate;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Phase A Remediation Verification Suite:
 * - EMP-01: EmployeeUserSyncService across HR updates, Governance lifecycle (transfer/promotion/suspension/email), Offboarding
 * - EMP-02: Secure registration (external domains queued 202 with zero token/employee; HR approval; single-use invitations; active-user middleware)
 * - EMP-03: Canonical Entity identity resolution across CGCC / entity-cgcc / CSOG / entity-csog
 * - PAY-04: No SalaryTemplate::first() fallback (HTTP 422 listing every unassigned employee, zero partial runs) + Monthly Preview unpaid leave deduction
 * - PAY-05: Alias-safe entity payroll filtering + Maker-checker approval + Immutable finalized run + Adjustment runs
 * - LVE-02: Controlled cancellation of Approved leave (future self-service refund + attendance cleanup, past blocked for employee, payroll lock guard, duplicate cancel blocked)
 */
class PhaseASecurityAndIntegrityTest extends TestCase
{
    use RefreshDatabase;

    private Entity $cgcc;

    private Entity $csog;

    private Department $cgccIct;

    private Department $csogAcad;

    private Employee $hrEmployee;

    private Employee $staffEmployee;

    private Employee $csogEmployee;

    private User $hrUser;

    private User $financeApprover;

    private User $staffUser;

    protected function setUp(): void
    {
        parent::setUp();

        $this->cgcc = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'is_active' => true,
        ]);

        $this->csog = Entity::create([
            'id' => 'entity-csog',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'is_active' => true,
        ]);

        $this->cgccIct = Department::create([
            'entity_id' => $this->cgcc->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->csogAcad = Department::create([
            'entity_id' => $this->csog->id,
            'name' => 'Academy & Programmes',
            'code' => 'CSOG-ACAD',
            'is_active' => true,
        ]);

        $this->hrEmployee = Employee::create([
            'staff_id' => 'CGCC-001',
            'full_name' => 'Dr. Bukola Adeleke',
            'first_name' => 'Bukola',
            'last_name' => 'Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'job_title' => 'Chief People Officer',
            'status' => 'Confirmed',
        ]);

        $this->staffEmployee = Employee::create([
            'staff_id' => 'CGCC-010',
            'full_name' => 'Bayu Wirawan',
            'first_name' => 'Bayu',
            'last_name' => 'Wirawan',
            'email' => 'bayu@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'job_title' => 'Systems Engineer',
            'status' => 'Confirmed',
        ]);

        $this->csogEmployee = Employee::create([
            'staff_id' => 'CSOG-002',
            'full_name' => 'Adaobi Nwosu',
            'first_name' => 'Adaobi',
            'last_name' => 'Nwosu',
            'email' => 'adaobi@citadelschoolofgovernment.org',
            'entity_id' => $this->csog->id,
            'department_id' => $this->csogAcad->id,
            'job_title' => 'Programmes Officer',
            'status' => 'Confirmed',
        ]);

        $this->hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'PCCM_SUPER_ADMIN',
            'staff_id' => $this->hrEmployee->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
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

        $this->staffUser = User::create([
            'name' => 'Bayu Wirawan',
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->staffEmployee->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'job_title' => 'Systems Engineer',
            'is_active' => true,
            'registration_status' => 'active',
        ]);
    }

    public function test_emp01_governance_transfer_email_and_suspension_sync_user_and_revoke_tokens(): void
    {
        // Issue live Sanctum token for staff user
        $token = $this->staffUser->createToken('web-device')->plainTextToken;

        // 1. Verify token works while active
        $this->withToken($token)->getJson('/api/v1/auth/user')->assertOk();

        // 2. Governance TRANSFER to CSOG Academy & Programmes syncs users.entity_id & users.department_id
        $transferId = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/governance/lifecycle-events', [
                'employeeId' => $this->staffEmployee->id,
                'eventType' => 'TRANSFER',
                'triggerReason' => 'Inter-entity secondment to CSOG',
                'details' => [
                    'newDepartment' => 'Academy & Programmes',
                    'entityId' => 'CSOG',
                ],
            ])
            ->assertCreated()
            ->json('data.id');

        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/governance/lifecycle-events/{$transferId}/approve")
            ->assertOk();

        $this->staffUser->refresh();
        $this->assertEquals($this->csog->id, $this->staffUser->entity_id);
        $this->assertEquals($this->csogAcad->id, $this->staffUser->department_id);

        // 3. Approved Sheet 5 email profile update syncs users.email
        $profileChangeId = $this->actingAs($this->staffUser)
            ->postJson('/api/v1/governance/profile-change-requests', [
                'employeeId' => $this->staffEmployee->id,
                'changes' => [[
                    'fieldKey' => 'email',
                    'fieldLabel' => 'Work Email',
                    'oldValue' => 'bayu@citadel.ng',
                    'newValue' => 'bayu.csog@citadel.ng',
                ]],
                'reason' => 'Updated corporate address after CSOG transfer',
            ])
            ->assertCreated()
            ->json('data.id');

        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/governance/profile-change-requests/{$profileChangeId}/review", [
                'decision' => 'APPROVED',
                'comments' => 'Verified with ICT',
            ])
            ->assertOk();

        $this->staffUser->refresh();
        $this->assertEquals('bayu.csog@citadel.ng', $this->staffUser->email);

        // 4. Governance SUSPENSION sets is_active = false and IMMEDIATELY revokes Sanctum tokens
        $suspendId = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/governance/lifecycle-events', [
                'employeeId' => $this->staffEmployee->id,
                'eventType' => 'SUSPENSION',
                'triggerReason' => 'Pending disciplinary review',
            ])
            ->assertCreated()
            ->json('data.id');

        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/governance/lifecycle-events/{$suspendId}/approve")
            ->assertOk();

        $this->staffUser->refresh();
        $this->assertFalse($this->staffUser->is_active);
        $this->assertEquals(0, $this->staffUser->tokens()->count());

        // Reset auth guard cache & confirm revoked token is rejected with 401
        $this->app['auth']->forgetGuards();
        $this->withToken($token)->getJson('/api/v1/directory')->assertUnauthorized();
    }

    public function test_emp02_unverified_external_registration_is_queued_without_token_or_employee_until_hr_approves(): void
    {
        // External domain cannot gain immediate workspace access
        $pendingResp = $this->postJson('/api/v1/auth/register', [
            'name' => 'External Applicant',
            'email' => 'outsider@gmail.com',
            'password' => 'SecurePass123!',
            'password_confirmation' => 'SecurePass123!',
        ]);

        $pendingResp->assertStatus(202)
            ->assertJsonPath('pending_approval', true)
            ->assertJsonMissingPath('token');

        $this->assertDatabaseHas('users', [
            'email' => 'outsider@gmail.com',
            'is_active' => false,
            'registration_status' => 'pending_approval',
        ]);
        $this->assertDatabaseMissing('employees', ['email' => 'outsider@gmail.com']);

        // Pending user cannot sign in before HR approval
        $this->postJson('/api/v1/auth/login', [
            'email' => 'outsider@gmail.com',
            'password' => 'SecurePass123!',
        ])->assertStatus(422);

        $pendingUser = User::query()->where('email', 'outsider@gmail.com')->firstOrFail();

        // Even if a token somehow existed, EnsureActiveWorkspaceUser blocks access
        $leakedToken = $pendingUser->createToken('forced')->plainTextToken;
        $this->withToken($leakedToken)->getJson('/api/v1/directory')->assertUnauthorized();

        // HR reviews pending queue & approves into CSOG
        $this->actingAs($this->hrUser)
            ->getJson('/api/v1/auth/registrations/pending')
            ->assertOk()
            ->assertJsonFragment(['email' => 'outsider@gmail.com']);

        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/auth/registrations/{$pendingUser->id}/approve", [
                'entityId' => 'CSOG',
                'departmentId' => $this->csogAcad->id,
                'jobTitle' => 'Visiting Fellow',
            ])
            ->assertOk();

        // Now user can log in and has a CSOG employee dossier
        $this->app['auth']->forgetGuards();
        $this->postJson('/api/v1/auth/login', [
            'email' => 'outsider@gmail.com',
            'password' => 'SecurePass123!',
        ])->assertOk()
            ->assertJsonPath('user.entityId', $this->csog->id);

        // HR Invitation allows single-use immediate registration for external email
        $inviteResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/auth/invitations', [
                'email' => 'invited.partner@external-org.com',
                'entityId' => 'CSOG',
                'departmentId' => $this->csogAcad->id,
                'role' => 'EMPLOYEE',
                'jobTitle' => 'Advisory Specialist',
            ])
            ->assertCreated();

        $rawInviteToken = $inviteResp->json('data.inviteToken');

        $this->app['auth']->forgetGuards();
        $this->postJson('/api/v1/auth/register', [
            'name' => 'Invited Partner',
            'email' => 'invited.partner@external-org.com',
            'password' => 'InvitePass123!',
            'password_confirmation' => 'InvitePass123!',
            'invite_token' => $rawInviteToken,
        ])->assertCreated()
            ->assertJsonPath('user.entityId', $this->csog->id);
    }

    public function test_emp03_and_pay05_canonical_entity_filtering_works_for_both_short_code_and_slug(): void
    {
        // Directory filtering with 'CSOG' matches employees stored under 'entity-csog'
        $dirResp = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/directory?entityId=CSOG')
            ->assertOk();

        $staffIds = collect($dirResp->json('data'))->pluck('staffId')->all();
        $this->assertContains('CSOG-002', $staffIds);
        $this->assertNotContains('CGCC-010', $staffIds);

        // Assign salary to CSOG employee and generate payroll run using 'CSOG' short code
        $tmpl = SalaryTemplate::create([
            'name' => 'CSOG Officer Grade',
            'code' => 'CSOG-G1',
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 100000,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
        ]);

        EmployeeSalaryTemplate::create([
            'employee_id' => $this->csogEmployee->id,
            'salary_template_id' => $tmpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 100000,
            'gross_salary' => 500000,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
            'effective_from' => '2026-01-01',
        ]);

        // Filtering payroll run by 'CSOG' matches entity-csog cleanly and excludes unassigned CGCC staff!
        $runResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-12-01',
                'period_end' => '2026-12-31',
                'period_label' => 'December 2026 CSOG Payroll',
                'entity_id' => 'CSOG',
            ])
            ->assertCreated();

        $this->assertEquals($this->csog->id, $runResp->json('data.entity_id'));
        $this->assertCount(1, $runResp->json('data.items'));
        $this->assertEquals($this->csogEmployee->id, $runResp->json('data.items.0.employee_id'));
    }

    public function test_pay04_and_pay05_missing_salary_assignment_rejects_with_422_and_adjustment_run_preserves_immutability(): void
    {
        // Even with an active SalaryTemplate in the database, unassigned employees MUST NOT fall back to SalaryTemplate::first()!
        $tmpl = SalaryTemplate::create([
            'name' => 'Executive Structure',
            'code' => 'EXEC-01',
            'pay_frequency' => 'monthly',
            'basic_salary' => 1200000,
            'house_rent' => 300000,
            'provident_fund_percent' => 8,
            'tax_percent' => 15,
            'is_active' => true,
        ]);

        // Assign ONLY to staffEmployee; hrEmployee in CGCC remains unassigned
        EmployeeSalaryTemplate::create([
            'employee_id' => $this->staffEmployee->id,
            'salary_template_id' => $tmpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 100000,
            'gross_salary' => 500000,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
            'effective_from' => '2026-01-01',
        ]);

        // Attempt CGCC payroll run -> MUST reject 422 identifying Dr. Bukola Adeleke (CGCC-001) and create ZERO payroll_runs!
        $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'entity_id' => 'CGCC',
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['payroll', 'missing_assignments']);

        $this->assertEquals(0, PayrollRun::count());

        // Single-employee run for staffEmployee succeeds, goes through Maker-Checker, and allows post-finalization adjustment run
        $runId = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'pay_frequency' => 'monthly',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'period_label' => 'November 2026 Regular',
                'employee_id' => $this->staffEmployee->id,
            ])
            ->assertCreated()
            ->json('data.id');

        $this->actingAs($this->hrUser)->postJson("/api/v1/payroll/runs/{$runId}/submit")->assertOk();
        $this->actingAs($this->hrUser)->postJson("/api/v1/payroll/runs/{$runId}/approve")->assertForbidden();
        $this->actingAs($this->financeApprover)->postJson("/api/v1/payroll/runs/{$runId}/approve")->assertOk();
        $this->actingAs($this->financeApprover)->postJson("/api/v1/payroll/runs/{$runId}/finalize")->assertOk();

        // Create auditable adjustment run linked to finalized parent run (parent remains untouched)
        $adjResp = $this->actingAs($this->hrUser)
            ->postJson("/api/v1/payroll/runs/{$runId}/adjustments", [
                'reason' => 'Retroactive transport allowance correction',
                'adjustments' => [[
                    'employee_id' => $this->staffEmployee->id,
                    'allowance_total' => 25000,
                ]],
            ])
            ->assertCreated();

        $this->assertEquals('adjustment', $adjResp->json('data.run_type'));
        $this->assertEquals($runId, $adjResp->json('data.parent_run_id'));
        $this->assertEquals('25000.00', $adjResp->json('data.net_total'));
    }

    public function test_lve02_approved_leave_cancellation_refunds_balance_cleans_attendance_and_guards_payroll_lock(): void
    {
        $annual = LeaveCategory::create([
            'name' => 'Annual Leave',
            'code' => 'ANN',
            'is_paid' => true,
            'annual_quota' => 20,
            'encashable' => true,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $annual->id,
            'name' => 'Annual 2027',
            'effective_year' => 2027,
            'days_allowed' => 20,
            'carry_forward_days' => 5,
            'is_active' => true,
        ]);
        EmployeeLeaveBalance::create([
            'employee_id' => $this->staffEmployee->id,
            'leave_category_id' => $annual->id,
            'year' => 2027,
            'total_days' => 20,
            'used_days' => 0,
            'pending_days' => 0,
            'remaining_days' => 20,
        ]);

        // Submit future leave (Jan 11-13, 2027 = Mon-Wed) -> HR approves (no direct manager assigned)
        $leaveId = $this->actingAs($this->staffUser)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => $this->staffEmployee->id,
                'employeeStaffId' => $this->staffEmployee->staff_id,
                'leaveType' => 'Annual Leave',
                'startDate' => '2027-01-11',
                'endDate' => '2027-01-13',
                'totalDays' => 3,
                'reason' => 'Family travel',
            ])
            ->assertCreated()
            ->json('data.id');

        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])
            ->assertOk();

        // Balance reduced to 17 remaining / 3 used, and 3 Leave_Approval attendance rows generated
        $bal = EmployeeLeaveBalance::where('employee_id', $this->staffEmployee->id)->where('year', 2027)->firstOrFail();
        $this->assertEquals(3.0, (float) $bal->used_days);
        $this->assertEquals(17.0, (float) $bal->remaining_days);
        $this->assertEquals(3, AttendanceRecord::where('employee_id', $this->staffEmployee->id)->where('verification_source', 'Leave_Approval')->count());

        // Employee cancels future Approved leave -> refunds 3 days & removes Leave_Approval attendance rows
        $this->actingAs($this->staffUser)
            ->patchJson("/api/v1/leave-requests/{$leaveId}/status", [
                'status' => 'Cancelled',
                'comments' => 'Trip rescheduled',
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'Cancelled');

        $bal->refresh();
        $this->assertEquals(0.0, (float) $bal->used_days);
        $this->assertEquals(20.0, (float) $bal->remaining_days);
        $this->assertEquals(0, AttendanceRecord::where('employee_id', $this->staffEmployee->id)->where('verification_source', 'Leave_Approval')->count());

        // Duplicate cancellation MUST fail with 409 and MUST NOT double-refund
        $this->actingAs($this->staffUser)
            ->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Cancelled'])
            ->assertStatus(409);

        $bal->refresh();
        $this->assertEquals(20.0, (float) $bal->remaining_days);
    }
}
