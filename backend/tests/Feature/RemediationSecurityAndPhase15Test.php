<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLoan;
use App\Models\Entity;
use App\Models\TeamNote;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class RemediationSecurityAndPhase15Test extends TestCase
{
    use RefreshDatabase;

    private Entity $entity;
    private Department $department;
    private Employee $employee1;
    private Employee $employee2;
    private Employee $managerEmp;
    private Employee $hrEmp;
    private User $employee1User;
    private User $employee2User;
    private User $managerUser;
    private User $hrUser;
    private User $viewerUser;

    protected function setUp(): void
    {
        parent::setUp();

        $this->entity = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'is_active' => true,
        ]);

        $this->department = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->managerEmp = Employee::create([
            'staff_id' => 'CGCC-002',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'full_name' => 'Engr. Femi Olatunji',
            'email' => 'femi@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Head of Technology',
            'status' => 'Active',
        ]);

        $this->employee1 = Employee::create([
            'staff_id' => 'CGCC-004',
            'first_name' => 'Bayu',
            'last_name' => 'Wirawan',
            'full_name' => 'Bayu Wirawan',
            'email' => 'bayu@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Systems Engineer',
            'manager_id' => (string) $this->managerEmp->id,
            'manager_name' => $this->managerEmp->full_name,
            'status' => 'Active',
        ]);

        $this->employee2 = Employee::create([
            'staff_id' => 'CGCC-005',
            'first_name' => 'Kemi',
            'last_name' => 'Benson',
            'full_name' => 'Kemi Benson',
            'email' => 'kemi@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Junior Associate',
            'status' => 'Active',
        ]);

        $this->hrEmp = Employee::create([
            'staff_id' => 'CGCC-001',
            'first_name' => 'Bukola',
            'last_name' => 'Adeleke',
            'full_name' => 'Dr. Bukola Adeleke',
            'email' => 'bukola@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Chief People Officer',
            'status' => 'Active',
        ]);

        $this->managerUser = User::factory()->create([
            'email' => 'femi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'MANAGER',
            'staff_id' => $this->managerEmp->staff_id,
        ]);

        $this->employee1User = User::factory()->create([
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->employee1->staff_id,
        ]);

        $this->employee2User = User::factory()->create([
            'email' => 'kemi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->employee2->staff_id,
        ]);

        $this->hrUser = User::factory()->create([
            'email' => 'bukola@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'HR_STAFF',
            'staff_id' => $this->hrEmp->staff_id,
        ]);

        $this->viewerUser = User::factory()->create([
            'email' => 'viewer@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'VIEWER',
            'staff_id' => 'CGCC-008',
        ]);
    }

    public function test_team_notes_persist_in_database_and_block_viewer_mutations(): void
    {
        $this->actingAs($this->viewerUser)
            ->postJson('/api/v1/team-notes', [
                'title' => 'Unauthorized Note',
                'category' => 'Incoming',
                'description' => 'Should be rejected for VIEWER.',
            ])
            ->assertForbidden();

        $created = $this->actingAs($this->employee1User)
            ->postJson('/api/v1/team-notes', [
                'title' => 'Shift Handover',
                'category' => 'Ongoing',
                'description' => 'Server maintenance checklist handed over.',
                'collaborators' => 'Collaborate with Engr. Femi Olatunji',
            ])
            ->assertCreated();

        $noteId = $created->json('data.id');
        $this->assertDatabaseHas('team_notes', ['id' => $noteId, 'title' => 'Shift Handover']);

        $this->actingAs($this->managerUser)
            ->getJson('/api/v1/team-notes')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Shift Handover']);

        // Unrelated peer cannot delete another user's note
        $this->actingAs($this->employee2User)
            ->deleteJson("/api/v1/team-notes/{$noteId}")
            ->assertForbidden();

        // Author can delete own note
        $this->actingAs($this->employee1User)
            ->deleteJson("/api/v1/team-notes/{$noteId}")
            ->assertOk();
    }

    public function test_employee_can_submit_self_service_loan_with_atomic_sequence_and_cannot_self_approve(): void
    {
        // Employee cannot submit a loan for another employee
        $this->actingAs($this->employee1User)
            ->postJson('/api/v1/payroll/loans', [
                'employee_id' => $this->employee2->id,
                'principal_amount' => 150000,
                'installment_count' => 6,
                'issued_date' => '2026-11-28',
            ])
            ->assertForbidden();

        // Employee submits self-service loan
        $res = $this->actingAs($this->employee1User)
            ->postJson('/api/v1/payroll/loans', [
                'principal_amount' => 150000,
                'installment_count' => 6,
                'issued_date' => '2026-11-28',
            ])
            ->assertCreated();

        $loanRef = $res->json('data.loan_reference');
        $this->assertMatchesRegularExpression('/^LN-\d{4}-\d{4}$/', $loanRef);
        $this->assertEquals('pending_supervisor', $res->json('data.status'));

        // HR user creates own loan and must be blocked from self-approving it
        $hrLoan = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/loans', [
                'employee_id' => $this->hrEmp->id,
                'principal_amount' => 200000,
                'installment_count' => 5,
                'issued_date' => '2026-11-28',
            ])
            ->assertCreated();

        $this->actingAs($this->hrUser)
            ->patchJson('/api/v1/payroll/loans/'.$hrLoan->json('data.id').'/approve', [
                'step' => 'final',
            ])
            ->assertForbidden();
    }

    public function test_offboarding_rejects_non_supervisor_manager_selection_and_self_endorsement(): void
    {
        // Selecting a non-supervisory peer as managerId fails validation
        $this->actingAs($this->employee1User)
            ->postJson('/api/v1/offboarding/requests', [
                'employeeId' => $this->employee1->id,
                'resignationDate' => '2026-12-01',
                'proposedLastDay' => '2027-01-05',
                'reason' => 'Relocating abroad.',
                'managerId' => $this->employee2->id,
            ])
            ->assertUnprocessable();

        // Selecting eligible supervisor succeeds
        $exit = $this->actingAs($this->employee1User)
            ->postJson('/api/v1/offboarding/requests', [
                'employeeId' => $this->employee1->id,
                'resignationDate' => '2026-12-01',
                'proposedLastDay' => '2027-01-05',
                'reason' => 'Relocating abroad.',
                'managerId' => $this->managerEmp->id,
            ])
            ->assertCreated();

        $exitId = $exit->json('data.id');

        // Self-endorsement is forbidden even if HR/manager tries to endorse their own exit
        $hrExit = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/offboarding/requests', [
                'employeeId' => $this->hrEmp->id,
                'resignationDate' => '2026-12-01',
                'proposedLastDay' => '2027-01-05',
                'reason' => 'Sabbatical transition.',
            ])
            ->assertCreated();

        $this->actingAs($this->hrUser)
            ->postJson('/api/v1/offboarding/requests/'.$hrExit->json('data.id').'/manager-endorse', [
                'managerComments' => 'Self-endorse attempt',
            ])
            ->assertForbidden();

        // Line manager can endorse direct report's resignation
        $this->actingAs($this->managerUser)
            ->postJson("/api/v1/offboarding/requests/{$exitId}/manager-endorse", [
                'managerComments' => 'Handover confirmed.',
            ])
            ->assertOk();
    }

    public function test_governance_blocks_viewer_and_audit_logs_support_cursor_pagination(): void
    {
        $this->actingAs($this->viewerUser)
            ->postJson('/api/v1/governance/profile-change-requests', [
                'employeeId' => $this->employee1->id,
                'changes' => [
                    ['fieldKey' => 'phone', 'newValue' => '+2348000001111'],
                ],
                'reason' => 'Viewer mutation attempt',
            ])
            ->assertForbidden();

        $adminUser = User::factory()->create([
            'email' => 'admin@citadel.ng',
            'role' => 'ADMIN',
        ]);

        for ($i = 1; $i <= 3; $i++) {
            AuditLog::create([
                'user_id' => $adminUser->id,
                'user_name' => 'Admin',
                'user_role' => 'ADMIN',
                'module' => 'System',
                'action' => "Action {$i}",
                'severity' => 'Info',
            ]);
        }

        $page1 = $this->actingAs($adminUser)
            ->getJson('/api/v1/audit-logs?limit=2')
            ->assertOk();

        $this->assertCount(2, $page1->json('data'));
        $this->assertTrue($page1->json('meta.has_more'));
        $nextCursor = $page1->json('meta.next_cursor');
        $this->assertNotNull($nextCursor);

        $page2 = $this->actingAs($adminUser)
            ->getJson("/api/v1/audit-logs?limit=2&cursor={$nextCursor}")
            ->assertOk();

        $this->assertNotEmpty($page2->json('data'));
    }
}
