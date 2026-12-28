<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\PayrollItem;
use App\Models\PayrollRun;
use App\Models\SalaryTemplate;
use App\Models\User;
use App\Services\PayrollService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Independent Post-Remediation Audit Regression Suite (AUD-01 through AUD-09):
 * - AUD-01: Stage 1 leave reviewer selection enforces active, same-entity supervisory eligibility & WorkingDayCalculator on resubmit
 * - AUD-03: public/deploy.php rejects GET (405) and rejects ?secret= URL query parameters (400)
 * - AUD-04: Excel processImportBatch sets created_by, scopes by entity_id + run_type, and persists leave/NHF/ER-PF/NSITF fields
 * - AUD-08: AUTH_REGISTRATION_MODE=invite_only blocks uninvited self-activation (even on corporate domains) while honoring single-use invites
 * - AUD-09: Adjustment runs preserve negative signed net_payable for overpayment recovery deltas
 */
class IndependentAuditRegressionTest extends TestCase
{
    use RefreshDatabase;

    public function test_aud01_unassigned_employee_cannot_pick_non_manager_inactive_or_cross_entity_leave_reviewer(): void
    {
        $cgcc = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'is_active' => true,
        ]);
        $csog = Entity::create([
            'id' => 'entity-csog',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'is_active' => true,
        ]);
        $cgccDept = Department::create([
            'entity_id' => $cgcc->id,
            'code' => 'CGCC-ICT',
            'name' => 'ICT',
            'is_active' => true,
        ]);
        $csogDept = Department::create([
            'entity_id' => $csog->id,
            'code' => 'CSOG-ACAD',
            'name' => 'Academy & Programmes',
            'is_active' => true,
        ]);

        $cat = LeaveCategory::create([
            'name' => 'Annual Leave',
            'code' => 'ANN',
            'is_paid' => true,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $cat->id,
            'name' => 'Annual Leave Policy',
            'days_allowed' => 24,
            'carry_forward_days' => 5,
            'effective_year' => 2026,
            'is_active' => true,
        ]);

        // Applicant with manager_id = null in CSOG
        $applicant = Employee::create([
            'staff_id' => 'CSOG-010',
            'first_name' => 'Adaobi',
            'last_name' => 'Nwosu',
            'full_name' => 'Adaobi Nwosu',
            'email' => 'adaobi.aud01@citadel.ng',
            'entity_id' => $csog->id,
            'department_id' => $csogDept->id,
            'job_title' => 'Academic Coordinator',
            'manager_id' => null,
            'status' => 'Active',
            'contract_status' => 'Permanent',
        ]);
        $applicantUser = User::create([
            'name' => 'Adaobi Nwosu',
            'email' => 'adaobi.aud01@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => 'CSOG-010',
            'entity_id' => $csog->id,
            'department_id' => $csogDept->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);
        EmployeeLeaveBalance::create([
            'employee_id' => $applicant->id,
            'leave_category_id' => $cat->id,
            'year' => 2026,
            'allocated_days' => 24,
            'used_days' => 0,
            'remaining_days' => 24,
            'carry_forward_days' => 0,
        ]);

        // 1. Plain peer EMPLOYEE in same entity (no supervisory authority)
        $peerEmployee = Employee::create([
            'staff_id' => 'CSOG-011',
            'first_name' => 'Peer',
            'last_name' => 'Colleague',
            'full_name' => 'Peer Colleague',
            'email' => 'peer.aud01@citadel.ng',
            'entity_id' => $csog->id,
            'department_id' => $csogDept->id,
            'job_title' => 'Programme Officer',
            'status' => 'Active',
        ]);
        User::create([
            'name' => 'Peer Colleague',
            'email' => 'peer.aud01@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => 'CSOG-011',
            'entity_id' => $csog->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        // 2. Cross-entity MANAGER (CGCC manager cannot be picked by CSOG staff)
        $crossEntityMgr = Employee::create([
            'staff_id' => 'CGCC-012',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'full_name' => 'Femi Olatunji',
            'email' => 'femi.aud01@citadel.ng',
            'entity_id' => $cgcc->id,
            'department_id' => $cgccDept->id,
            'job_title' => 'Head of ICT',
            'status' => 'Active',
        ]);
        User::create([
            'name' => 'Femi Olatunji',
            'email' => 'femi.aud01@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'MANAGER',
            'staff_id' => 'CGCC-012',
            'entity_id' => $cgcc->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        // 3. Inactive same-entity MANAGER
        $inactiveMgr = Employee::create([
            'staff_id' => 'CSOG-013',
            'first_name' => 'Former',
            'last_name' => 'Lead',
            'full_name' => 'Former Lead',
            'email' => 'former.aud01@citadel.ng',
            'entity_id' => $csog->id,
            'department_id' => $csogDept->id,
            'job_title' => 'Former Manager',
            'status' => 'Suspended',
        ]);
        User::create([
            'name' => 'Former Lead',
            'email' => 'former.aud01@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'MANAGER',
            'staff_id' => 'CSOG-013',
            'entity_id' => $csog->id,
            'is_active' => false,
            'registration_status' => 'suspended',
        ]);

        // 4. Valid active same-entity DEPARTMENT_HEAD
        $validMgr = Employee::create([
            'staff_id' => 'CSOG-001',
            'first_name' => 'Omoaholo',
            'last_name' => 'Omoakhalen',
            'full_name' => 'Omoaholo Omoakhalen',
            'email' => 'omoaholo.aud01@citadel.ng',
            'entity_id' => $csog->id,
            'department_id' => $csogDept->id,
            'job_title' => 'Director of Programmes',
            'status' => 'Active',
        ]);
        User::create([
            'name' => 'Omoaholo Omoakhalen',
            'email' => 'omoaholo.aud01@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'DEPARTMENT_HEAD',
            'staff_id' => 'CSOG-001',
            'entity_id' => $csog->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        Sanctum::actingAs($applicantUser);

        $basePayload = [
            'employeeId' => $applicant->id,
            'employeeName' => $applicant->full_name,
            'employeeStaffId' => $applicant->staff_id,
            'entityName' => $csog->name,
            'departmentName' => $csogDept->name,
            'leaveType' => 'Annual Leave',
            'startDate' => '2026-12-21',
            'endDate' => '2026-12-23',
            'totalDays' => 3,
            'reason' => 'Annual rest',
        ];

        // Plain EMPLOYEE peer rejected
        $this->postJson('/api/v1/leave-requests', [...$basePayload, 'managerId' => $peerEmployee->id])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['managerId']);

        // Cross-entity MANAGER rejected
        $this->postJson('/api/v1/leave-requests', [...$basePayload, 'managerId' => $crossEntityMgr->id])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['managerId']);

        // Inactive MANAGER rejected
        $this->postJson('/api/v1/leave-requests', [...$basePayload, 'managerId' => $inactiveMgr->id])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['managerId']);

        // Valid same-entity DEPARTMENT_HEAD succeeds
        $this->postJson('/api/v1/leave-requests', [...$basePayload, 'managerId' => $validMgr->id])
            ->assertCreated()
            ->assertJsonPath('data.status', 'Submitted')
            ->assertJsonPath('data.approvalStage', 'MANAGER')
            ->assertJsonPath('data.managerId', (string) $validMgr->id);
    }

    public function test_aud03_deploy_script_rejects_get_and_query_string_secret(): void
    {
        $deployScript = base_path('public/deploy.php');
        $this->assertFileExists($deployScript);

        // 1. Query string ?secret=... must be rejected immediately with exit code 1 & 400 message
        $queryCheck = sprintf(
            '%s -r %s',
            escapeshellarg(PHP_BINARY),
            escapeshellarg('$_GET["secret"]="leak-attempt"; $_SERVER["REQUEST_METHOD"]="POST"; require ' . var_export($deployScript, true) . ';')
        );
        $queryOut = [];
        $queryExit = 0;
        exec($queryCheck, $queryOut, $queryExit);
        $this->assertSame(1, $queryExit);
        $this->assertStringContainsString('400 Bad Request', implode("\n", $queryOut));

        // 2. HTTP GET must be rejected immediately with exit code 1 & 405 message
        $getCheck = sprintf(
            '%s -r %s',
            escapeshellarg(PHP_BINARY),
            escapeshellarg('$_SERVER["REQUEST_METHOD"]="GET"; require ' . var_export($deployScript, true) . ';')
        );
        $getOut = [];
        $getExit = 0;
        exec($getCheck, $getOut, $getExit);
        $this->assertSame(1, $getExit);
        $this->assertStringContainsString('405 Method Not Allowed', implode("\n", $getOut));
    }

    public function test_aud04_excel_import_sets_created_by_entity_id_and_statutory_employer_columns(): void
    {
        $csog = Entity::create([
            'id' => 'entity-csog',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'is_active' => true,
        ]);
        $dept = Department::create([
            'entity_id' => $csog->id,
            'code' => 'CSOG-ACAD',
            'name' => 'Academy & Programmes',
            'is_active' => true,
        ]);
        $emp = Employee::create([
            'staff_id' => 'CSOG-002',
            'first_name' => 'Adaobi',
            'last_name' => 'Nwosu',
            'full_name' => 'Adaobi Nwosu',
            'email' => 'adaobi.import@citadel.ng',
            'entity_id' => $csog->id,
            'department_id' => $dept->id,
            'job_title' => 'Academic Coordinator',
            'status' => 'Active',
        ]);
        $hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'bukola.import@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'HR_STAFF',
            'entity_id' => $csog->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        Sanctum::actingAs($hrUser);

        $csv = implode("\n", [
            'Staff ID,Basic Salary,Housing Allowance,Transport Allowance,Leave Allowance,PAYE Tax,Pension Employee (8%),NHF,Loan Deduction,Employer Pension,NSITF',
            'CSOG-002,200000,150000,150000,50000,45000,40000,5000,10000,50000,5000',
        ]);
        $file = UploadedFile::fake()->createWithContent('csog_december.csv', $csv);

        $mappings = [
            ['excel_column' => 'Staff ID', 'payroll_field' => 'staff_id', 'field_type' => 'identifier', 'is_required' => true, 'is_identifier' => true],
            ['excel_column' => 'Basic Salary', 'payroll_field' => 'basic_salary', 'field_type' => 'earning'],
            ['excel_column' => 'Housing Allowance', 'payroll_field' => 'house_rent', 'field_type' => 'earning'],
            ['excel_column' => 'Transport Allowance', 'payroll_field' => 'conveyance_allowance', 'field_type' => 'earning'],
            ['excel_column' => 'Leave Allowance', 'payroll_field' => 'leave_allowance', 'field_type' => 'earning'],
            ['excel_column' => 'PAYE Tax', 'payroll_field' => 'tax_deduction', 'field_type' => 'deduction'],
            ['excel_column' => 'Pension Employee (8%)', 'payroll_field' => 'provident_fund_deduction', 'field_type' => 'deduction'],
            ['excel_column' => 'NHF', 'payroll_field' => 'nhf_deduction', 'field_type' => 'deduction'],
            ['excel_column' => 'Loan Deduction', 'payroll_field' => 'loan_deduction', 'field_type' => 'deduction'],
            ['excel_column' => 'Employer Pension', 'payroll_field' => 'employer_pf_contribution', 'field_type' => 'info'],
            ['excel_column' => 'NSITF', 'payroll_field' => 'nsitf_contribution', 'field_type' => 'info'],
        ];

        $batchRes = $this->post('/api/v1/payroll/excel-import', [
            'file' => $file,
            'mappings' => json_encode($mappings),
            'import_options' => json_encode(['pay_frequency' => 'monthly', 'entity_id' => 'CSOG']),
        ]);
        $batchRes->assertCreated();
        $batchId = $batchRes->json('data.id');

        $processRes = $this->postJson("/api/v1/payroll/import-batches/{$batchId}/process", [
            'create_payroll_run' => true,
            'entity_id' => 'CSOG',
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-31',
            'pay_date' => '2026-12-28',
            'pay_frequency' => 'monthly',
            'period_label' => 'CSOG December 2026 Import Run',
        ]);
        $processRes->assertOk();

        $runId = $processRes->json('data.payroll_run.id');
        $run = PayrollRun::findOrFail($runId);
        $this->assertSame($hrUser->id, (int) $run->created_by);
        $this->assertSame('entity-csog', $run->entity_id);
        $this->assertSame('regular', $run->run_type);

        $item = PayrollItem::where('payroll_run_id', $run->id)->where('employee_id', $emp->id)->firstOrFail();
        $this->assertEquals(200000.00, (float) $item->basic_salary);
        $this->assertEquals(350000.00, (float) $item->allowance_total); // Housing 150k + Transport 150k + Leave 50k
        $this->assertEquals(5000.00, (float) $item->nhf_deduction);
        $this->assertEquals(50000.00, (float) $item->employer_pf_contribution);
        $this->assertEquals(5000.00, (float) $item->nsitf_contribution);
        $this->assertEquals(100000.00, (float) $item->total_deduction); // PAYE 45k + PF 40k + NHF 5k + Loan 10k
        $this->assertEquals(450000.00, (float) $item->net_payable); // 550k gross - 100k deductions

        // Maker-checker must block the importer from approving their own imported run!
        $this->postJson("/api/v1/payroll/runs/{$run->id}/submit")->assertOk();
        $this->postJson("/api/v1/payroll/runs/{$run->id}/approve")->assertForbidden();
    }

    public function test_aud08_invite_only_mode_blocks_uninvited_corporate_signups_and_enforces_single_use_invite(): void
    {
        config()->set('auth.registration.mode', 'invite_only');
        config()->set('auth.registration.allowed_domains', ['citadel.ng']);
        config()->set('auth.registration.allow_public_pending_queue', true);

        $hr = User::create([
            'name' => 'HR Admin',
            'email' => 'hr.inviteonly@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'HR_STAFF',
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        // Uninvited corporate-domain signup MUST NOT self-activate in invite_only mode
        $pending = $this->postJson('/api/v1/auth/register', [
            'name' => 'Uninvited Corporate User',
            'email' => 'spoofed@citadel.ng',
            'password' => 'StrongPass123!',
            'password_confirmation' => 'StrongPass123!',
        ]);
        $pending->assertStatus(202)
            ->assertJsonPath('pending_approval', true)
            ->assertJsonPath('registration_status', 'pending_approval');
        $this->assertArrayNotHasKey('token', $pending->json());

        // Login blocked while pending (422 Validation Error with pending message; no token issued)
        $loginBlocked = $this->postJson('/api/v1/auth/login', [
            'email' => 'spoofed@citadel.ng',
            'password' => 'StrongPass123!',
        ])->assertStatus(422);
        $this->assertArrayNotHasKey('token', $loginBlocked->json());

        // HR issues single-use invitation -> invited user activates cleanly -> reuse blocked
        Sanctum::actingAs($hr);
        $inviteRes = $this->postJson('/api/v1/auth/invitations', [
            'email' => 'invited.hire@citadel.ng',
            'role' => 'EMPLOYEE',
        ])->assertCreated();
        $token = $inviteRes->json('data.inviteToken');
        $this->assertNotEmpty($token);

        $activated = $this->postJson('/api/v1/auth/register', [
            'name' => 'Invited Hire',
            'email' => 'invited.hire@citadel.ng',
            'password' => 'StrongPass123!',
            'password_confirmation' => 'StrongPass123!',
            'invite_token' => $token,
        ]);
        $activated->assertCreated();
        $this->assertNotEmpty($activated->json('token'));

        // Reusing same token fails
        $this->postJson('/api/v1/auth/register', [
            'name' => 'Token Reuser',
            'email' => 'invited.hire@citadel.ng',
            'password' => 'StrongPass123!',
            'password_confirmation' => 'StrongPass123!',
            'invite_token' => $token,
        ])->assertStatus(422);
    }

    public function test_aud09_adjustment_run_preserves_signed_negative_net_payable_for_overpayment_recovery(): void
    {
        $entity = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'is_active' => true,
        ]);
        $dept = Department::create([
            'entity_id' => $entity->id,
            'code' => 'CGCC-FIN',
            'name' => 'Finance',
            'is_active' => true,
        ]);
        $emp = Employee::create([
            'staff_id' => 'CGCC-099',
            'first_name' => 'Tunde',
            'last_name' => 'Adeyemi',
            'full_name' => 'Tunde Adeyemi',
            'email' => 'tunde.aud09@citadel.ng',
            'entity_id' => $entity->id,
            'department_id' => $dept->id,
            'job_title' => 'Finance Officer',
            'status' => 'Active',
        ]);
        $template = SalaryTemplate::create([
            'name' => 'Finance Officer',
            'code' => 'FIN-01',
            'pay_frequency' => 'monthly',
            'basic_salary' => 200000,
            'house_rent' => 100000,
            'conveyance_allowance' => 50000,
            'is_active' => true,
        ]);
        EmployeeSalaryTemplate::create([
            'employee_id' => $emp->id,
            'salary_template_id' => $template->id,
            'basic_salary' => 200000,
            'effective_from' => '2026-01-01',
            'is_active' => true,
        ]);
        $hr = User::create([
            'name' => 'HR Officer',
            'email' => 'hr.aud09@citadel.ng',
            'password' => Hash::make('SecretPass123!'),
            'role' => 'HR_STAFF',
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        $finalizedRun = PayrollRun::create([
            'pay_frequency' => 'monthly',
            'entity_id' => $entity->id,
            'currency' => 'NGN',
            'run_type' => 'regular',
            'payroll_year' => 2026,
            'payroll_month' => 12,
            'period_label' => 'December 2026 Finalized',
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-31',
            'pay_date' => '2026-12-28',
            'status' => 'processed',
            'created_by' => $hr->id,
        ]);

        $service = app(PayrollService::class);
        $adjRun = $service->createAdjustmentRun(
            $finalizedRun,
            [
                [
                    'employee_id' => $emp->id,
                    'basic_salary' => 0,
                    'other_deduction' => 35000,
                ],
            ],
            'Recover duplicate December transport reimbursement',
            $hr->id
        );

        $adjItem = $adjRun->items()->where('employee_id', $emp->id)->firstOrFail();
        $this->assertEquals(-35000.00, (float) $adjItem->net_payable);
        $this->assertEquals(-35000.00, (float) $adjRun->net_total);
    }
}
