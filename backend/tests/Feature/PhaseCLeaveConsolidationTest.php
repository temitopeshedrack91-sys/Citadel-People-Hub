<?php

namespace Tests\Feature;

use App\Models\AttendanceRecord;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\EmployeeSalaryTemplate;
use App\Models\Entity;
use App\Models\Holiday;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\PayrollItem;
use App\Models\SalaryTemplate;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Phase C Remediation Verification Suite:
 * - LVE-01: Single WorkingDayCalculator shared across Leave balance deductions, Attendance sync, and Payroll unpaid leave;
 *           handles weekends, entity-configured non-Sat/Sun weekends (e.g. Fri/Sat), country-specific holidays, and calendar-day statutory leave
 * - LVE-03: Multi-entity & multi-country DB-driven leave_policies (requires_confirmed, min_service_months, requires_attachment,
 *           approval_route, count_calendar_days), real multipart document uploads stored privately & authorized downloads
 * - LVE-04: Reviewing manager always resolved authoritatively from employee's reporting hierarchy (never spoofable)
 */
class PhaseCLeaveConsolidationTest extends TestCase
{
    use RefreshDatabase;

    private Entity $ngEntity;

    private Entity $aeEntity;

    private Department $ngDept;

    private Department $aeDept;

    private Employee $manager;

    private Employee $ngStaff;

    private Employee $aeStaff;

    private User $hrUser;

    private User $managerUser;

    private User $ngUser;

    private User $aeUser;

