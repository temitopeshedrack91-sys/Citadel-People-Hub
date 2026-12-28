<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\Entity;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\OnboardingChecklistTemplate;
use App\Models\OnboardingJourney;
use App\Models\RecruitmentRequisition;
use App\Models\SystemNotification;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Phase D Remediation Verification Suite:
 * - REC-01: Unified ATS Hire provisioning (CSOG-HIRE-XXXX staff ID, leave balances, 7 compliance docs, 4 orientation checks, invitation token)
 * - REC-02: Scoped Recruitment RBAC (Hiring Manager / Interviewer / Dept Head / Business Head scoped; cross-dept/entity denied; offer/hire HR-only)
 * - REC-03: Approved manpower requisition gate + two-stage interview gate (Stage 1 Physical Technical + Stage 2 Virtual Competency)
 * - REC-04: Entity-timezone interview date validation & historical completed interview backfill
 * - ONB-01: Day-90 probation confirmation workflow (onboarding completion -> pending_confirmation -> HR CONFIRM/EXTEND/REJECT)
 * - ONB-02: Reminder routing via stable teamRosterIds (IT, Finance, Mentor, Manager, PCCM)
 * - ONB-03: Employee self-service tasks vs read-only IT/Finance/orientation guards
 */
class PhaseDRecruitmentOnboardingTest extends TestCase
{
    use RefreshDatabase;

    private Entity $cgcc;

    private Entity $csog;

    private Department $cgccIct;

    private Department $csogAcad;

    private Employee $cgccItLead;

    private Employee $csogHiringManager;

    private Employee $financeLead;

    private User $hrUser;

    private User $cgccDeptHeadUser;

    private User $csogHiringManagerUser;

