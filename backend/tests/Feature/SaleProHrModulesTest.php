<?php

namespace Tests\Feature;

use App\Models\AttendanceRecord;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\Holiday;
use App\Models\HrmSetting;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\LeaveRequest;
use App\Models\Overtime;
use App\Models\PayrollItem;
use App\Models\SalaryTemplate;
use App\Models\Shift;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class SaleProHrModulesTest extends TestCase
{
    use RefreshDatabase;

    private Entity $entity;
    private Department $department;
    private User $hrUser;
    private User $managerUser;
    private User $employeeUser;
    private User $viewerUser;
    private Employee $hrEmployee;
    private Employee $managerEmployee;
    private Employee $staffEmployee;

    protected function setUp(): void
    {
        parent::setUp();

        $this->entity = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church',
            'short_code' => 'CGCC',
            'is_active' => true,
        ]);

        $this->department = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'Technology & Operations',
            'code' => 'CGCC-TECH',
            'is_active' => true,
        ]);

        $this->hrEmployee = Employee::create([
            'staff_id' => 'CGCC/HR01',
            'full_name' => 'Dr. Bukola Adeleke',
            'first_name' => 'Bukola',
            'last_name' => 'Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'job_title' => 'Chief People Officer',
            'status' => 'Active',
        ]);

        $this->managerEmployee = Employee::create([
            'staff_id' => 'CGCC/MGR01',
            'full_name' => 'Engr. Femi Olatunji',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'email' => 'femi.olatunji@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'manager_id' => $this->hrEmployee->id,
            'job_title' => 'Head of Technology',
            'status' => 'Active',
        ]);

        $this->staffEmployee = Employee::create([
            'staff_id' => 'CGCC/EMP01',
            'full_name' => 'Bayu Wirawan',
            'first_name' => 'Bayu',
            'last_name' => 'Wirawan',
            'email' => 'bayu@citadel.ng',
            'entity_id' => $this->entity->id,
            'department_id' => $this->department->id,
            'manager_id' => $this->managerEmployee->id,
            'job_title' => 'Systems Engineer',
            'status' => 'Active',
        ]);

        $this->hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'dr.adeleke@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'PCCM_SUPER_ADMIN',
            'staff_id' => $this->hrEmployee->staff_id,
            'is_active' => true,
        ]);

        $this->managerUser = User::create([
            'name' => 'Engr. Femi Olatunji',
            'email' => 'femi.olatunji@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'MANAGER',
            'staff_id' => $this->managerEmployee->staff_id,
            'is_active' => true,
        ]);

        $this->employeeUser = User::create([
            'name' => 'Bayu Wirawan',
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->staffEmployee->staff_id,
            'is_active' => true,
        ]);

        $this->viewerUser = User::create([
            'name' => 'Grace Okafor',
            'email' => 'grace.okafor@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'VIEWER',
            'is_active' => true,
        ]);
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_shift_crud_rbac_and_attendance_grace_threshold(): void
    {
        $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/shifts', [
                'name' => 'Unauthorized Shift',
                'startTime' => '08:00',
                'endTime' => '16:00',
            ])
            ->assertStatus(403);

        $shiftResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/shifts', [
                'name' => 'Early Tech Shift',
                'startTime' => '08:00',
                'endTime' => '16:30',
                'graceIn' => 15,
                'graceOut' => 10,
            ])
            ->assertStatus(201);

        $shiftId = $shiftResp->json('data.id');
        $this->assertEquals(8.5, $shiftResp->json('data.totalHours'));

        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/employees/{$this->staffEmployee->id}", [
                'shiftId' => $shiftId,
            ])
            ->assertStatus(200)
            ->assertJsonPath('data.shiftId', (string) $shiftId);

        // Within grace period: 08:10 for 08:00 + 15m grace => Present
        Carbon::setTestNow(Carbon::parse('2026-12-03 08:10:00', config('app.timezone')));
        $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => (string) $this->staffEmployee->id,
                'employeeName' => $this->staffEmployee->full_name,
                'staffId' => $this->staffEmployee->staff_id,
                'entity' => $this->entity->name,
                'department' => $this->department->name,
                'workMode' => 'On-Site',
            ])
            ->assertStatus(201)
            ->assertJsonPath('data.status', 'Present');

        // Next day after grace period: 08:25 for 08:00 + 15m grace => Late
        Carbon::setTestNow(Carbon::parse('2026-12-04 08:25:00', config('app.timezone')));
        $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => (string) $this->staffEmployee->id,
                'employeeName' => $this->staffEmployee->full_name,
                'staffId' => $this->staffEmployee->staff_id,
                'entity' => $this->entity->name,
                'department' => $this->department->name,
                'workMode' => 'On-Site',
            ])
            ->assertStatus(201)
            ->assertJsonPath('data.status', 'Late');
    }

    public function test_hrm_settings_defaults_apply_when_employee_has_no_shift(): void
    {
        $this->actingAs($this->employeeUser)
            ->putJson('/api/v1/hrm-settings', [
                'checkin' => '07:30',
                'checkout' => '16:30',
            ])
            ->assertStatus(403);

        $this->actingAs($this->hrUser)
            ->putJson('/api/v1/hrm-settings', [
                'checkin' => '07:30',
                'checkout' => '16:30',
            ])
            ->assertStatus(200)
            ->assertJsonPath('data.checkin', '07:30')
            ->assertJsonPath('data.checkout', '16:30');

        $this->actingAs($this->employeeUser)
            ->getJson('/api/v1/hrm-settings')
            ->assertStatus(200)
            ->assertJsonPath('data.checkin', '07:30');

        // Without explicit shift, managerEmployee falls back to HrmSetting (07:30 + 10m grace)
        Carbon::setTestNow(Carbon::parse('2026-12-05 07:45:00', config('app.timezone')));
        $this->actingAs($this->managerUser)
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => (string) $this->managerEmployee->id,
                'employeeName' => $this->managerEmployee->full_name,
                'staffId' => $this->managerEmployee->staff_id,
                'entity' => $this->entity->name,
                'department' => $this->department->name,
                'workMode' => 'On-Site',
            ])
            ->assertStatus(201)
            ->assertJsonPath('data.status', 'Late');
    }

    public function test_overtime_auto_calculation_and_self_approval_prevention(): void
    {
        $this->actingAs($this->viewerUser)
            ->getJson('/api/v1/overtimes')
            ->assertStatus(403);

        // Employee attempts to log own overtime as already approved -> forced pending
        $createResp = $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/overtimes', [
                'employeeId' => $this->staffEmployee->id,
                'date' => '2026-11-18',
                'hours' => 4.5,
                'rate' => 5000,
                'status' => 'approved',
                'notes' => 'Weekend server migration',
            ])
            ->assertStatus(201)
            ->assertJsonPath('data.status', 'pending');

        $overtimeId = $createResp->json('data.id');
        $this->assertEquals(22500.0, (float) $createResp->json('data.amount'));

        // Employee cannot self-approve
        $this->actingAs($this->employeeUser)
            ->patchJson("/api/v1/overtimes/{$overtimeId}", [
                'status' => 'approved',
            ])
            ->assertStatus(403);

        // Direct supervisor approves overtime
        $this->actingAs($this->managerUser)
            ->patchJson("/api/v1/overtimes/{$overtimeId}", [
                'status' => 'approved',
            ])
            ->assertStatus(200)
            ->assertJsonPath('data.status', 'approved')
            ->assertJsonPath('data.approvedByName', 'Engr. Femi Olatunji');
    }

    public function test_holiday_creation_approval_workflow_and_calendar(): void
    {
        $this->actingAs($this->viewerUser)
            ->postJson('/api/v1/holidays', [
                'title' => 'Blocked Viewer Holiday',
                'fromDate' => '2026-12-25',
                'toDate' => '2026-12-25',
            ])
            ->assertStatus(403);

        // Employee proposes holiday -> pending approval
        $empHoliday = $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/holidays', [
                'title' => 'Founders Day Observance',
                'fromDate' => '2026-12-10',
                'toDate' => '2026-12-11',
                'region' => 'CGCC HQ',
                'note' => 'Requested departmental observance',
            ])
            ->assertStatus(201)
            ->assertJsonPath('data.isApproved', false);

        $holidayId = $empHoliday->json('data.id');

        // Non-HR cannot approve holidays
        $this->actingAs($this->managerUser)
            ->postJson("/api/v1/holidays/{$holidayId}/approve")
            ->assertStatus(403);

        // HR approves holiday -> visible across staff calendar
        $this->actingAs($this->hrUser)
            ->postJson("/api/v1/holidays/{$holidayId}/approve")
            ->assertStatus(200)
            ->assertJsonPath('data.isApproved', true);

        $this->actingAs($this->managerUser)
            ->getJson('/api/v1/holidays/calendar/2026/12')
            ->assertStatus(200);
    }

    public function test_leave_type_crud_and_dynamic_leave_application(): void
    {
        $catResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/leave/categories', [
                'name' => 'Sabbatical & Study',
                'code' => 'STUDY',
                'annualQuota' => 14,
                'encashable' => true,
                'carryForwardLimit' => 4,
            ])
            ->assertStatus(201);

        $catId = $catResp->json('data.id');

        $this->assertDatabaseHas('leave_policies', [
            'leave_category_id' => $catId,
            'name' => 'Standard Sabbatical & Study 2026',
            'days_allowed' => 14,
            'carry_forward_days' => 4,
        ]);

        // Employee applies for newly created dynamic Leave Type
        $leaveResp = $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => (string) $this->staffEmployee->id,
                'employeeStaffId' => $this->staffEmployee->staff_id,
                'leaveType' => 'Sabbatical & Study',
                'startDate' => '2026-12-14',
                'endDate' => '2026-12-16',
                'totalDays' => 3,
                'reason' => 'Cloud architecture certification exam',
            ])
            ->assertStatus(201)
            ->assertJsonPath('data.leaveType', 'Sabbatical & Study')
            ->assertJsonPath('data.approvalStage', 'MANAGER');

        $leaveId = $leaveResp->json('data.id');

        // Two-stage approval preserved: Stage 1 Manager -> Stage 2 HR
        $this->actingAs($this->managerUser)
            ->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])
            ->assertOk()
            ->assertJsonPath('data.approvalStage', 'HR');

        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])
            ->assertOk()
            ->assertJsonPath('data.status', 'Approved');

        // HR updates quota & encashable settings
        $this->actingAs($this->hrUser)
            ->patchJson("/api/v1/leave/categories/{$catId}", [
                'annualQuota' => 16,
                'carryForwardLimit' => 5,
            ])
            ->assertStatus(200);

        $this->assertDatabaseHas('leave_policies', [
            'leave_category_id' => $catId,
            'days_allowed' => 16,
            'carry_forward_days' => 5,
        ]);
    }

    public function test_payroll_monthly_summary_and_run_accrue_overtime_attendance_and_leave(): void
    {
        $shift = Shift::create([
            'name' => 'Day Ops',
            'start_time' => '09:00:00',
            'end_time' => '17:00:00',
            'grace_in' => 10,
            'grace_out' => 0,
            'total_hours' => 8,
            'is_active' => true,
        ]);
        $this->staffEmployee->update(['shift_id' => $shift->id]);

        $template = SalaryTemplate::create([
            'name' => 'Engineering Grade',
            'code' => 'ENG-G1',
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 100000,
            'medical_allowance' => 0,
            'conveyance_allowance' => 0,
            'other_allowance' => 0,
            'is_active' => true,
        ]);

        EmployeeSalaryTemplate::create([
            'employee_id' => $this->staffEmployee->id,
            'salary_template_id' => $template->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 100000,
            'medical_allowance' => 0,
            'conveyance_allowance' => 0,
            'other_allowance' => 0,
            'gross_salary' => 500000,
            'effective_from' => '2026-01-01',
        ]);

        Overtime::create([
            'employee_id' => $this->staffEmployee->id,
            'date' => '2026-11-12',
            'hours' => 5,
            'rate' => 4000,
            'status' => 'approved',
            'approved_by' => $this->hrUser->id,
            'approved_at' => now(),
        ]);

        // Unapproved overtime must not be included
        Overtime::create([
            'employee_id' => $this->staffEmployee->id,
            'date' => '2026-11-13',
            'hours' => 10,
            'rate' => 4000,
            'status' => 'pending',
        ]);

        // Real clock-in / clock-out workflow on 2026-11-12 (9.0h worked)
        Carbon::setTestNow(Carbon::parse('2026-11-12 08:55:00', config('app.timezone')));
        $clockInResp = $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => (string) $this->staffEmployee->id,
                'employeeName' => $this->staffEmployee->full_name,
                'staffId' => $this->staffEmployee->staff_id,
                'entity' => $this->entity->name,
                'department' => $this->department->name,
                'workMode' => 'On-Site',
            ])
            ->assertStatus(201);
        $attId = $clockInResp->json('data.id');

        Carbon::setTestNow(Carbon::parse('2026-11-12 17:55:00', config('app.timezone')));
        $this->actingAs($this->employeeUser)
            ->postJson("/api/v1/attendance/{$attId}/clock-out")
            ->assertStatus(200);
        Carbon::setTestNow();

        // Create Annual Leave category & approved leave across Nov 12 (overlaps attendance) and Nov 13 (counts 1 day)
        $annualCat = LeaveCategory::create([
            'name' => 'Annual Leave',
            'code' => 'ANNUAL',
            'annual_quota' => 20,
            'is_paid' => true,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $annualCat->id,
            'name' => 'Standard Annual Leave 2026',
            'days_allowed' => 20,
            'carry_forward_days' => 5,
            'effective_year' => 2026,
            'is_active' => true,
        ]);
        $leave = $this->actingAs($this->employeeUser)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => (string) $this->staffEmployee->id,
                'employeeStaffId' => $this->staffEmployee->staff_id,
                'leaveType' => $annualCat->name,
                'startDate' => '2026-11-12',
                'endDate' => '2026-11-13',
                'totalDays' => 2,
                'reason' => 'Personal errand',
            ])
            ->assertStatus(201);
        $leaveId = $leave->json('data.id');
        $this->actingAs($this->managerUser)->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])->assertOk();
        $this->actingAs($this->hrUser)->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])->assertOk();

        $summaryResp = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/payroll/monthly-summary?month=2026-11')
            ->assertStatus(200);

        $staffRow = collect($summaryResp->json('data'))->firstWhere('employeeId', (string) $this->staffEmployee->id);
        $this->assertNotNull($staffRow);
        $this->assertEquals(5.0, (float) $staffRow['overtimeHours']);
        $this->assertEquals(20000.0, (float) $staffRow['overtimeAmount']);
        $this->assertEquals(1, (int) $staffRow['attendanceDays']);
        $this->assertEquals(1, (int) $staffRow['leaveDays']);
        $this->assertEquals(520000.0, (float) $staffRow['estimatedGross']);

        $runResp = $this->actingAs($this->hrUser)
            ->postJson('/api/v1/payroll/runs', [
                'title' => 'November 2026 Ops Run',
                'period_start' => '2026-11-01',
                'period_end' => '2026-11-30',
                'pay_date' => '2026-11-28',
                'employee_id' => $this->staffEmployee->id,
            ])
            ->assertStatus(201);

        $runId = $runResp->json('data.id');
        $item = PayrollItem::query()
            ->where('payroll_run_id', $runId)
            ->where('employee_id', $this->staffEmployee->id)
            ->firstOrFail();

        $this->assertEquals(5.0, (float) $item->overtime_hours);
        $this->assertEquals(20000.0, (float) $item->overtime_amount);
        $this->assertEquals(1, (int) $item->attendance_days);
        $this->assertEquals(1, (int) $item->leave_days);
        $this->assertEquals(520000.0, (float) $item->gross_salary);
    }
}