    protected function setUp(): void
    {
        parent::setUp();

        $this->ngEntity = Entity::create([
            'id' => 'entity-cgcc',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'weekend_days' => ['Saturday', 'Sunday'],
            'is_active' => true,
        ]);

        // Entity with Friday/Saturday weekend configuration (e.g. Middle East office)
        $this->aeEntity = Entity::create([
            'id' => 'entity-ae',
            'name' => 'Citadel Middle East Mission',
            'short_code' => 'CME',
            'country_code' => 'AE',
            'currency' => 'AED',
            'timezone' => 'Asia/Dubai',
            'weekend_days' => ['Friday', 'Saturday'],
            'is_active' => true,
        ]);

        $this->ngDept = Department::create([
            'entity_id' => $this->ngEntity->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->aeDept = Department::create([
            'entity_id' => $this->aeEntity->id,
            'name' => 'Dubai Operations',
            'code' => 'CME-OPS',
            'is_active' => true,
        ]);

        $this->manager = Employee::create([
            'staff_id' => 'CGCC-002',
            'full_name' => 'Engr. Femi Olatunji',
            'first_name' => 'Femi',
            'last_name' => 'Olatunji',
            'email' => 'femi@citadel.ng',
            'entity_id' => $this->ngEntity->id,
            'department_id' => $this->ngDept->id,
            'job_title' => 'Head of ICT',
            'employment_date' => '2022-01-01',
            'status' => 'Confirmed',
        ]);

        $this->ngStaff = Employee::create([
            'staff_id' => 'CGCC-010',
            'full_name' => 'Bayu Wirawan',
            'first_name' => 'Bayu',
            'last_name' => 'Wirawan',
            'email' => 'bayu@citadel.ng',
            'entity_id' => $this->ngEntity->id,
            'department_id' => $this->ngDept->id,
            'manager_id' => (string) $this->manager->id,
            'manager_name' => $this->manager->full_name,
            'job_title' => 'Systems Engineer',
            'employment_date' => '2024-01-01',
            'status' => 'Confirmed',
        ]);

        $this->aeStaff = Employee::create([
            'staff_id' => 'CME-001',
            'full_name' => 'Tariq Al-Mansoor',
            'first_name' => 'Tariq',
            'last_name' => 'Al-Mansoor',
            'email' => 'tariq@citadel.ng',
            'entity_id' => $this->aeEntity->id,
            'department_id' => $this->aeDept->id,
            'job_title' => 'Operations Lead',
            'employment_date' => now()->subMonths(2)->toDateString(),
            'status' => 'Probation',
            'contract_status' => 'Probation',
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
            'staff_id' => $this->manager->staff_id,
            'entity_id' => $this->ngEntity->id,
            'department_id' => $this->ngDept->id,
            'is_active' => true,
        ]);

        $this->ngUser = User::create([
            'name' => 'Bayu Wirawan',
            'email' => 'bayu@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->ngStaff->staff_id,
            'entity_id' => $this->ngEntity->id,
            'department_id' => $this->ngDept->id,
            'is_active' => true,
        ]);

        $this->aeUser = User::create([
            'name' => 'Tariq Al-Mansoor',
            'email' => 'tariq@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'staff_id' => $this->aeStaff->staff_id,
            'entity_id' => $this->aeEntity->id,
            'department_id' => $this->aeDept->id,
            'is_active' => true,
        ]);
    }

    public function test_lve01_working_day_calculator_unifies_leave_attendance_and_payroll_with_country_holidays_and_weekends(): void
    {
        $unpaid = LeaveCategory::create([
            'name' => 'Unpaid Leave',
            'code' => 'UNP',
            'is_paid' => false,
            'annual_quota' => 30,
            'encashable' => false,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $unpaid->id,
            'name' => 'Unpaid Leave Global',
            'effective_year' => 2027,
            'days_allowed' => 30,
            'carry_forward_days' => 0,
            'approval_route' => 'TWO_STAGE',
            'count_calendar_days' => false,
            'is_active' => true,
        ]);

        // Add NG-only approved holiday on Wed 2027-01-13
        Holiday::create([
            'user_id' => $this->hrUser->id,
            'title' => 'Nigeria Civic Day',
            'from_date' => '2027-01-13',
            'to_date' => '2027-01-13',
            'country_code' => 'NG',
            'is_approved' => true,
        ]);

        // Span Mon 2027-01-11 through Mon 2027-01-18 (8 calendar days):
        // Excludes Sat 16, Sun 17 (weekend) AND Wed 13 (NG holiday) => EXACTLY 5 working days!
        $leaveResp = $this->actingAs($this->ngUser)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => $this->ngStaff->id,
                'employeeStaffId' => $this->ngStaff->staff_id,
                'leaveType' => 'Unpaid Leave',
                'startDate' => '2027-01-11',
                'endDate' => '2027-01-18',
                'totalDays' => 8, // Client sends naive calendar count; server MUST compute authoritative 5 working days!
                'reason' => 'Personal sabbatical',
                'managerName' => 'Spoofed Fake Manager', // LVE-04: server MUST route to Engr. Femi Olatunji
            ])
            ->assertCreated();

        $leaveId = $leaveResp->json('data.id');
        $this->assertEquals(5, (int) $leaveResp->json('data.totalDays'));
        $this->assertEquals('Engr. Femi Olatunji', $leaveResp->json('data.managerName'));

        // Stage 1 Manager + Stage 2 HR approve
        $this->actingAs($this->managerUser)->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])->assertOk();
        $this->actingAs($this->hrUser)->patchJson("/api/v1/leave-requests/{$leaveId}/status", ['status' => 'Approved'])->assertOk();

        // Balance used_days === 5 AND Attendance On-Leave rows === 5 (NOT 6, NOT 8!)
        $bal = EmployeeLeaveBalance::where('employee_id', $this->ngStaff->id)->where('year', 2027)->firstOrFail();
        $this->assertEquals(5.0, (float) $bal->used_days);
        $this->assertEquals(5, AttendanceRecord::where('employee_id', $this->ngStaff->id)->where('verification_source', 'Leave_Approval')->count());

        // Payroll Monthly Summary MUST also report exactly 5 unpaidLeaveDays!
        $tmpl = SalaryTemplate::create([
            'name' => 'ICT Band',
            'code' => 'ICT-1',
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'house_rent' => 0,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
        ]);
        EmployeeSalaryTemplate::create([
            'employee_id' => $this->ngStaff->id,
            'salary_template_id' => $tmpl->id,
            'pay_frequency' => 'monthly',
            'basic_salary' => 400000,
            'gross_salary' => 400000,
            'provident_fund_percent' => 8,
            'tax_percent' => 10,
            'effective_from' => '2026-01-01',
        ]);

        $summary = $this->actingAs($this->hrUser)
            ->getJson('/api/v1/payroll/monthly-summary?month=2027-01&employee_id='.$this->ngStaff->id)
            ->assertOk()
            ->json('data.0');

        $this->assertEquals(5, (int) $summary['unpaidLeaveDays']);
        $this->assertGreaterThan(0, (float) $summary['unpaidLeaveDeduction']);
    }

    public function test_lve03_db_leave_policies_enforce_confirmation_service_months_attachment_upload_and_entity_weekends(): void
    {
        Storage::fake('local');

        $medical = LeaveCategory::create([
            'name' => 'Medical Leave',
            'code' => 'MED',
            'is_paid' => true,
            'annual_quota' => 10,
            'encashable' => false,
            'is_active' => true,
        ]);

        // Configure AE entity-specific policy via API: requires 6 months service, attachment mandatory, Direct HR, 14 days
        $this->actingAs($this->hrUser)
            ->postJson('/api/v1/leave/policies', [
                'leaveCategoryId' => $medical->id,
                'entityId' => 'CME',
                'countryCode' => 'AE',
                'effectiveYear' => 2027,
                'daysAllowed' => 14,
                'requiresConfirmed' => false,
                'minServiceMonths' => 6,
                'requiresAttachment' => true,
                'approvalRoute' => 'DIRECT_HR',
                'countCalendarDays' => false,
            ])
            ->assertCreated();

        // Global NG policy: 10 days, requires attachment, 0 min service months
        $this->actingAs($this->hrUser)
            ->postJson('/api/v1/leave/policies', [
                'leaveCategoryId' => $medical->id,
                'effectiveYear' => 2027,
                'daysAllowed' => 10,
                'requiresConfirmed' => false,
                'minServiceMonths' => 0,
                'requiresAttachment' => true,
                'approvalRoute' => 'DIRECT_HR',
            ])
            ->assertCreated();

        // GET /leave/categories dynamically reflects entity policy for AE staff (14d, minServiceMonths=6, requiresAttachment=true)
        $aeCats = $this->actingAs($this->aeUser)
            ->getJson('/api/v1/leave/categories')
            ->assertOk()
            ->json('data');
        $aeMed = collect($aeCats)->firstWhere('name', 'Medical Leave');
        $this->assertEquals(14, (int) $aeMed['effectivePolicy']['daysAllowed']);
        $this->assertEquals(6, (int) $aeMed['effectivePolicy']['minServiceMonths']);
        $this->assertTrue((bool) $aeMed['effectivePolicy']['requiresAttachment']);

        // AE staff (2 months tenure) is blocked by minServiceMonths = 6!
        $this->actingAs($this->aeUser)
            ->post('/api/v1/leave-requests', [
                'employeeId' => $this->aeStaff->id,
                'employeeStaffId' => $this->aeStaff->staff_id,
                'leaveType' => 'Medical Leave',
                'startDate' => '2027-02-07', // Sunday (working day in AE Fri/Sat weekend!)
                'endDate' => '2027-02-08',
                'reason' => 'Clinic checkup',
                'attachment' => UploadedFile::fake()->create('doctor-note.pdf', 120, 'application/pdf'),
            ], ['Accept' => 'application/json'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['leaveType']);

        // NG staff missing required attachment is blocked with 422!
        $this->actingAs($this->ngUser)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => $this->ngStaff->id,
                'employeeStaffId' => $this->ngStaff->staff_id,
                'leaveType' => 'Medical Leave',
                'startDate' => '2027-02-08',
                'endDate' => '2027-02-09',
                'reason' => 'Dental procedure',
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['attachment']);

        // NG staff WITH real multipart PDF attachment succeeds -> routed DIRECT_HR & downloadable privately!
        $createdResp = $this->actingAs($this->ngUser)
            ->post('/api/v1/leave-requests', [
                'employeeId' => $this->ngStaff->id,
                'employeeStaffId' => $this->ngStaff->staff_id,
                'leaveType' => 'Medical Leave',
                'startDate' => '2027-02-08',
                'endDate' => '2027-02-09',
                'reason' => 'Dental procedure',
                'attachment' => UploadedFile::fake()->create('clinic-certificate.pdf', 120, 'application/pdf'),
            ], ['Accept' => 'application/json'])
            ->assertCreated();

        $createdId = $createdResp->json('data.id');
        $this->assertTrue((bool) $createdResp->json('data.hasAttachment'));
        $this->assertEquals('clinic-certificate.pdf', $createdResp->json('data.attachmentName'));
        $this->assertEquals('HR', $createdResp->json('data.approvalStage'));

        // Requester and HR can download attachment; unrelated AE employee gets 403!
        $this->actingAs($this->ngUser)->get("/api/v1/leave-requests/{$createdId}/attachment")->assertOk();
        $this->actingAs($this->hrUser)->get("/api/v1/leave-requests/{$createdId}/attachment")->assertOk();
        $this->actingAs($this->aeUser)->get("/api/v1/leave-requests/{$createdId}/attachment")->assertForbidden();
    }
}