    private User $financeLeadUser;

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
            'probation_months' => 3,
            'is_active' => true,
        ]);

        $this->csog = Entity::create([
            'id' => 'entity-csog',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'probation_months' => 6,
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

        $this->cgccItLead = Employee::create([
            'staff_id' => 'CGCC-002',
            'full_name' => 'Engr. Femi Olatunji',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'email' => 'femi@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'job_title' => 'Head of ICT',
            'status' => 'Confirmed',
        ]);

        $this->csogHiringManager = Employee::create([
            'staff_id' => 'CSOG-001',
            'full_name' => 'Omoaholo Omoakhalen',
            'first_name' => 'Omoaholo',
            'last_name' => 'Omoakhalen',
            'email' => 'omoaholo@citadelschoolofgovernment.org',
            'entity_id' => $this->csog->id,
            'department_id' => $this->csogAcad->id,
            'job_title' => 'Director of Programmes',
            'status' => 'Confirmed',
        ]);

        $this->financeLead = Employee::create([
            'staff_id' => 'CGCC-009',
            'full_name' => 'Tunde Balogun',
            'first_name' => 'Tunde',
            'last_name' => 'Balogun',
            'email' => 'finance.lead@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'job_title' => 'Finance Officer',
            'status' => 'Confirmed',
        ]);

        $this->hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'PCCM_SUPER_ADMIN',
            'is_active' => true,
        ]);

        $this->cgccDeptHeadUser = User::create([
            'name' => 'Engr. Femi Olatunji',
            'email' => 'femi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'DEPARTMENT_HEAD',
            'staff_id' => $this->cgccItLead->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'is_active' => true,
        ]);

        $this->csogHiringManagerUser = User::create([
            'name' => 'Omoaholo Omoakhalen',
            'email' => 'omoaholo@citadelschoolofgovernment.org',
            'password' => Hash::make('Password123!'),
            'role' => 'MANAGER',
            'staff_id' => $this->csogHiringManager->staff_id,
            'entity_id' => $this->csog->id,
            'department_id' => $this->csogAcad->id,
            'is_active' => true,
        ]);

        $this->financeLeadUser = User::create([
            'name' => 'Tunde Balogun',
            'email' => 'finance.lead@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->financeLead->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'is_active' => true,
        ]);
    }

    public function test_rec01_rec02_rec03_rec04_full_sop_scoped_rbac_and_unified_csog_hire_provisioning(): void
    {
        // Seed Annual Leave policy + Onboarding template
        $annual = LeaveCategory::create([
            'name' => 'Annual Leave',
            'code' => 'ANN',
            'is_paid' => true,
            'annual_quota' => 24,
            'encashable' => true,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $annual->id,
            'name' => 'Annual Leave Global',
            'effective_year' => (int) date('Y'),
            'days_allowed' => 24,
            'carry_forward_days' => 5,
            'requires_confirmed' => true,
            'is_active' => true,
        ]);

        OnboardingChecklistTemplate::create([
            'title' => 'CSOG Academic Induction SOP',
            'category' => 'General',
            'target_audience' => 'CSOG New Hires',
            'duration' => '6 Months',
            'task_data' => [
                [
                    'id' => 't-it',
                    'order' => 1,
                    'title' => 'Provision ministry email and laptop',
                    'description' => 'IT setup',
                    'department' => 'IT',
                    'timeline' => 'Before Resumption',
                    'assignedRole' => 'ICT',
                    'dueDate' => 'Before Resumption',
                    'dependsOnTaskIds' => [],
                ],
                [
                    'id' => 't-fin',
                    'order' => 2,
                    'title' => 'Add new hire to CSOG payroll template',
                    'description' => 'Finance payroll enrollment',
                    'department' => 'Finance',
                    'timeline' => 'Week 1',
                    'assignedRole' => 'Finance',
                    'dueDate' => 'Week 1',
                    'dependsOnTaskIds' => [],
                ],
            ],
            'version' => 1,
        ]);

        // 1. REC-03: Rejected/Pending manpower requisition CANNOT publish an Active vacancy!
        $req = RecruitmentRequisition::create([
            'requisition_code' => 'REQ-CSOG-2026-001',
            'job_title' => 'Academic Research Fellow',
            'entity_id' => $this->csog->id,
            'department_id' => $this->csogAcad->id,
            'requisition_data' => ['status' => 'Pending'],
        ]);

        $this->actingAs($this->hrUser)->postJson('/api/v1/recruitment/vacancies', [
            'requisitionId' => $req->id,
            'title' => 'Academic Research Fellow',
            'departmentId' => $this->csogAcad->id,
            'hiringManagerId' => $this->csogHiringManager->id,
            'status' => 'Active',
        ])->assertStatus(422);

        // Approve requisition -> Vacancy creation now succeeds!
        $this->actingAs($this->hrUser)->patchJson("/api/v1/requisitions/{$req->id}/status", [
            'status' => 'Approved',
        ])->assertOk();

        $vacancyId = $this->actingAs($this->hrUser)->postJson('/api/v1/recruitment/vacancies', [
            'requisitionId' => $req->id,
            'title' => 'Academic Research Fellow',
            'departmentId' => $this->csogAcad->id,
            'hiringManagerId' => $this->csogHiringManager->id,
            'status' => 'Active',
        ])->assertCreated()->json('data.id');

        $candId = $this->actingAs($this->hrUser)->postJson('/api/v1/recruitment/candidates', [
            'vacancyId' => $vacancyId,
            'firstName' => 'Ngozi',
            'lastName' => 'Eze',
            'email' => 'ngozi.eze@citadelschoolofgovernment.org',
            'phone' => '+2348011112222',
        ])->assertCreated()->json('data.id');

        // 2. REC-02: Assigned Hiring Manager CAN view & shortlist candidate, CANNOT issue Job Offered (403);
        //    Unrelated CGCC ICT Dept Head CANNOT access CSOG candidate (403)!
        $this->actingAs($this->cgccDeptHeadUser)->getJson("/api/v1/recruitment/candidates/{$candId}")->assertForbidden();

        $this->actingAs($this->csogHiringManagerUser)->getJson("/api/v1/recruitment/candidates/{$candId}")->assertOk();
        $this->actingAs($this->csogHiringManagerUser)->patchJson("/api/v1/recruitment/candidates/{$candId}/status", [
            'status' => 'Shortlisted',
        ])->assertOk();

        // 3. REC-04: Historical completed Stage 1 interview backfill allowed; future pending interview in past blocked!
        $this->actingAs($this->csogHiringManagerUser)->postJson("/api/v1/recruitment/candidates/{$candId}/interviews", [
            'interviewTitle' => 'Invalid Past Pending',
            'interviewStage' => 1,
            'scheduledDate' => now()->subDays(3)->format('Y-m-d'),
        ])->assertStatus(422);

        $this->actingAs($this->csogHiringManagerUser)->postJson("/api/v1/recruitment/candidates/{$candId}/interviews", [
            'interviewTitle' => 'Stage 1 Physical Technical Panel',
            'interviewStage' => 1,
            'interviewerId' => $this->csogHiringManager->id,
            'scheduledDate' => now()->subDay()->format('Y-m-d'),
            'isHistorical' => true,
            'result' => 'Passed',
        ])->assertCreated();

        // Stage 2 Virtual Competency interview scheduled & passed by Hiring Manager
        $stage2Id = $this->actingAs($this->csogHiringManagerUser)->postJson("/api/v1/recruitment/candidates/{$candId}/interviews", [
            'interviewTitle' => 'Stage 2 Virtual Competency Assessment',
            'interviewStage' => 2,
            'interviewerId' => $this->csogHiringManager->id,
            'scheduledDate' => now()->addDays(2)->format('Y-m-d'),
        ])->assertCreated()->json('data.id');

        $this->actingAs($this->csogHiringManagerUser)->patchJson("/api/v1/recruitment/interviews/{$stage2Id}", [
            'result' => 'Passed',
        ])->assertOk();

        // Hiring Manager CANNOT issue Job Offered -> 403!
        $this->actingAs($this->csogHiringManagerUser)->patchJson("/api/v1/recruitment/candidates/{$candId}/status", [
            'status' => 'Job Offered',
        ])->assertForbidden();

        // HR issues Job Offered -> Offer Accepted -> Hired!
        $this->actingAs($this->hrUser)->patchJson("/api/v1/recruitment/candidates/{$candId}/status", ['status' => 'Job Offered'])->assertOk();
        $this->actingAs($this->hrUser)->patchJson("/api/v1/recruitment/candidates/{$candId}/status", ['status' => 'Offer Accepted'])->assertOk();
        $hireResp = $this->actingAs($this->hrUser)->patchJson("/api/v1/recruitment/candidates/{$candId}/status", ['status' => 'Hired'])->assertOk();

        // 4. REC-01: Verify CSOG-HIRE-0001 prefix (NOT CGCC-HIRE), leave balances, 7 docs, 4 orientation items, self-service tasks, 6-month CSOG probation!
        $empId = $hireResp->json('data.provisionedEmployeeId');
        $journeyId = $hireResp->json('data.provisionedJourneyId');
        $newEmp = Employee::findOrFail($empId);
        $this->assertStringStartsWith('CSOG-HIRE-', $newEmp->staff_id);
        $this->assertEquals($this->csog->id, $newEmp->entity_id);
        $this->assertTrue(EmployeeLeaveBalance::where('employee_id', $newEmp->id)->exists());

        $journey = OnboardingJourney::findOrFail($journeyId);
        $this->assertCount(7, $journey->journey_data['requiredDocuments']);
        $this->assertCount(4, $journey->journey_data['orientationItems']);
        $this->assertEquals(6, (int) $journey->journey_data['probationMonths']);
        $this->assertTrue(
            collect($journey->journey_data['tasks'])->contains(fn ($t) => ($t['assignedRole'] ?? '') === 'Employee')
        );
    }

    public function test_onb01_onb02_onb03_reminder_routing_self_service_guards_and_probation_confirmation(): void
    {
        $newHire = Employee::create([
            'staff_id' => 'CGCC-099',
            'full_name' => 'Samuel Adeyemi',
            'first_name' => 'Samuel',
            'last_name' => 'Adeyemi',
            'email' => 'samuel.adeyemi@citadel.ng',
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'manager_id' => (string) $this->cgccItLead->id,
            'job_title' => 'Junior Developer',
            'contract_status' => 'Probation',
            'status' => 'Probation',
        ]);

        $newHireUser = User::create([
            'name' => 'Samuel Adeyemi',
            'email' => 'samuel.adeyemi@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $newHire->staff_id,
            'entity_id' => $this->cgcc->id,
            'department_id' => $this->cgccIct->id,
            'is_active' => true,
        ]);

        $tpl = OnboardingChecklistTemplate::create([
            'title' => 'Standard 90-Day SOP',
            'category' => 'General',
            'target_audience' => 'All Staff',
            'duration' => '90 Days',
            'task_data' => [
                [
                    'id' => 'task-fin',
                    'order' => 1,
                    'title' => 'Enroll staff in monthly payroll',
                    'description' => 'Finance enrollment',
                    'department' => 'Finance',
                    'timeline' => 'Week 1',
                    'assignedRole' => 'Finance',
                    'dueDate' => 'Week 1',
                    'dependsOnTaskIds' => [],
                ],
                [
                    'id' => 'task-emp',
                    'order' => 2,
                    'title' => 'Acknowledge Citadel Staff Handbook',
                    'description' => 'Employee acknowledgement',
                    'department' => 'PCCM',
                    'timeline' => 'Day 1',
                    'assignedRole' => 'Employee',
                    'dueDate' => 'Day 1',
                    'dependsOnTaskIds' => [],
                ],
            ],
            'version' => 1,
        ]);

        $journeyResp = $this->actingAs($this->hrUser)->postJson('/api/v1/onboarding-journeys', [
            'employeeId' => $newHire->id,
            'checklistId' => $tpl->id,
            'startDate' => '2026-10-01',
            'teamRoster' => [
                'financeLeadName' => $this->financeLead->full_name,
            ],
            'teamRosterIds' => [
                'financeLeadEmployeeId' => $this->financeLead->id,
            ],
        ])->assertCreated();

        $journeyId = $journeyResp->json('data.id');
        $tasks = $journeyResp->json('data.tasks');
        $finTask = collect($tasks)->firstWhere('assignedRole', 'Finance');
        $empTask = collect($tasks)->firstWhere('assignedRole', 'Employee');

        // ONB-02: Finance task reminder MUST route directly to financeLeadUser->id (NOT generic HR_STAFF!)
        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/onboarding-journeys/{$journeyId}/tasks/{$finTask['id']}/reminder")
            ->assertOk();

        $this->assertTrue(
            SystemNotification::query()
                ->where('category', 'Onboarding')
                ->where('target_user_id', $this->financeLeadUser->id)
                ->exists()
        );

        // ONB-03: Employee CAN complete their own Employee-assigned task, CANNOT modify Finance task or Orientation items!
        $this->actingAs($newHireUser)
            ->patchJson("/api/v1/onboarding-journeys/{$journeyId}/tasks/{$finTask['id']}", ['isCompleted' => true])
            ->assertForbidden();

        $this->actingAs($newHireUser)
            ->patchJson("/api/v1/onboarding-journeys/{$journeyId}/orientation/ori-tour", ['isCompleted' => true])
            ->assertForbidden();

        $this->actingAs($newHireUser)
            ->patchJson("/api/v1/onboarding-journeys/{$journeyId}/tasks/{$empTask['id']}", ['isCompleted' => true])
            ->assertOk();

        // HR completes remaining task, mandatory docs, orientation items, and finalizes journey -> probation becomes pending_confirmation
        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/onboarding-journeys/{$journeyId}/tasks/{$finTask['id']}", ['isCompleted' => true])
            ->assertOk();

        foreach (['doc-bio', 'doc-emg', 'doc-ben', 'doc-pay', 'doc-hbk', 'doc-sop'] as $docId) {
            $this->actingAs($this->hrUser)
                ->patchJson("/api/v1/onboarding-journeys/{$journeyId}/documents/{$docId}", ['isSubmitted' => true])
                ->assertOk();
        }
        foreach (['ori-tour', 'ori-id', 'ori-desk', 'ori-gift'] as $oriId) {
            $this->actingAs($this->hrUser)
                ->patchJson("/api/v1/onboarding-journeys/{$journeyId}/orientation/{$oriId}", ['isCompleted' => true])
                ->assertOk();
        }

        $completedResp = $this->actingAs($this->hrUser)
            ->postJson("/api/v1/onboarding-journeys/{$journeyId}/complete")
            ->assertOk();

        $this->assertEquals('pending_confirmation', $completedResp->json('data.probationStatus'));
        $this->assertEquals('Probation', $newHire->fresh()->status); // NOT silently auto-confirmed without HR sign-off!

        // ONB-01: HR executes explicit CONFIRM decision -> updates status=Confirmed, contract=Permanent, confirmation_date!
        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/onboarding-journeys/{$journeyId}/probation-decision", [
                'decision' => 'CONFIRM',
                'notes' => 'Passed 90-day probation review with strong manager evaluation.',
                'confirmationDate' => '2026-12-28',
            ])
            ->assertOk()
            ->assertJsonPath('data.probationStatus', 'confirmed');

        $newHire->refresh();
        $this->assertEquals('Confirmed', $newHire->status);
        $this->assertEquals('Permanent', $newHire->contract_status);
        $this->assertEquals('2026-12-28', $newHire->confirmation_date?->format('Y-m-d'));
    }
}
