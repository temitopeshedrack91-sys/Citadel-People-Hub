<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\HubDocument;
use App\Models\JobVacancy;
use App\Models\OffboardingRequest;
use App\Models\PayGrade;
use App\Models\User;
use App\Services\EmployeeHierarchyService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class SecurityAndConcurrencyRemediationTest extends TestCase
{
    use RefreshDatabase;

    private Entity $entity;
    private Department $deptIct;
    private Department $deptFacilities;
    private Employee $adminEmp;
    private User $adminUser;
    private Employee $hrEmp;
    private User $hrUser;
    private Employee $mgrEmp;
    private User $mgrUser;
    private Employee $staffEmp;
    private User $staffUser;
    private Employee $viewerEmp;
    private User $viewerUser;

    protected function setUp(): void
    {
        parent::setUp();

        $this->entity = Entity::create(['id' => 'CGCC', 'name' => 'Citadel Church', 'short_code' => 'CGCC', 'is_active' => true]);

        $this->deptIct = Department::create(['entity_id' => $this->entity->id, 'name' => 'ICT', 'code' => 'CGCC-ICT', 'is_active' => true]);
        $this->deptFacilities = Department::create(['entity_id' => $this->entity->id, 'name' => 'Facilities', 'code' => 'CGCC-FAC', 'is_active' => true]);

        $this->adminEmp = Employee::create([
            'staff_id' => 'ADM-001', 'full_name' => 'System Admin', 'email' => 'sysadmin@citadel.ng',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id, 'job_title' => 'System Admin', 'status' => 'Active',
        ]);
        $this->adminUser = User::factory()->create([
            'name' => 'System Admin', 'role' => 'ADMIN', 'staff_id' => $this->adminEmp->staff_id,
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id,
        ]);

        $this->hrEmp = Employee::create([
            'staff_id' => 'HR-001', 'full_name' => 'HR Staff', 'email' => 'hr@citadel.ng',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id, 'job_title' => 'HR', 'status' => 'Active',
        ]);
        $this->hrUser = User::factory()->create([
            'name' => 'HR Staff', 'role' => 'HR_STAFF', 'staff_id' => $this->hrEmp->staff_id,
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id,
        ]);

        $this->mgrEmp = Employee::create([
            'staff_id' => 'MGR-001', 'full_name' => 'ICT Manager', 'email' => 'mgr@citadel.ng',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id, 'job_title' => 'Manager', 'status' => 'Active',
            'manager_id' => null,
        ]);
        $this->mgrUser = User::factory()->create([
            'name' => 'ICT Manager', 'role' => 'MANAGER', 'staff_id' => $this->mgrEmp->staff_id,
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id,
        ]);

        $this->staffEmp = Employee::create([
            'staff_id' => 'EMP-001', 'full_name' => 'ICT Engineer', 'email' => 'eng@citadel.ng',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id, 'job_title' => 'Engineer', 'status' => 'Active',
            'manager_id' => (string) $this->mgrEmp->id, 'manager_name' => $this->mgrEmp->full_name,
        ]);
        $this->staffUser = User::factory()->create([
            'name' => 'ICT Engineer', 'role' => 'EMPLOYEE', 'staff_id' => $this->staffEmp->staff_id,
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id,
        ]);

        $this->viewerEmp = Employee::create([
            'staff_id' => 'VWR-001', 'full_name' => 'Viewer', 'email' => 'viewer@citadel.ng',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id, 'job_title' => 'Auditor', 'status' => 'Active',
        ]);
        $this->viewerUser = User::factory()->create([
            'name' => 'Viewer', 'role' => 'AUDITOR', 'staff_id' => $this->viewerEmp->staff_id,
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id,
        ]);
    }

    public function test_viewer_sees_only_self_via_visible_employees(): void
    {
        $visible = $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/employees')
            ->assertOk()
            ->json('data');

        $ids = collect($visible)->pluck('id')->map(fn ($id) => (int) $id)->all();
        $this->assertSame([(int) $this->viewerEmp->id], $ids);
    }

    public function test_employee_sees_only_self_via_visible_employees(): void
    {
        $visible = $this->actingAs($this->staffUser)
            ->getJson('/api/v1/employees')
            ->assertOk()
            ->json('data');

        $ids = collect($visible)->pluck('id')->map(fn ($id) => (int) $id)->all();
        $this->assertSame([(int) $this->staffEmp->id], $ids);
    }

    public function test_viewer_blocked_from_vacancies_and_pay_grades(): void
    {
        JobVacancy::create([
            'title' => 'Developer', 'job_title_id' => null, 'department_id' => $this->deptIct->id,
            'hiring_manager_id' => null, 'positions_count' => 1, 'description' => 'Dev role', 'status' => 'Active',
        ]);
        PayGrade::create([
            'name' => 'Grade 1', 'currency' => 'NGN', 'min_salary' => 100000, 'max_salary' => 200000,
            'description' => 'Grade 1 band', 'is_active' => true,
        ]);

        $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/recruitment/vacancies')
            ->assertStatus(403);

        $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/pay-grades')
            ->assertStatus(403);
    }

    public function test_admin_is_eligible_supervisor_for_offboarding_it_facilities_clearance(): void
    {
        $offboarding = OffboardingRequest::create([
            'employee_id' => $this->staffEmp->id,
            'manager_id' => (string) $this->mgrEmp->id,
            'manager_name' => $this->mgrEmp->full_name,
            'resignation_date' => now()->toDateString(),
            'proposed_last_day' => now()->addDays(35)->toDateString(),
            'notice_period_days' => 35,
            'notice_compliant' => true,
            'reason' => 'Resignation',
            'manager_endorsed' => true,
            'hr_verified' => true,
            'exit_interview' => ['date' => now()->addDay()->toDateString(), 'time' => '10:00', 'mode' => 'In-Person', 'interviewer' => 'HR', 'feedback' => ''],
            'status' => 'INTERVIEW_SCHEDULED',
            'clearances' => ['it' => false, 'facilities' => false, 'finance' => false, 'hr' => false],
            'clearance_notes' => [],
            'created_by_user_id' => $this->hrUser->id,
            'version' => 1,
        ]);

        // ADMIN can clear IT/Facilities regardless of hierarchy position.
        $this->actingAs($this->adminUser)
            ->patchJson("/api/v1/offboarding/requests/{$offboarding->id}/clearance", [
                'department' => 'it', 'cleared' => true, 'note' => 'IT assets recovered', 'version' => 1,
            ])
            ->assertOk();
    }

    public function test_non_hierarchy_supervisor_cannot_clear_it_facilities(): void
    {
        // A manager from another department who is not in the staff's hierarchy chain.
        $otherMgrEmp = Employee::create([
            'staff_id' => 'MGR-002', 'full_name' => 'Facilities Manager', 'email' => 'fmmgr@citadel.ng',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptFacilities->id, 'job_title' => 'Manager', 'status' => 'Active',
            'manager_id' => null,
        ]);
        $otherMgrUser = User::factory()->create([
            'name' => 'Facilities Manager', 'role' => 'MANAGER', 'staff_id' => $otherMgrEmp->staff_id,
            'entity_id' => $this->entity->id, 'department_id' => $this->deptFacilities->id,
        ]);

        $offboarding = OffboardingRequest::create([
            'employee_id' => $this->staffEmp->id,
            'manager_id' => (string) $this->mgrEmp->id,
            'manager_name' => $this->mgrEmp->full_name,
            'resignation_date' => now()->toDateString(),
            'proposed_last_day' => now()->addDays(35)->toDateString(),
            'notice_period_days' => 35,
            'notice_compliant' => true,
            'reason' => 'Resignation',
            'manager_endorsed' => true,
            'hr_verified' => true,
            'exit_interview' => ['date' => now()->addDay()->toDateString(), 'time' => '10:00', 'mode' => 'In-Person', 'interviewer' => 'HR', 'feedback' => ''],
            'status' => 'INTERVIEW_SCHEDULED',
            'clearances' => ['it' => false, 'facilities' => false, 'finance' => false, 'hr' => false],
            'clearance_notes' => [],
            'created_by_user_id' => $this->hrUser->id,
            'version' => 1,
        ]);

        $this->actingAs($otherMgrUser)
            ->patchJson("/api/v1/offboarding/requests/{$offboarding->id}/clearance", [
                'department' => 'it', 'cleared' => true, 'note' => 'Unauthorized clearance', 'version' => 1,
            ])
            ->assertStatus(403);
    }

    public function test_sensitive_document_hidden_from_non_hr(): void
    {
        HubDocument::create([
            'title' => 'Confidential Payroll', 'file_name' => 'payroll.pdf', 'file_size' => 1000,
            'file_type' => 'application/pdf', 'category' => 'Employee Contract', 'access_level' => 'Restricted_PCCM_Only',
            'entity_scope' => 'CGCC', 'department_scope' => 'ICT', 'uploaded_by' => $this->hrUser->id,
            'storage_path' => 'hub-documents/payroll.pdf', 'is_sensitive' => true,
        ]);

        $this->actingAs($this->mgrUser)
            ->getJson('/api/v1/documents')
            ->assertOk()
            ->assertJsonMissingExact(['data' => [['title' => 'Confidential Payroll']]]);

        $data = $this->actingAs($this->mgrUser)->getJson('/api/v1/documents')->json('data');
        $this->assertFalse(collect($data)->contains(fn ($d) => $d['title'] === 'Confidential Payroll'));

        // HR/Admin can see it.
        $hrData = $this->actingAs($this->hrUser)->getJson('/api/v1/documents')->json('data');
        $this->assertTrue(collect($hrData)->contains(fn ($d) => $d['title'] === 'Confidential Payroll'));
    }

    public function test_team_notes_scoped_by_entity_and_department_for_non_hr(): void
    {
        $note = \App\Models\TeamNote::create([
            'title' => 'ICT Note', 'category' => 'In Progress', 'description' => 'Internal ICT note',
            'author_user_id' => $this->mgrUser->id, 'author_name' => 'ICT Manager',
            'entity_id' => $this->entity->id, 'department_id' => $this->deptIct->id, 'avatars' => [],
        ]);

        $data = $this->actingAs($this->staffUser)->getJson('/api/v1/team-notes')->json('data');
        $this->assertTrue(collect($data)->contains(fn ($d) => $d['id'] === (string) $note->id));
    }

    public function test_assert_no_cycle_detects_cycle_within_transaction(): void
    {
        $service = app(EmployeeHierarchyService::class);

        $this->expectException(\Illuminate\Validation\ValidationException::class);
        $service->assertNoCycle((int) $this->mgrEmp->id, (int) $this->staffEmp->id);
    }

    public function test_manager_cannot_initiate_lifecycle_promotion_for_own_boss(): void
    {
        $this->actingAs($this->mgrUser)
            ->postJson('/api/v1/governance/lifecycle-events', [
                'employeeId' => $this->adminEmp->id,
                'eventType' => 'PROMOTION',
                'triggerReason' => 'Self-promotion attempt',
                'details' => ['newRole' => 'CEO', 'newGrade' => 'Grade 0'],
            ])
            ->assertStatus(403);
    }
}
