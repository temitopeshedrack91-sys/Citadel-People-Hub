<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeLeaveBalance;
use App\Models\Entity;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class HrFeedbackAlignmentTest extends TestCase
{
    use RefreshDatabase;

    public function test_unassigned_employee_selecting_manager_routes_leave_end_to_end_to_manager_then_hr(): void
    {
        $entity = Entity::create([
            'id' => 'CSOG',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'country_code' => 'NG',
            'currency' => 'NGN',
            'timezone' => 'Africa/Lagos',
            'is_active' => true,
        ]);

        $dept = Department::create([
            'entity_id' => $entity->id,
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

        $manager = Employee::create([
            'staff_id' => 'CSOG-MGR-01',
            'first_name' => 'Omoaholo',
            'last_name' => 'Omoakhalen',
            'full_name' => 'Omoaholo Omoakhalen',
            'email' => 'omoaholo@citadel.ng',
            'entity_id' => $entity->id,
            'department_id' => $dept->id,
            'job_title' => 'Director of Programmes',
            'status' => 'Active',
            'contract_status' => 'Permanent',
        ]);

        // Manager user intentionally has NULL department_id on users table to verify RoleAuthorization fallback
        $managerUser = User::create([
            'name' => 'Omoaholo Omoakhalen',
            'email' => 'omoaholo@citadel.ng',
            'password' => bcrypt('password'),
            'role' => 'DEPARTMENT_HEAD',
            'staff_id' => 'CSOG-MGR-01',
            'entity_id' => $entity->id,
            'department_id' => null,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        // Employee initially has NULL manager_id on employees table
        $employee = Employee::create([
            'staff_id' => 'CSOG-EMP-02',
            'first_name' => 'Adaobi',
            'last_name' => 'Nwosu',
            'full_name' => 'Adaobi Nwosu',
            'email' => 'adaobi@citadel.ng',
            'entity_id' => $entity->id,
            'department_id' => $dept->id,
            'manager_id' => null,
            'job_title' => 'Academic Coordinator',
            'status' => 'Active',
            'contract_status' => 'Permanent',
        ]);

        $employeeUser = User::create([
            'name' => 'Adaobi Nwosu',
            'email' => 'adaobi@citadel.ng',
            'password' => bcrypt('password'),
            'role' => 'EMPLOYEE',
            'staff_id' => 'CSOG-EMP-02',
            'entity_id' => $entity->id,
            'department_id' => $dept->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        $hrUser = User::create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'bukola@citadel.ng',
            'password' => bcrypt('password'),
            'role' => 'HR_STAFF',
            'staff_id' => 'CGCC-001',
            'entity_id' => $entity->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        EmployeeLeaveBalance::create([
            'employee_id' => $employee->id,
            'leave_category_id' => $cat->id,
            'year' => 2026,
            'total_days' => 24,
            'used_days' => 0,
            'pending_days' => 0,
            'remaining_days' => 24,
        ]);

        // 1. Department Head with null users.department_id still sees department employees via fallback
        Sanctum::actingAs($managerUser);
        $empList = $this->getJson('/api/v1/employees')->assertOk()->json('data');
        $empIds = collect($empList)->pluck('id')->map(fn ($id) => (int) $id)->all();
        $this->assertContains((int) $employee->id, $empIds);

        // 2. Employee submits leave selecting their Reviewing Manager
        Sanctum::actingAs($employeeUser);
        $created = $this->postJson('/api/v1/leave-requests', [
            'employeeId' => $employee->id,
            'leaveType' => 'Annual Leave',
            'startDate' => '2026-12-28',
            'endDate' => '2026-12-29',
            'reason' => 'Year-end family travel',
            'managerId' => $manager->id,
        ])->assertCreated()->json('data');

        $this->assertSame('Submitted', $created['status']);
        $this->assertSame('MANAGER', $created['approvalStage']);
        $this->assertSame((string) $manager->id, (string) $created['managerId']);

        // 3. Manager immediately sees the leave request on their dashboard/API and approves Stage 1
        Sanctum::actingAs($managerUser);
        $mgrLeaves = $this->getJson('/api/v1/leave-requests')->assertOk()->json('data');
        $this->assertTrue(collect($mgrLeaves)->contains(fn ($row) => (string) $row['id'] === (string) $created['id']));

        $afterMgr = $this->patchJson("/api/v1/leave-requests/{$created['id']}/status", [
            'status' => 'Approved',
            'comments' => 'Team coverage confirmed by Director.',
        ])->assertOk()->json('data');

        $this->assertSame('Pending Review', $afterMgr['status']);
        $this->assertSame('HR', $afterMgr['approvalStage']);

        // 4. HR sees the Stage 2 request and grants final approval
        Sanctum::actingAs($hrUser);
        $afterHr = $this->patchJson("/api/v1/leave-requests/{$created['id']}/status", [
            'status' => 'Approved',
            'comments' => 'Final HR approval granted.',
        ])->assertOk()->json('data');

        $this->assertSame('Approved', $afterHr['status']);
        $this->assertSame('COMPLETE', $afterHr['approvalStage']);
    }
}
