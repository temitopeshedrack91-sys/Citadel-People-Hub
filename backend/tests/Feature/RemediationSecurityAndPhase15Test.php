<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\ClaimEvent;
use App\Models\ClaimRequest;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLoan;
use App\Models\Entity;
use App\Models\ExpenseType;
use App\Models\HubDocument;
use App\Models\OffboardingRequest;
use App\Models\RealtimeEvent;
use App\Models\TeamNote;
use App\Models\Timesheet;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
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
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
        ]);

        $this->employee1User = User::factory()->create([
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->employee1->staff_id,
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
        ]);

        $this->employee2User = User::factory()->create([
            'email' => 'kemi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->employee2->staff_id,
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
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

    public function test_it_clearance_is_limited_to_a_supervisor_in_the_employee_hierarchy(): void
    {
        $unrelatedManagerEmployee = Employee::create([
            'staff_id' => 'CGCC-099',
            'first_name' => 'Unrelated',
            'last_name' => 'Manager',
            'full_name' => 'Unrelated Manager',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Manager',
            'status' => 'Active',
        ]);
        $unrelatedManager = User::create([
            'name' => 'Unrelated Manager',
            'email' => 'unrelated-manager@citadel.ng',
            'password' => Hash::make('SecretPassword123!'),
            'role' => 'MANAGER',
            'staff_id' => $unrelatedManagerEmployee->staff_id,
            'is_active' => true,
        ]);
        $exit = OffboardingRequest::create([
            'employee_id' => $this->employee1->id,
            'manager_id' => $this->managerEmp->id,
            'manager_name' => $this->managerEmp->full_name,
            'resignation_date' => '2026-12-01',
            'proposed_last_day' => '2027-01-05',
            'notice_period_days' => 35,
            'notice_compliant' => true,
            'reason' => 'Personal reasons.',
            'manager_endorsed' => true,
            'hr_verified' => true,
            'status' => 'INTERVIEW_SCHEDULED',
            'exit_interview' => ['completedAt' => now()->toISOString()],
            'clearances' => ['it' => false, 'facilities' => false, 'finance' => false, 'hr' => false],
            'clearance_notes' => [],
            'version' => 1,
        ]);

        $this->actingAs($unrelatedManager)
            ->patchJson("/api/v1/offboarding/requests/{$exit->id}/clearance", [
                'department' => 'it',
                'cleared' => true,
            ])
            ->assertForbidden();

        $this->actingAs($this->managerUser)
            ->patchJson("/api/v1/offboarding/requests/{$exit->id}/clearance", [
                'department' => 'it',
                'cleared' => true,
                'version' => 1,
            ])
            ->assertOk()
            ->assertJsonPath('data.clearances.it', true);
    }

    public function test_report_date_and_year_filters_reject_invalid_values(): void
    {
        $this->actingAs($this->hrUser)
            ->getJson('/api/v1/reports/attendance-summary?startDate=not-a-date')
            ->assertUnprocessable();
        $this->actingAs($this->hrUser)
            ->getJson('/api/v1/reports/leave-utilization?year=2101')
            ->assertUnprocessable();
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

    public function test_claim_blocks_admin_self_disbursement_and_publishes_scoped_realtime(): void
    {
        $event = ClaimEvent::create(['name' => 'Travel', 'code' => 'TRV', 'status' => 'Active', 'is_active' => true]);
        $type = ExpenseType::create(['name' => 'Flight', 'code' => 'FLT', 'status' => 'Active', 'is_active' => true]);

        $adminEmp = Employee::create([
            'staff_id' => 'CGCC-099',
            'first_name' => 'System',
            'last_name' => 'Admin',
            'full_name' => 'System Admin',
            'email' => 'sysadmin@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Administrator',
            'status' => 'Active',
        ]);
        $adminUser = User::factory()->create([
            'email' => 'sysadmin@citadel.ng',
            'role' => 'ADMIN',
            'staff_id' => 'CGCC-099',
        ]);

        // Admin submits own claim
        $res = $this->actingAs($adminUser)
            ->postJson('/api/v1/claims/requests', [
                'claim_event_id' => $event->id,
                'status' => 'SUBMITTED',
                'expenses' => [
                    [
                        'expense_type_id' => $type->id,
                        'expense_date' => '2026-11-28',
                        'amount' => 15000,
                    ],
                ],
            ])
            ->assertCreated();

        $claimId = $res->json('data.id');

        // HR approves Admin's claim
        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/claims/requests/{$claimId}/action", ['action' => 'APPROVE'])
            ->assertOk();

        // Admin MUST NOT be allowed to disburse/PAY their own claim
        $this->actingAs($adminUser)
            ->postJson("/api/v1/claims/requests/{$claimId}/action", ['action' => 'PAY'])
            ->assertForbidden();

        // Realtime event must include employeeId for scoped delivery
        $ev = RealtimeEvent::query()->where('table_name', 'claim_requests')->latest('id')->first();
        $this->assertNotNull($ev);
        $this->assertEquals($adminEmp->id, $ev->payload['employeeId'] ?? null);
    }

    public function test_timesheet_enforces_owner_only_edits_null_id_isolation_and_blocks_self_approval(): void
    {
        // Department head with null department_id must NOT see/access unrelated employee timesheets
        $nullDeptHead = User::factory()->create([
            'email' => 'nulldept@citadel.ng',
            'role' => 'DEPARTMENT_HEAD',
            'department_id' => null,
        ]);

        // Employee1 drafts and submits own timesheet
        $draft = $this->actingAs($this->employee1User)
            ->postJson('/api/v1/timesheets', [
                'employeeId' => $this->employee1->id,
                'periodStart' => '2026-11-23',
                'periodEnd' => '2026-11-27',
                'items' => [
                    [
                        'activityName' => 'Server Monitoring',
                        'date' => '2026-11-23',
                        'durationHours' => 8,
                    ],
                ],
            ])
            ->assertCreated();

        $tsId = $draft->json('data.id');

        // Manager cannot overwrite/edit employee1's draft timesheet directly
        $this->actingAs($this->managerUser)
            ->postJson('/api/v1/timesheets', [
                'employeeId' => $this->employee1->id,
                'periodStart' => '2026-11-23',
                'periodEnd' => '2026-11-27',
                'items' => [
                    [
                        'activityName' => 'Overwritten by Manager',
                        'date' => '2026-11-23',
                        'durationHours' => 4,
                    ],
                ],
            ])
            ->assertForbidden();

        // Null-ID Department Head cannot view employee1's timesheet
        $this->actingAs($nullDeptHead)
            ->getJson("/api/v1/timesheets/{$tsId}")
            ->assertForbidden();

        // HR drafts & submits own timesheet and must be blocked from self-approving
        $hrTs = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/timesheets', [
                'employeeId' => $this->hrEmp->id,
                'periodStart' => '2026-11-23',
                'periodEnd' => '2026-11-27',
                'items' => [
                    [
                        'activityName' => 'HR Policy Audit',
                        'date' => '2026-11-23',
                        'durationHours' => 8,
                    ],
                ],
            ])
            ->assertCreated();

        $hrTsId = $hrTs->json('data.id');
        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/timesheets/{$hrTsId}/submit")
            ->assertOk();

        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/timesheets/{$hrTsId}/approve")
            ->assertForbidden();
    }

    public function test_document_normalizes_entity_scope_and_isolates_employee_compliance_docs(): void
    {
        Storage::fake(config('filesystems.default'));
        $this->employee1User->update(['entity_id' => $this->entity->id, 'department_id' => $this->department->id]);

        // Document scoped to 'CGCC' must still match user with normalized entity_id 'entity-cgcc'
        HubDocument::create([
            'title' => 'CGCC Policy Handbook',
            'file_name' => 'policy.pdf',
            'file_size' => 1024,
            'file_type' => 'application/pdf',
            'category' => 'Company Policy',
            'access_level' => 'Departmental',
            'entity_scope' => 'CGCC',
            'department_scope' => 'ict',
            'uploaded_by' => $this->hrUser->id,
            'version' => '1.0',
            'storage_path' => 'hub-documents/policy.pdf',
            'is_sensitive' => false,
        ]);

        $this->actingAs($this->employee1User)
            ->getJson('/api/v1/documents')
            ->assertOk()
            ->assertJsonFragment(['title' => 'CGCC Policy Handbook']);

        // Unrelated employee cannot inspect another employee's compliance documents
        $this->actingAs($this->employee2User)
            ->getJson("/api/v1/employees/{$this->employee1->id}/documents")
            ->assertForbidden();

        // Direct supervisor can view subordinate's compliance documents
        $this->actingAs($this->managerUser)
            ->getJson("/api/v1/employees/{$this->employee1->id}/documents")
            ->assertOk();
    }

    public function test_realtime_fails_closed_for_untargeted_scoped_events_and_blocks_viewer(): void
    {
        $untargetedLeave = RealtimeEvent::create([
            'table_name' => 'leave_requests',
            'event_type' => 'UPDATE',
            'record_id' => '999',
            'payload' => ['status' => 'Approved'], // missing employeeId
        ]);

        $otherEmployeeTimesheet = RealtimeEvent::create([
            'table_name' => 'timesheets',
            'event_type' => 'UPDATE',
            'record_id' => '55',
            'payload' => ['employeeId' => $this->employee2->id, 'status' => 'SUBMITTED'],
        ]);

        $ownLeave = RealtimeEvent::create([
            'table_name' => 'leave_requests',
            'event_type' => 'UPDATE',
            'record_id' => '12',
            'payload' => ['employeeId' => $this->employee1->id, 'status' => 'Approved'],
        ]);

        // Employee1 should only receive ownLeave (untargetedLeave & otherEmployeeTimesheet dropped)
        $empEvents = $this->actingAs($this->employee1User)
            ->getJson('/api/v1/realtime/events?since=0')
            ->assertOk()
            ->json('data.events');

        $empIds = array_column($empEvents, 'id');
        $this->assertNotContains($untargetedLeave->id, $empIds);
        $this->assertNotContains($otherEmployeeTimesheet->id, $empIds);
        $this->assertContains($ownLeave->id, $empIds);

        // Viewer must receive none of the confidential/workflow events
        $viewerEvents = $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/realtime/events?since=0')
            ->assertOk()
            ->json('data.events');

        $viewerIds = array_column($viewerEvents, 'id');
        $this->assertNotContains($untargetedLeave->id, $viewerIds);
        $this->assertNotContains($ownLeave->id, $viewerIds);
    }

    public function test_leave_requests_cursor_pagination_filters_and_rbac(): void
    {
        $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/leave-requests?limit=2')
            ->assertForbidden();

        // Create leave requests with non-monotonic applied_date vs id to test tuple keyset pagination
        $leaveOldest = \App\Models\LeaveRequest::create([
            'employee_id' => $this->employee1->id,
            'employee_staff_id' => $this->employee1->staff_id,
            'employee_name' => $this->employee1->full_name,
            'department_name' => 'ICT',
            'entity_name' => 'CGCC',
            'leave_type' => 'Annual Leave',
            'start_date' => '2026-12-01',
            'end_date' => '2026-12-02',
            'total_days' => 2,
            'reason' => 'Rest A',
            'status' => 'Approved',
            'approval_stage' => 'COMPLETE',
            'applied_date' => '2026-11-10',
        ]);

        $leaveMiddle = \App\Models\LeaveRequest::create([
            'employee_id' => $this->employee2->id,
            'employee_staff_id' => $this->employee2->staff_id,
            'employee_name' => $this->employee2->full_name,
            'department_name' => 'ICT',
            'entity_name' => 'CGCC',
            'leave_type' => 'Sick Leave',
            'start_date' => '2026-12-05',
            'end_date' => '2026-12-05',
            'total_days' => 1,
            'reason' => 'Clinic',
            'status' => 'Pending Review',
            'approval_stage' => 'HR',
            'applied_date' => '2026-11-28',
        ]);

        $leaveTie = \App\Models\LeaveRequest::create([
            'employee_id' => $this->employee1->id,
            'employee_staff_id' => $this->employee1->staff_id,
            'employee_name' => $this->employee1->full_name,
            'department_name' => 'ICT',
            'entity_name' => 'CGCC',
            'leave_type' => 'Casual Leave',
            'start_date' => '2026-12-10',
            'end_date' => '2026-12-10',
            'total_days' => 1,
            'reason' => 'Errand',
            'status' => 'Submitted',
            'approval_stage' => 'MANAGER',
            'applied_date' => '2026-11-28',
        ]);

        $this->actingAs($this->hrUser)
            ->getJson('/api/v1/leave-requests?cursor=0')
            ->assertUnprocessable();

        $page1 = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/leave-requests?limit=2')
            ->assertOk();

        $page1Ids = array_column($page1->json('data'), 'id');
        $this->assertEquals([$leaveTie->id, $leaveMiddle->id], array_map('intval', $page1Ids));
        $this->assertTrue($page1->json('meta.has_more'));
        $this->assertSame(3, $page1->json('meta.counts.all'));
        $this->assertSame(1, $page1->json('meta.counts.hr_stage'));
        $this->assertSame(1, $page1->json('meta.counts.approved'));

        $cursor = $page1->json('meta.next_cursor');
        $page2 = $this->actingAs($this->hrUser)
            ->getJson("/api/v1/leave-requests?limit=2&cursor={$cursor}")
            ->assertOk();

        $page2Ids = array_column($page2->json('data'), 'id');
        $this->assertEquals([$leaveOldest->id], array_map('intval', $page2Ids));
        $this->assertFalse($page2->json('meta.has_more'));

        $filtered = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/leave-requests?status=hr_stage&search=Kemi')
            ->assertOk();
        $this->assertCount(1, $filtered->json('data'));
        $this->assertSame((int) $leaveMiddle->id, (int) $filtered->json('data.0.id'));
    }

    public function test_attendance_timesheets_and_biometric_punches_cursor_pagination(): void
    {
        $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/attendance?limit=2')
            ->assertForbidden();

        $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/timesheets?limit=2')
            ->assertForbidden();

        $att1 = \App\Models\AttendanceRecord::create([
            'employee_id' => $this->employee1->id,
            'employee_staff_id' => $this->employee1->staff_id,
            'employee_name' => $this->employee1->full_name,
            'entity_name' => 'CGCC',
            'department_name' => 'ICT',
            'date' => '2026-11-26',
            'status' => 'Present',
            'verification_source' => 'Biometric_ZKTeco',
        ]);

        $att2 = \App\Models\AttendanceRecord::create([
            'employee_id' => $this->employee2->id,
            'employee_staff_id' => $this->employee2->staff_id,
            'employee_name' => $this->employee2->full_name,
            'entity_name' => 'CGCC',
            'department_name' => 'ICT',
            'date' => '2026-11-28',
            'status' => 'Late',
            'verification_source' => 'Biometric_ZKTeco',
        ]);

        $attPage1 = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/attendance?limit=1')
            ->assertOk();
        $this->assertSame((string) $att2->id, (string) $attPage1->json('data.0.id'));
        $this->assertTrue($attPage1->json('meta.has_more'));
        $this->assertEquals(['2026-11-28', '2026-11-26'], $attPage1->json('meta.available_dates'));

        $attCursor = $attPage1->json('meta.next_cursor');
        $attPage2 = $this->actingAs($this->hrUser)
            ->getJson("/api/v1/attendance?limit=1&cursor={$attCursor}")
            ->assertOk();
        $this->assertSame((string) $att1->id, (string) $attPage2->json('data.0.id'));
        $this->assertFalse($attPage2->json('meta.has_more'));

        // Timesheets cursor pagination
        $tsOld = Timesheet::create([
            'employee_id' => $this->employee1->id,
            'period_start' => '2026-11-09',
            'period_end' => '2026-11-13',
            'status' => 'APPROVED',
            'total_hours' => 40,
        ]);
        $tsNew = Timesheet::create([
            'employee_id' => $this->employee2->id,
            'period_start' => '2026-11-23',
            'period_end' => '2026-11-27',
            'status' => 'SUBMITTED',
            'total_hours' => 38,
        ]);

        $tsPage1 = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/timesheets?limit=1')
            ->assertOk();
        $this->assertSame((int) $tsNew->id, (int) $tsPage1->json('data.0.id'));
        $this->assertTrue($tsPage1->json('meta.has_more'));

        $tsCursor = $tsPage1->json('meta.next_cursor');
        $tsPage2 = $this->actingAs($this->hrUser)
            ->getJson("/api/v1/timesheets?limit=1&cursor={$tsCursor}")
            ->assertOk();
        $this->assertSame((int) $tsOld->id, (int) $tsPage2->json('data.0.id'));
        $this->assertFalse($tsPage2->json('meta.has_more'));
    }
}
