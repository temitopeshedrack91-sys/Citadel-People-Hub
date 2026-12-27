<?php

namespace Tests\Feature;

use App\Models\ClaimEvent;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\ExpenseType;
use App\Models\Holiday;
use App\Models\HubDocument;
use App\Models\Kpi;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\PerformanceReview;
use App\Models\TrainingCourse;
use App\Models\TrainingSession;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class EmployeeSelfServiceEndToEndTest extends TestCase
{
    use RefreshDatabase;

    public function test_newly_registered_employee_can_use_all_13_self_service_modules_end_to_end(): void
    {
        Storage::fake('public');
        Storage::fake('local');

        // Seed multi-entity organization, colleagues, policies, holidays, documents, claims, KPIs, and training
        $cgcc = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'is_active' => true,
        ]);
        $csog = Entity::create([
            'id' => 'entity-csog',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'is_active' => true,
        ]);
        $cgccDept = Department::create([
            'entity_id' => $cgcc->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);
        $csogDept = Department::create([
            'entity_id' => $csog->id,
            'name' => 'Academy & Programmes',
            'code' => 'CSOG-ACD',
            'is_active' => true,
        ]);

        $colleague = Employee::create([
            'staff_id' => 'CSOG-002',
            'full_name' => 'Adaobi Nwosu',
            'first_name' => 'Adaobi',
            'last_name' => 'Nwosu',
            'email' => 'adaobi@citadel.ng',
            'entity_id' => $csog->id,
            'department_id' => $csogDept->id,
            'job_title' => 'Programme Coordinator',
            'status' => 'Active',
            'address' => 'Confidential Residential Address',
            'bank_payroll' => ['accountNumber' => '0123456789', 'bankName' => 'GTBank'],
        ]);

        $annualCat = LeaveCategory::create([
            'name' => 'Annual Leave',
            'code' => 'ANN',
            'default_days' => 24,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $annualCat->id,
            'name' => 'Standard Annual Leave',
            'days_allowed' => 24,
            'is_active' => true,
        ]);

        $claimEvent = ClaimEvent::create([
            'name' => 'Ministry Travel & Logistics',
            'code' => 'CLM-TRV',
            'status' => 'Active',
            'is_active' => true,
        ]);
        $expenseType = ExpenseType::create([
            'name' => 'Transport & Fuel',
            'code' => 'EXP-TRN',
            'status' => 'Active',
            'is_active' => true,
        ]);

        Holiday::create([
            'title' => 'Christmas Day',
            'from_date' => now()->addDays(10)->toDateString(),
            'to_date' => now()->addDays(10)->toDateString(),
            'is_approved' => true,
            'recurring' => true,
            'region' => 'All Entities',
        ]);

        $hrUploader = User::factory()->create(['role' => 'HR_STAFF', 'is_active' => true]);
        HubDocument::create([
            'title' => 'Citadel Staff Handbook 2026',
            'file_name' => 'handbook.pdf',
            'file_size' => 1024,
            'file_type' => 'application/pdf',
            'category' => 'Company Policy',
            'access_level' => 'Public',
            'entity_scope' => 'All Citadel Entities',
            'uploaded_by' => $hrUploader->id,
            'version' => '1.0',
            'storage_path' => 'hub-documents/handbook.pdf',
            'is_sensitive' => false,
        ]);
        HubDocument::create([
            'title' => 'Confidential HR Salary Matrix',
            'file_name' => 'secret.pdf',
            'file_size' => 1024,
            'file_type' => 'application/pdf',
            'category' => 'Company Policy',
            'access_level' => 'PCCM_Only',
            'entity_scope' => 'All Citadel Entities',
            'uploaded_by' => $hrUploader->id,
            'version' => '1.0',
            'storage_path' => 'hub-documents/secret.pdf',
            'is_sensitive' => true,
        ]);

        Kpi::create([
            'indicator' => 'Ministry & Operational Objective Delivery',
            'min_rating' => 1,
            'max_rating' => 5,
            'weight' => 40,
            'is_active' => true,
            'version' => 1,
        ]);

        $course = TrainingCourse::create([
            'title' => 'Citadel Leadership & Ethics',
            'code' => 'TRN-ETH',
            'duration_hours' => 6,
            'is_active' => true,
        ]);
        TrainingSession::create([
            'course_id' => $course->id,
            'session_name' => 'Q4 Leadership Cohort',
            'start_date' => now()->addDays(5)->toDateString(),
            'end_date' => now()->addDays(6)->toDateString(),
            'delivery_method' => 'Hybrid',
            'max_capacity' => 30,
            'status' => 'Scheduled',
        ]);

        // Register a brand-new EMPLOYEE account
        $reg = $this->postJson('/api/v1/auth/register', [
            'name' => 'Tunde Balogun',
            'email' => 'tunde.balogun@citadel.ng',
            'password' => 'CitadelStaff2026',
            'password_confirmation' => 'CitadelStaff2026',
            'remember' => true,
        ])->assertCreated();

        $token = $reg->json('token');
        $employeeId = (int) $reg->json('user.employeeId');
        $staffId = (string) $reg->json('user.staffId');
        $authHeaders = ['Authorization' => 'Bearer '.$token];

        $this->assertGreaterThan(0, $employeeId);
        $this->assertNotEmpty($staffId);

        // 1. Dashboard
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/dashboard/summary')
            ->assertOk()
            ->assertJsonPath('data.effectiveRole', 'EMPLOYEE')
            ->assertJsonPath('data.profile.staffId', $staffId)
            ->assertJsonMissingPath('data.hrOverview');

        // 2. Attendance (Clock-In, Attendance List, Clock-Out, Shifts, Settings, Overtime, Timesheets)
        $clockIn = $this->withHeaders($authHeaders)
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => $employeeId,
                'employeeName' => 'Tunde Balogun',
                'staffId' => $staffId,
                'entity' => $cgcc->name,
                'department' => $cgccDept->name,
            ])
            ->assertCreated();
        $attendanceId = $clockIn->json('data.id');

        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/attendance')
            ->assertOk()
            ->assertJsonFragment(['employeeStaffId' => $staffId]);

        $this->withHeaders($authHeaders)
            ->postJson("/api/v1/attendance/{$attendanceId}/clock-out")
            ->assertOk();

        $this->withHeaders($authHeaders)->getJson('/api/v1/shifts')->assertOk();
        $this->withHeaders($authHeaders)->getJson('/api/v1/hrm-settings')->assertOk();

        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/overtimes', [
                'employeeId' => $employeeId,
                'date' => now()->toDateString(),
                'hours' => 2.5,
                'rate' => 3000,
                'notes' => 'Evening broadcast setup',
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)->getJson('/api/v1/overtimes')->assertOk();

        $weekStart = now()->startOfWeek()->toDateString();
        $weekEnd = now()->startOfWeek()->addDays(4)->toDateString();
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/timesheets', [
                'employeeId' => $employeeId,
                'periodStart' => $weekStart,
                'periodEnd' => $weekEnd,
                'items' => [
                    [
                        'activityName' => 'System Maintenance',
                        'date' => $weekStart,
                        'durationHours' => 8,
                    ],
                ],
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)->getJson('/api/v1/timesheets')->assertOk();

        // 3. Leave
        $this->withHeaders($authHeaders)->getJson('/api/v1/leave/categories')->assertOk();
        $this->withHeaders($authHeaders)->getJson('/api/v1/leave/balances')->assertOk();
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => $employeeId,
                'leaveType' => 'Annual Leave',
                'startDate' => now()->addDays(3)->toDateString(),
                'endDate' => now()->addDays(4)->toDateString(),
                'reason' => 'Personal family event',
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/leave-requests')
            ->assertOk()
            ->assertJsonFragment(['employeeStaffId' => $staffId]);

        // 4. Projects & Tasks (personal task creation + status move + comment; cross-employee creation blocked)
        $this->withHeaders($authHeaders)->getJson('/api/v1/projects')->assertOk();
        $taskRes = $this->withHeaders($authHeaders)
            ->postJson('/api/v1/tasks', [
                'title' => 'Document onboarding checklist',
                'description' => 'Personal operational task',
                'priority' => 'medium',
                'status' => 'todo',
                'assigned_to_employee_id' => $employeeId,
            ])
            ->assertCreated();
        $taskId = $taskRes->json('data.id');

        // Cannot assign task to another colleague
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/tasks', [
                'title' => 'Unauthorized assignment',
                'priority' => 'medium',
                'status' => 'todo',
                'assigned_to_employee_id' => $colleague->id,
            ])
            ->assertForbidden();

        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/tasks')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Document onboarding checklist']);

        $this->withHeaders($authHeaders)
            ->patchJson("/api/v1/tasks/{$taskId}/status", ['status' => 'in_progress'])
            ->assertOk()
            ->assertJsonPath('data.status', 'in_progress');

        $this->withHeaders($authHeaders)
            ->postJson("/api/v1/tasks/{$taskId}/comments", ['comment' => 'Started drafting notes.'])
            ->assertCreated();

        // 5. Payroll (own payslips & self-service loans work; HR payroll runs remain 403)
        $this->withHeaders($authHeaders)->getJson('/api/v1/payroll/payslips')->assertOk();
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/payroll/loans', [
                'employee_id' => $employeeId,
                'principal_amount' => 100000,
                'installment_count' => 4,
                'issued_date' => now()->toDateString(),
                'remarks' => 'Personal salary advance',
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/payroll/loans')
            ->assertOk()
            ->assertJsonCount(1, 'data');
        $this->withHeaders($authHeaders)->getJson('/api/v1/payroll/runs')->assertForbidden();

        // 6. Claims & Expenses
        $this->withHeaders($authHeaders)->getJson('/api/v1/claims/events')->assertOk();
        $this->withHeaders($authHeaders)->getJson('/api/v1/claims/expense-types')->assertOk();
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/claims', [
                'employee_id' => $employeeId,
                'claim_event_id' => $claimEvent->id,
                'description' => 'Outreach transit reimbursement',
                'status' => 'SUBMITTED',
                'expenses' => [
                    [
                        'expense_type_id' => $expenseType->id,
                        'expense_date' => now()->toDateString(),
                        'amount' => 12500,
                        'note' => 'Fuel receipt',
                    ],
                ],
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/claims')
            ->assertOk()
            ->assertJsonCount(1, 'data');

        // 7. Calendar (Holidays)
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/holidays')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Christmas Day']);

        // 8. Team Notes
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/team-notes', [
                'title' => 'Weekly Handover Note',
                'category' => 'Incoming',
                'description' => 'All servers checked.',
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/team-notes')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Weekly Handover Note']);

        // 9. Directory (sees all active colleagues across entities, zero sensitive PII leaked)
        $dirRes = $this->withHeaders($authHeaders)
            ->getJson('/api/v1/directory')
            ->assertOk();
        $dirIds = collect($dirRes->json('data'))->pluck('staffId')->all();
        $this->assertContains($staffId, $dirIds);
        $this->assertContains('CSOG-002', $dirIds);
        $adaobiDir = collect($dirRes->json('data'))->firstWhere('staffId', 'CSOG-002');
        $this->assertArrayNotHasKey('bankPayroll', $adaobiDir);
        $this->assertArrayNotHasKey('address', $adaobiDir);
        $this->withHeaders($authHeaders)
            ->getJson("/api/v1/directory/{$colleague->id}/hierarchy")
            ->assertOk()
            ->assertJsonPath('data.employee.staffId', 'CSOG-002');

        // 10. Documents (Public policies visible, PCCM_Only hidden, personal compliance doc upload works)
        $docsRes = $this->withHeaders($authHeaders)->getJson('/api/v1/documents')->assertOk();
        $docTitles = collect($docsRes->json('data'))->pluck('title')->all();
        $this->assertContains('Citadel Staff Handbook 2026', $docTitles);
        $this->assertNotContains('Confidential HR Salary Matrix', $docTitles);

        $this->withHeaders($authHeaders)
            ->post("/api/v1/employees/{$employeeId}/documents", [
                'file' => UploadedFile::fake()->create('degree.pdf', 100, 'application/pdf'),
                'title' => 'BSc Certificate',
                'category' => 'Educational Certificate',
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)
            ->getJson("/api/v1/employees/{$employeeId}/documents")
            ->assertOk()
            ->assertJsonFragment(['title' => 'BSc Certificate']);

        // 11. Performance & Training
        $this->withHeaders($authHeaders)->getJson('/api/v1/performance/kpis')->assertOk();
        $this->withHeaders($authHeaders)->getJson('/api/v1/training/courses')->assertOk();
        $this->withHeaders($authHeaders)->getJson('/api/v1/training/sessions')->assertOk();

        $review = PerformanceReview::create([
            'employee_id' => $employeeId,
            'reviewer_id' => $colleague->id,
            'creator_id' => $hrUploader->id,
            'review_period_start' => now()->startOfYear()->toDateString(),
            'review_period_end' => now()->endOfYear()->toDateString(),
            'due_date' => now()->addDays(15)->toDateString(),
            'status' => 'IN_PROGRESS',
            'version' => 1,
        ]);
        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/performance/reviews')
            ->assertOk()
            ->assertJsonCount(1, 'data');
        $this->withHeaders($authHeaders)
            ->postJson("/api/v1/performance/reviews/{$review->id}/self-reflection", [
                'employeeComments' => 'Completed all Q4 deliverables on schedule.',
                'submit' => true,
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'SUBMITTED');

        // 12. Governance Hub (profile change request queued; HR-only field & lifecycle initiation blocked)
        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/governance/profile-change-requests', [
                'employeeId' => $employeeId,
                'changes' => [
                    ['fieldKey' => 'phone', 'fieldLabel' => 'Phone', 'oldValue' => '', 'newValue' => '08055551234'],
                ],
                'reason' => 'Updated personal phone line',
            ])
            ->assertCreated()
            ->assertJsonPath('data.status', 'PENDING_HR_APPROVAL');

        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/governance/profile-change-requests')
            ->assertOk()
            ->assertJsonCount(1, 'data');

        $this->withHeaders($authHeaders)
            ->getJson('/api/v1/governance/lifecycle-events')
            ->assertOk();

        $this->withHeaders($authHeaders)
            ->postJson('/api/v1/governance/lifecycle-events', [
                'employeeId' => $employeeId,
                'eventType' => 'PROMOTION',
                'triggerReason' => 'Self promotion attempt',
            ])
            ->assertForbidden();

        // 13. Notifications, Profile & Avatar
        $this->withHeaders($authHeaders)->getJson('/api/v1/notifications')->assertOk();
        $this->withHeaders($authHeaders)
            ->post("/api/v1/employees/{$employeeId}/avatar", [
                'file' => UploadedFile::fake()->image('tunde.png', 180, 180),
            ])
            ->assertCreated();
        $this->withHeaders($authHeaders)
            ->patchJson('/api/v1/auth/profile', ['phone' => '08055551234', 'location' => 'Lagos'])
            ->assertOk();
    }
}
