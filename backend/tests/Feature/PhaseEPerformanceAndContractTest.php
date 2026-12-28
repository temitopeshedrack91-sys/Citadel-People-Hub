<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\Kpi;
use App\Models\PerformanceReview;
use App\Models\TrainingCourse;
use App\Models\TrainingSession;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Phase E Remediation Verification Suite:
 * - PERF-01: Employee self-reflection immutability (evaluators cannot overwrite employee_comments) +
 *            POST /api/v1/performance/reviews/{review}/return-for-calibration
 * - PERF-02: Weighted score normalization across heterogeneous rating scales (e.g. 0..100 & 1..5 -> canonical 0..5)
 * - PERF-03: Employee self-enrollment & Manager team-nomination training requests (Pending Approval -> HR Enrolled) +
 *            Auditable Appraisal-to-Lifecycle recommendation without silent pay changes
 */
class PhaseEPerformanceAndContractTest extends TestCase
{
    use RefreshDatabase;

    private Entity $cgcc;

    private Department $ictDept;

    private Employee $managerEmp;

    private Employee $staffEmp;

    private Employee $otherEmp;

    private User $hrUser;

    private User $managerUser;

    private User $staffUser;

    private User $otherUser;

    protected function setUp(): void
    {
        parent::setUp();

        $this->cgcc = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'is_active' => true,
        ]);

        $this->ictDept = Department::create([
            'entity_id' => $this->cgcc->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->managerEmp = Employee::create([
            'staff_id' => 'CGCC-002',
            'full_name' => 'Engr. Femi Olatunji',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'email' => 'femi@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'Head of ICT',
            'status' => 'Confirmed',
        ]);

        $this->staffEmp = Employee::create([
            'staff_id' => 'CGCC-010',
            'full_name' => 'Bayu Wirawan',
            'first_name' => 'Bayu',
            'last_name' => 'Wirawan',
            'email' => 'bayu@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'manager_id' => (string) $this->managerEmp->id,
            'job_title' => 'Systems Engineer',
            'status' => 'Confirmed',
        ]);

        $this->otherEmp = Employee::create([
            'staff_id' => 'CGCC-011',
            'full_name' => 'Grace Okafor',
            'first_name' => 'Grace',
            'last_name' => 'Okafor',
            'email' => 'grace@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'job_title' => 'Operations Officer',
            'status' => 'Confirmed',
        ]);

        $this->hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'PCCM_SUPER_ADMIN',
            'is_active' => true,
        ]);

        $this->managerUser = User::create([
            'name' => 'Engr. Femi Olatunji',
            'email' => 'femi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'MANAGER',
            'staff_id' => $this->managerEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);

        $this->staffUser = User::create([
            'name' => 'Bayu Wirawan',
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->staffEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);

        $this->otherUser = User::create([
            'name' => 'Grace Okafor',
            'email' => 'grace@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->otherEmp->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->ictDept->id,
            'is_active' => true,
        ]);
    }

    public function test_perf01_and_perf02_self_reflection_immutability_scale_normalization_and_calibration_return(): void
    {
        // Create heterogeneous KPIs: KPI 1 on 0..100 scale (60% weight), KPI 2 on 1..5 scale (40% weight)
        $kpi100 = Kpi::create([
            'indicator' => 'SLA Uptime Score (0-100)',
            'min_rating' => 0,
            'max_rating' => 100,
            'weight' => 60,
            'is_active' => true,
            'version' => 1,
        ]);
        $kpi5 = Kpi::create([
            'indicator' => 'Team Collaboration (1-5)',
            'min_rating' => 1,
            'max_rating' => 5,
            'weight' => 40,
            'is_active' => true,
            'version' => 1,
        ]);

        $reviewId = $this->actingAs($this->managerUser)->postJson('/api/v1/performance/reviews', [
            'employeeId' => $this->staffEmp->id,
            'reviewPeriodStart' => '2026-01-01',
            'reviewPeriodEnd' => '2026-12-31',
            'dueDate' => '2026-12-31',
            'kpis' => [
                ['kpiId' => $kpi100->id, 'weight' => 60],
                ['kpiId' => $kpi5->id, 'weight' => 40],
            ],
        ])->assertCreated()->json('data.id');

        // 1. Employee submits authentic self-reflection
        $employeeReflection = 'Delivered 99.9% uptime on payroll & biometric gateways.';
        $this->actingAs($this->staffUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/self-reflection", [
                'employeeComments' => $employeeReflection,
                'submit' => true,
            ])
            ->assertOk()
            ->assertJsonPath('data.employeeComments', $employeeReflection);

        // 2. Manager evaluates AND maliciously attempts to overwrite employeeComments -> MUST preserve employee's original reflection!
        // Score math: 80 on 0..100 => (80/100)*5 = 4.00 (60%); 5 on 1..5 => 5.00 (40%) => 4.0*0.6 + 5.0*0.4 = 4.40 / 5.00!
        $evalResp = $this->actingAs($this->managerUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/evaluate", [
                'ratings' => [
                    ['kpiId' => $kpi100->id, 'rating' => 80, 'comment' => 'Strong reliability'],
                    ['kpiId' => $kpi5->id, 'rating' => 5, 'comment' => 'Great team partner'],
                ],
                'reviewerComments' => 'Exceeds expectations.',
                'employeeComments' => 'FORGED MANAGER TEXT THAT MUST BE IGNORED',
            ])
            ->assertOk();

        $this->assertEquals(4.4, (float) $evalResp->json('data.finalRating'));
        $this->assertSame($employeeReflection, $evalResp->json('data.employeeComments'));

        // Self-reflection is now locked while EVALUATED
        $this->actingAs($this->staffUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/self-reflection", [
                'employeeComments' => 'Trying to edit after evaluation',
            ])
            ->assertStatus(409);

        // 3. PERF-01: HR returns review for calibration -> status becomes IN_PROGRESS, employeeComments preserved!
        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/return-for-calibration", [
                'reason' => 'Align weighting calibration across ICT cohort.',
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'IN_PROGRESS')
            ->assertJsonPath('data.employeeComments', $employeeReflection);

        // Re-evaluate and Approve
        $this->actingAs($this->managerUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/evaluate", [
                'ratings' => [
                    ['kpiId' => $kpi100->id, 'rating' => 90],
                    ['kpiId' => $kpi5->id, 'rating' => 5],
                ],
                'reviewerComments' => 'Calibrated score.',
            ])
            ->assertOk()
            ->assertJsonPath('data.finalRating', 4.7);

        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/approve")
            ->assertOk()
            ->assertJsonPath('data.status', 'APPROVED');

        // 4. PERF-03: Create auditable HR-gated promotion recommendation from APPROVED appraisal
        $this->actingAs($this->managerUser)
            ->postJson("/api/v1/performance/reviews/{$reviewId}/recommend-action", [
                'actionType' => 'PROMOTION',
                'justification' => 'Consistent 4.7/5.0 appraisal score warrants Senior Systems Engineer grade.',
                'details' => ['newRole' => 'Senior Systems Engineer'],
            ])
            ->assertCreated()
            ->assertJsonPath('data.status', 'PENDING_HR_APPROVAL');

        // Verify employee job_title was NOT mutated without explicit HR approval
        $this->assertSame('Systems Engineer', $this->staffEmp->fresh()->job_title);
    }

    public function test_perf03_employee_self_enrollment_and_manager_team_nomination_for_training(): void
    {
        $course = TrainingCourse::create([
            'title' => 'Enterprise Security Governance',
            'code' => 'SEC-2026',
            'duration_hours' => 8,
            'is_active' => true,
        ]);
        $session = TrainingSession::create([
            'course_id' => $course->id,
            'session_name' => 'Cohort Q1',
            'start_date' => now()->addDays(10)->format('Y-m-d'),
            'end_date' => now()->addDays(11)->format('Y-m-d'),
            'delivery_method' => 'Hybrid',
            'max_capacity' => 10,
            'status' => 'Scheduled',
        ]);

        // Employee self-requests enrollment -> Pending Approval!
        $selfEnroll = $this->actingAs($this->staffUser)
            ->postJson("/api/v1/training/sessions/{$session->id}/enroll")
            ->assertCreated()
            ->assertJsonPath('data.status', 'Pending Approval');

        // Employee CANNOT enroll an unrelated colleague -> 403!
        $this->actingAs($this->staffUser)
            ->postJson("/api/v1/training/sessions/{$session->id}/enroll", [
                'employeeId' => $this->otherEmp->id,
            ])
            ->assertForbidden();

        // Manager CANNOT nominate an out-of-subtree employee -> 403!
        $this->actingAs($this->managerUser)
            ->postJson("/api/v1/training/sessions/{$session->id}/enroll", [
                'employeeId' => $this->otherEmp->id,
            ])
            ->assertForbidden();

        // HR approves employee's Pending Approval request -> Enrolled!
        $enrollmentId = $selfEnroll->json('data.id');
        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/training/enrollments/{$enrollmentId}", [
                'status' => 'Enrolled',
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'Enrolled');
    }
}
