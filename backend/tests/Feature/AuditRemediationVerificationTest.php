<?php

namespace Tests\Feature;

use App\Models\AttendanceRecord;
use App\Models\Candidate;
use App\Models\ClaimRequest;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\ExpenseType;
use App\Models\HubDocument;
use App\Models\JobVacancy;
use App\Models\Kpi;
use App\Models\LeaveCategory;
use App\Models\OffboardingRequest;
use App\Models\OnboardingChecklistTemplate;
use App\Models\OnboardingJourney;
use App\Models\PayGrade;
use App\Models\PerformanceReview;
use App\Models\ProfileChangeRequest;
use App\Models\Project;
use App\Models\RealtimeEvent;
use App\Models\SystemNotification;
use App\Models\Task;
use App\Models\TeamNote;
use App\Models\User;
use App\Support\RoleAuthorization;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class AuditRemediationVerificationTest extends TestCase
{
    use RefreshDatabase;

    private Entity $cgcc;
    private Entity $csog;
    private Department $ictDept;
    private Department $opsDept;
    private Department $csogDept;
    private Employee $bossEmp;
    private Employee $managerEmp;
    private Employee $staffEmp;
    private Employee $peerEmp;
    private Employee $otherEntityEmp;
    private Employee $hrEmp;
    private User $adminUser;
    private User $hrUser;
    private User $managerUser;
    private User $staffUser;
    private User $peerUser;
    private User $viewerUser;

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

        $this->ictDept = Department::create([
            'entity_id' => $this->cgcc->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->opsDept = Department::create([
            'entity_id' => $this->cgcc->id,
            'name' => 'Operations',
            'code' => 'CGCC-OPS',
            'is_active' => true,
        ]);

        $this->csogDept = Department::create([
            'entity_id' => $this->csog->id,
            'name' => 'Faculty',
            'code' => 'CSOG-FAC',
            'is_active' => true,
        ]);

        $this->bossEmp = Employee::create([
            'staff_id' => 'CGCC-000',
            'first_name' => 'Tunde',
            'last_name' => 'Bakare',
            'full_name' => 'Pastor Tunde Bakare',
            'email' => 'pastor@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'Serving Overseer',
            'status' => 'Active',
        ]);

        $this->managerEmp = Employee::create([
            'staff_id' => 'CGCC-002',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'full_name' => 'Engr. Femi Olatunji',
            'email' => 'femi@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'Head of Technology',
            'manager_id' => (string) $this->bossEmp->id,
            'manager_name' => $this->bossEmp->full_name,
            'status' => 'Active',
        ]);

        $this->staffEmp = Employee::create([
            'staff_id' => 'CGCC-004',
            'first_name' => 'Bayu',
            'last_name' => 'Wirawan',
            'full_name' => 'Bayu Wirawan',
            'email' => 'bayu@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'Systems Engineer',
            'manager_id' => (string) $this->managerEmp->id,
            'manager_name' => $this->managerEmp->full_name,
            'status' => 'Active',
        ]);

        $this->peerEmp = Employee::create([
            'staff_id' => 'CGCC-005',
            'first_name' => 'Kemi',
            'last_name' => 'Benson',
            'full_name' => 'Kemi Benson',
            'email' => 'kemi@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'Systems Analyst',
            'manager_id' => (string) $this->bossEmp->id,
            'manager_name' => $this->bossEmp->full_name,
            'status' => 'Active',
        ]);

        $this->otherEntityEmp = Employee::create([
            'staff_id' => 'CSOG-001',
            'first_name' => 'Chidi',
            'last_name' => 'Okeke',
            'full_name' => 'Chidi Okeke',
            'email' => 'chidi@csog.ng',
            'entity_id' => $this->csog->id,
            'department_id' => $this->csogDept->id,
            'job_title' => 'Lecturer',
            'status' => 'Active',
        ]);

        $this->hrEmp = Employee::create([
            'staff_id' => 'CGCC-001',
            'first_name' => 'Bukola',
            'last_name' => 'Adeleke',
            'full_name' => 'Dr. Bukola Adeleke',
            'email' => 'bukola@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->opsDept->id,
            'job_title' => 'Chief People Officer',
            'status' => 'Active',
        ]);

        $this->adminUser = User::factory()->create([
            'email' => 'sysadmin@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'ADMIN',
            'is_active' => true,
        ]);

        $this->hrUser = User::factory()->create([
            'email' => 'bukola@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'HR_STAFF',
            'staff_id' => $this->hrEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->opsDept->id,
            'is_active' => true,
        ]);

        $this->managerUser = User::factory()->create([
            'email' => 'femi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'MANAGER',
            'staff_id' => $this->managerEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);

        $this->staffUser = User::factory()->create([
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->staffEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);

        $this->peerUser = User::factory()->create([
            'email' => 'kemi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->peerEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);

        $this->viewerUser = User::factory()->create([
            'email' => 'viewer@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'VIEWER',
            'is_active' => true,
        ]);
    }

    public function test_visible_employees_scopes_viewer_employee_and_manager_strictly(): void
    {
        $viewerIds = RoleAuthorization::visibleEmployees($this->viewerUser)->pluck('id')->all();
        $this->assertSame([], $viewerIds);

        $staffIds = RoleAuthorization::visibleEmployees($this->staffUser)->pluck('id')->all();
        $this->assertSame([$this->staffEmp->id], $staffIds);

        $managerIds = RoleAuthorization::visibleEmployees($this->managerUser)->pluck('id')->sort()->values()->all();
        $this->assertSame([$this->managerEmp->id, $this->staffEmp->id], $managerIds);
        $this->assertNotContains($this->bossEmp->id, $managerIds);
        $this->assertNotContains($this->peerEmp->id, $managerIds);
    }

    public function test_viewer_is_blocked_from_pay_grades_vacancies_kpis_and_governance(): void
    {
        PayGrade::create(['name' => 'Executive Band', 'currency' => 'NGN', 'min_salary' => 500000, 'max_salary' => 900000, 'is_active' => true]);
        JobVacancy::create(['name' => 'Senior Architect', 'hiring_manager_id' => $this->managerEmp->id, 'positions_count' => 1, 'status' => 'Active']);
        Kpi::create(['indicator' => 'Delivery Quality', 'min_rating' => 1, 'max_rating' => 5, 'weight' => 100, 'is_active' => true]);

        $this->actingAs($this->viewerUser, 'sanctum')->getJson('/api/v1/pay-grades')->assertForbidden();
        $this->actingAs($this->viewerUser, 'sanctum')->getJson('/api/v1/recruitment/vacancies')->assertForbidden();
        $this->actingAs($this->viewerUser, 'sanctum')->getJson('/api/v1/performance/kpis')->assertForbidden();
        $this->actingAs($this->viewerUser, 'sanctum')->getJson('/api/v1/governance/profile-changes')->assertForbidden();
        $this->actingAs($this->viewerUser, 'sanctum')->getJson('/api/v1/governance/lifecycle-events')->assertForbidden();
    }

    public function test_manager_cannot_promote_their_own_boss_and_profile_changes_are_scoped(): void
    {
        $this->actingAs($this->managerUser, 'sanctum')
            ->postJson('/api/v1/governance/lifecycle-events', [
                'employeeId' => $this->bossEmp->id,
                'eventType' => 'PROMOTION',
                'effectiveDate' => now()->toDateString(),
                'newJobTitle' => 'General Overseer',
            ])
            ->assertForbidden();

        ProfileChangeRequest::create([
            'employee_id' => $this->peerEmp->id,
            'requested_by_user_id' => $this->peerUser->id,
            'changes' => ['phone' => '08012345678'],
            'status' => 'Pending',
        ]);
        ProfileChangeRequest::create([
            'employee_id' => $this->staffEmp->id,
            'requested_by_user_id' => $this->staffUser->id,
            'changes' => ['phone' => '08087654321'],
            'status' => 'Pending',
        ]);

        $staffResponse = $this->actingAs($this->staffUser, 'sanctum')
            ->getJson('/api/v1/governance/profile-changes')
            ->assertOk();
        $this->assertCount(1, $staffResponse->json('data'));
        $this->assertSame($this->staffEmp->id, $staffResponse->json('data.0.employeeId'));

        $mgrResponse = $this->actingAs($this->managerUser, 'sanctum')
            ->getJson('/api/v1/governance/profile-changes')
            ->assertOk();
        $this->assertCount(1, $mgrResponse->json('data'));
        $this->assertSame($this->staffEmp->id, $mgrResponse->json('data.0.employeeId'));
    }

    public function test_offboarding_clearance_blocks_self_and_unauthorized_peers(): void
    {
        $offboarding = OffboardingRequest::create([
            'employee_id' => $this->staffEmp->id,
            'manager_id' => $this->managerEmp->id,
            'resignation_date' => now()->toDateString(),
            'last_working_day' => now()->addDays(30)->toDateString(),
            'notice_period_days' => 30,
            'reason_for_leaving' => 'Relocation',
            'status' => 'CLEARANCE_IN_PROGRESS',
            'version' => 1,
        ]);

        // Employee cannot self-clear
        $this->actingAs($this->staffUser, 'sanctum')
            ->postJson("/api/v1/offboarding/{$offboarding->id}/clearance", ['department' => 'it', 'cleared' => true])
            ->assertForbidden();

        // Unrelated peer cannot clear
        $this->actingAs($this->peerUser, 'sanctum')
            ->postJson("/api/v1/offboarding/{$offboarding->id}/clearance", ['department' => 'it', 'cleared' => true])
            ->assertForbidden();

        // Assigned supervisor can clear IT
        $this->actingAs($this->managerUser, 'sanctum')
            ->postJson("/api/v1/offboarding/{$offboarding->id}/clearance", ['department' => 'it', 'cleared' => true])
            ->assertOk();
    }

    public function test_sensitive_documents_restricted_to_hr_and_admin(): void
    {
        Storage::fake('local');

        $sensitiveDoc = HubDocument::create([
            'title' => 'Confidential Disciplinary Warning',
            'category' => 'HR Policy',
            'entity_name' => 'CGCC',
            'access_level' => 'All_Staff',
            'employee_id' => $this->staffEmp->id,
            'is_sensitive' => true,
            'file_size' => '10 KB',
            'file_type' => 'PDF',
            'file_path' => 'documents/secret.pdf',
            'uploaded_by' => 'HR',
        ]);

        $normalDoc = HubDocument::create([
            'title' => 'Staff Handbook',
            'category' => 'Policy',
            'entity_name' => 'CGCC',
            'access_level' => 'All_Staff',
            'employee_id' => $this->staffEmp->id,
            'is_sensitive' => false,
            'file_size' => '12 KB',
            'file_type' => 'PDF',
            'file_path' => 'documents/handbook.pdf',
            'uploaded_by' => 'HR',
        ]);

        $staffIndex = $this->actingAs($this->staffUser, 'sanctum')
            ->getJson('/api/v1/documents')
            ->assertOk();
        $returnedIds = collect($staffIndex->json('data'))->pluck('id')->all();
        $this->assertContains($normalDoc->id, $returnedIds);
        $this->assertNotContains($sensitiveDoc->id, $returnedIds);

        $empDocs = $this->actingAs($this->staffUser, 'sanctum')
            ->getJson("/api/v1/employees/{$this->staffEmp->id}/documents")
            ->assertOk();
        $empDocIds = collect($empDocs->json('data'))->pluck('id')->all();
        $this->assertNotContains($sensitiveDoc->id, $empDocIds);

        // HR sees sensitive doc
        $hrIndex = $this->actingAs($this->hrUser, 'sanctum')
            ->getJson('/api/v1/documents')
            ->assertOk();
        $this->assertContains($sensitiveDoc->id, collect($hrIndex->json('data'))->pluck('id')->all());
    }

    public function test_team_notes_scoped_by_entity_and_department(): void
    {
        TeamNote::create([
            'author_user_id' => $this->hrUser->id,
            'author_name' => $this->hrUser->name,
            'entity_id' => $this->csog->id,
            'department_id' => $this->csogDept->id,
            'body' => 'CSOG private note',
        ]);
        TeamNote::create([
            'author_user_id' => $this->managerUser->id,
            'author_name' => $this->managerUser->name,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'body' => 'ICT team standup note',
        ]);

        $response = $this->actingAs($this->staffUser, 'sanctum')
            ->getJson('/api/v1/team-notes')
            ->assertOk();
        $bodies = collect($response->json('data'))->pluck('body')->all();
        $this->assertContains('ICT team standup note', $bodies);
        $this->assertNotContains('CSOG private note', $bodies);
    }

    public function test_leave_ignores_client_supplied_manager_and_blocks_self_approval(): void
    {
        $category = LeaveCategory::create([
            'name' => 'Annual Leave',
            'code' => 'AL',
            'default_days_per_year' => 20,
            'requires_hr_approval' => true,
        ]);

        // Client attempts to route request to peer instead of true manager
        $created = $this->actingAs($this->staffUser, 'sanctum')
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => $this->staffEmp->id,
                'leaveCategoryId' => $category->id,
                'startDate' => now()->addDays(10)->format('Y-m-d'),
                'endDate' => now()->addDays(12)->format('Y-m-d'),
                'reason' => 'Annual rest',
                'managerId' => $this->peerEmp->id,
            ])
            ->assertCreated();

        $leaveId = $created->json('data.id');
        $this->assertSame((string) $this->managerEmp->id, (string) $created->json('data.managerId'));

        // Self-approval by requester is forbidden even if HR/Admin
        $hrLeave = $this->actingAs($this->hrUser, 'sanctum')
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => $this->hrEmp->id,
                'leaveCategoryId' => $category->id,
                'startDate' => now()->addDays(15)->format('Y-m-d'),
                'endDate' => now()->addDays(16)->format('Y-m-d'),
                'reason' => 'HR rest',
            ])
            ->assertCreated();

        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson("/api/v1/leave-requests/{$hrLeave->json('data.id')}/action", [
                'action' => 'approve',
            ])
            ->assertForbidden();

        // Legitimate manager can approve staff leave Stage 1
        $this->actingAs($this->managerUser, 'sanctum')
            ->postJson("/api/v1/leave-requests/{$leaveId}/action", [
                'action' => 'approve',
            ])
            ->assertOk();
    }

    public function test_realtime_stream_rejects_query_token_and_inactive_users(): void
    {
        $token = $this->staffUser->createToken('test')->plainTextToken;

        // Query string ?token= without Authorization header must fail 401
        $this->getJson("/api/v1/realtime/stream?token={$token}")
            ->assertUnauthorized();

        // Deactivated user gets 403 on events
        $inactiveUser = User::factory()->create([
            'email' => 'inactive@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'is_active' => false,
        ]);
        $this->actingAs($inactiveUser, 'sanctum')
            ->getJson('/api/v1/realtime/events')
            ->assertForbidden();
    }

    public function test_task_assignment_decline_without_reason_succeeds(): void
    {
        $project = Project::create([
            'name' => 'Core Infrastructure',
            'code' => 'INFRA',
            'status' => 'active',
        ]);
        $task = Task::create([
            'project_id' => $project->id,
            'title' => 'Server Patch',
            'status' => 'todo',
            'priority' => 'medium',
            'assignee_id' => $this->staffEmp->id,
            'assignment_status' => 'pending',
        ]);

        $this->actingAs($this->staffUser, 'sanctum')
            ->patchJson("/api/v1/tasks/{$task->id}/assignment", [
                'decision' => 'declined',
            ])
            ->assertOk();
    }

    public function test_broadcast_notification_read_state_is_isolated_per_user(): void
    {
        $broadcast = SystemNotification::create([
            'type' => 'info',
            'category' => 'System',
            'title' => 'Townhall Meeting',
            'message' => 'All hands at 10 AM',
            'target_user_id' => null,
            'target_user_role' => null,
        ]);

        // Staff marks broadcast notification as read
        $this->actingAs($this->staffUser, 'sanctum')
            ->postJson("/api/v1/notifications/{$broadcast->id}/read")
            ->assertOk();

        // Staff sees isRead = true
        $staffNotifs = $this->actingAs($this->staffUser, 'sanctum')
            ->getJson('/api/v1/notifications')
            ->assertOk();
        $staffItem = collect($staffNotifs->json('data'))->firstWhere('id', $broadcast->id);
        $this->assertTrue($staffItem['isRead']);

        // Peer still sees isRead = false
        $peerNotifs = $this->actingAs($this->peerUser, 'sanctum')
            ->getJson('/api/v1/notifications')
            ->assertOk();
        $peerItem = collect($peerNotifs->json('data'))->firstWhere('id', $broadcast->id);
        $this->assertFalse($peerItem['isRead']);
    }

    public function test_attendance_ignores_spoofed_shift_start_and_deduplicates_biometric_import(): void
    {
        // Even if client passes shiftStart=23:59, server derives shift from employee's department
        $clockIn = $this->actingAs($this->staffUser, 'sanctum')
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => $this->staffEmp->id,
                'employeeName' => $this->staffEmp->full_name,
                'staffId' => $this->staffEmp->staff_id,
                'entity' => $this->cgcc->name,
                'department' => 'Facilities',
                'shiftStart' => '23:59',
            ])
            ->assertCreated();

        $this->assertStringContainsString('09:00', (string) $clockIn->json('data.notes'));

        // Importing biometric punch for same employee on today's date updates existing record rather than duplicating
        $this->staffEmp->update(['biometric_device_id' => '0004']);
        $todayStr = today()->format('Y-m-d');

        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson('/api/v1/attendance/biometric-imports', [
                'fileName' => 'zkteco.dat',
                'punches' => [
                    ['deviceId' => '0004', 'timestamp' => "{$todayStr}T08:45:00", 'direction' => 'in'],
                    ['deviceId' => '0004', 'timestamp' => "{$todayStr}T17:15:00", 'direction' => 'out'],
                ],
            ])
            ->assertCreated();

        $this->assertSame(
            1,
            AttendanceRecord::query()->where('employee_id', $this->staffEmp->id)->whereDate('date', today())->count()
        );
    }

    public function test_reports_validate_year_and_date_query_parameters(): void
    {
        $this->actingAs($this->hrUser, 'sanctum')
            ->getJson('/api/v1/reports/leave-utilization?year=not-a-year')
            ->assertUnprocessable();

        $this->actingAs($this->hrUser, 'sanctum')
            ->getJson('/api/v1/reports/attendance-summary?startDate=2026-05-10&endDate=2026-05-01')
            ->assertUnprocessable();
    }

    public function test_performance_blocks_self_evaluation_and_self_review_assignment(): void
    {
        // Cannot assign employee as their own reviewer
        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson('/api/v1/performance/reviews', [
                'employeeId' => $this->hrEmp->id,
                'reviewerId' => $this->hrEmp->id,
                'reviewPeriodStart' => '2026-01-01',
                'reviewPeriodEnd' => '2026-06-30',
                'dueDate' => '2026-07-15',
            ])
            ->assertUnprocessable();

        // HR user cannot evaluate their own review even with global HR role
        $review = PerformanceReview::create([
            'employee_id' => $this->hrEmp->id,
            'reviewer_id' => $this->bossEmp->id,
            'creator_id' => $this->adminUser->id,
            'review_period_start' => '2026-01-01',
            'review_period_end' => '2026-06-30',
            'due_date' => '2026-07-15',
            'status' => 'IN_PROGRESS',
            'version' => 1,
        ]);

        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson("/api/v1/performance/reviews/{$review->id}/evaluate", [
                'ratings' => [
                    ['kpiTitle' => 'Leadership', 'weight' => 100, 'rating' => 5],
                ],
            ])
            ->assertForbidden();
    }

    public function test_claims_block_expense_mutations_after_submission(): void
    {
        $expenseType = ExpenseType::create(['name' => 'Transport', 'is_active' => true]);
        $claim = ClaimRequest::create([
            'reference_id' => 'CLM-2026-0001',
            'employee_id' => $this->staffEmp->id,
            'status' => ClaimRequest::STATUS_SUBMITTED,
            'total_amount' => 5000,
        ]);

        $this->actingAs($this->staffUser, 'sanctum')
            ->postJson("/api/v1/claims/{$claim->id}/expenses", [
                'expenseTypeId' => $expenseType->id,
                'expenseDate' => now()->toDateString(),
                'amount' => 2500,
            ])
            ->assertStatus(409);
    }

    public function test_recruitment_blocks_interview_scheduling_for_hired_or_rejected_candidates(): void
    {
        $vacancy = JobVacancy::create([
            'name' => 'DevOps Engineer',
            'hiring_manager_id' => $this->managerEmp->id,
            'positions_count' => 1,
            'status' => 'Active',
        ]);
        $candidate = Candidate::create([
            'first_name' => 'Ada',
            'last_name' => 'Lovelace',
            'email' => 'ada@example.com',
            'vacancy_id' => $vacancy->id,
            'status' => 'Hired',
        ]);

        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson("/api/v1/recruitment/candidates/{$candidate->id}/interviews", [
                'interviewTitle' => 'Follow-up Interview',
                'interviewerId' => $this->managerEmp->id,
                'scheduledDate' => now()->addDays(2)->toDateString(),
                'scheduledTime' => '10:00',
            ])
            ->assertStatus(409);
    }

    public function test_talent_blocks_duplicate_active_onboarding_journey(): void
    {
        $template = OnboardingChecklistTemplate::create([
            'title' => 'Standard SOP',
            'category' => 'General',
            'target_audience' => 'All Staff',
            'duration' => '90 Days',
            'task_data' => [
                ['id' => 't1', 'title' => 'Welcome Kit', 'department' => 'PCCM', 'timeline' => 'Day 1', 'assignedRole' => 'PCCM', 'dueDate' => 'Day 1'],
            ],
            'created_by_user_id' => $this->hrUser->id,
            'version' => 1,
        ]);

        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson('/api/v1/onboarding-journeys', [
                'employeeId' => $this->staffEmp->id,
                'checklistId' => $template->id,
                'startDate' => now()->toDateString(),
            ])
            ->assertCreated();

        $this->actingAs($this->hrUser, 'sanctum')
            ->postJson('/api/v1/onboarding-journeys', [
                'employeeId' => $this->staffEmp->id,
                'checklistId' => $template->id,
                'startDate' => now()->toDateString(),
            ])
            ->assertStatus(409);
    }
}
