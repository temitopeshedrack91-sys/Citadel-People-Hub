<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class UserAccessControlTest extends TestCase
{
    use RefreshDatabase;

    private Entity $entity;

    private Department $dept;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->entity = Entity::create([
            'id' => 'CGCC',
            'name' => 'Citadel Global Community Church (CGCC)',
            'short_code' => 'CGCC',
            'is_active' => true,
        ]);

        $this->dept = Department::create([
            'entity_id' => $this->entity->id,
            'name' => 'ICT',
            'code' => 'CGCC-ICT',
            'is_active' => true,
        ]);

        $this->admin = User::create([
            'name' => 'Engr. Tunde Afolabi',
            'email' => 'root.admin@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'ADMIN',
            'entity_id' => $this->entity->id,
            'department_id' => $this->dept->id,
            'job_title' => 'Enterprise Systems Administrator',
            'is_active' => true,
            'registration_status' => 'active',
        ]);
    }

    public function test_non_admin_roles_are_blocked_from_access_control_endpoints(): void
    {
        foreach (['EMPLOYEE', 'VIEWER', 'MANAGER', 'DEPARTMENT_HEAD', 'BUSINESS_HEAD', 'HR_STAFF'] as $role) {
            $user = User::create([
                'name' => "Test {$role}",
                'email' => strtolower($role).'@citadel.ng',
                'password' => Hash::make('Password123!'),
                'role' => $role,
                'entity_id' => $this->entity->id,
                'department_id' => $this->dept->id,
                'is_active' => true,
                'registration_status' => 'active',
            ]);

            Sanctum::actingAs($user);

            $this->getJson('/api/v1/admin/access-control/metadata')->assertForbidden();
            $this->getJson('/api/v1/admin/users')->assertForbidden();
            $this->postJson('/api/v1/admin/users', [
                'name' => 'Unauthorized Creation',
                'email' => "unauth.{$role}@citadel.ng",
                'password' => 'Password123!',
                'role' => 'EMPLOYEE',
            ])->assertForbidden();
        }
    }

    public function test_admin_can_create_users_across_all_role_tiers_with_custom_permissions(): void
    {
        Sanctum::actingAs($this->admin);

        // 1. Metadata returns blueprints, permissions catalog, and live counts
        $this->getJson('/api/v1/admin/access-control/metadata')
            ->assertOk()
            ->assertJsonPath('data.summary.totalUsers', 1)
            ->assertJsonPath('data.summary.tierCounts.ADMIN', 1);

        // 2. Provision a new HR_STAFF user with custom grant for view_audit_logs
        $hrRes = $this->postJson('/api/v1/admin/users', [
            'name' => 'Mrs. Folake Adeyemi',
            'email' => 'folake.hr@citadel.ng',
            'password' => 'SecurePass99!',
            'role' => 'HR_STAFF',
            'entityId' => 'CGCC',
            'departmentId' => $this->dept->id,
            'jobTitle' => 'HR Operations Lead',
            'provisionEmployee' => true,
            'customPermissions' => [
                'grant' => ['view_audit_logs'],
                'revoke' => ['delete_task'],
            ],
        ])->assertCreated()
            ->assertJsonPath('data.role', 'HR_STAFF')
            ->assertJsonPath('data.canonicalRole', 'HR_STAFF')
            ->assertJsonPath('data.customPermissions.grant.0', 'view_audit_logs')
            ->assertJsonPath('data.customPermissions.revoke.0', 'delete_task');

        $staffId = $hrRes->json('data.staffId');
        $this->assertNotEmpty($staffId);
        $this->assertTrue(Employee::query()->where('staff_id', $staffId)->exists());

        // 3. Provision a Line Manager and a Full Admin
        $this->postJson('/api/v1/admin/users', [
            'name' => 'Chinedu Manager',
            'email' => 'chinedu.mgr@citadel.ng',
            'password' => 'SecurePass99!',
            'role' => 'MANAGER',
            'entityId' => 'CGCC',
            'departmentId' => $this->dept->id,
        ])->assertCreated()
            ->assertJsonPath('data.role', 'MANAGER');

        $this->postJson('/api/v1/admin/users', [
            'name' => 'Second Admin',
            'email' => 'second.admin@citadel.ng',
            'password' => 'SecurePass99!',
            'role' => 'ADMIN',
            'entityId' => 'CGCC',
            'departmentId' => $this->dept->id,
        ])->assertCreated()
            ->assertJsonPath('data.role', 'ADMIN');

        // 4. Verify the newly created HR user can sign in and access audit logs via granted custom permission
        $loginRes = $this->postJson('/api/v1/auth/login', [
            'email' => 'folake.hr@citadel.ng',
            'password' => 'SecurePass99!',
        ])->assertOk();

        $token = $loginRes->json('token');
        $this->assertContains('view_audit_logs', $loginRes->json('user.permissions'));
        $this->assertNotContains('delete_task', $loginRes->json('user.permissions'));

        $this->withHeader('Authorization', "Bearer {$token}")
            ->getJson('/api/v1/audit-logs')
            ->assertOk();

        // Audit trail captured creation
        $this->assertTrue(
            AuditLog::query()
                ->where('module', 'Access Control')
                ->where('action', 'Created workspace user account')
                ->exists()
        );
    }

    public function test_admin_can_elevate_existing_user_from_employee_to_manager_hr_and_admin(): void
    {
        $staff = User::create([
            'name' => 'Bayu Wirawan',
            'email' => 'bayu.staff@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'entity_id' => $this->entity->id,
            'department_id' => $this->dept->id,
            'job_title' => 'Engineer',
            'is_active' => true,
            'registration_status' => 'active',
        ]);

        Sanctum::actingAs($this->admin);

        // Employee -> Manager + custom grant
        $this->patchJson("/api/v1/admin/users/{$staff->id}", [
            'role' => 'MANAGER',
            'jobTitle' => 'Engineering Manager',
            'customPermissions' => [
                'grant' => ['manage_onboarding'],
                'revoke' => [],
            ],
        ])->assertOk()
            ->assertJsonPath('data.role', 'MANAGER')
            ->assertJsonPath('data.customPermissions.grant.0', 'manage_onboarding');

        // Manager -> HR_STAFF
        $this->patchJson("/api/v1/admin/users/{$staff->id}", [
            'role' => 'HR_STAFF',
        ])->assertOk()
            ->assertJsonPath('data.role', 'HR_STAFF')
            // manage_onboarding is now a role default for HR_STAFF so redundant grant is normalized away
            ->assertJsonPath('data.customPermissions.grant', []);

        // HR_STAFF -> ADMIN (Full Access)
        $this->patchJson("/api/v1/admin/users/{$staff->id}", [
            'role' => 'ADMIN',
        ])->assertOk()
            ->assertJsonPath('data.role', 'ADMIN')
            ->assertJsonPath('data.canonicalRole', 'ADMIN');

        // Verify /auth/user returns the updated role & permissions
        Sanctum::actingAs($staff->fresh());
        $this->getJson('/api/v1/auth/user')
            ->assertOk()
            ->assertJsonPath('user.role', 'ADMIN');
    }

    public function test_last_admin_protection_and_session_revocation_on_suspension(): void
    {
        Sanctum::actingAs($this->admin);

        // Cannot demote or deactivate the sole active System Admin
        $this->patchJson("/api/v1/admin/users/{$this->admin->id}", [
            'role' => 'HR_STAFF',
        ])->assertStatus(422);

        $this->patchJson("/api/v1/admin/users/{$this->admin->id}/status", [
            'isActive' => false,
        ])->assertStatus(422);

        // Create a normal staff member with an active Sanctum token
        $staff = User::create([
            'name' => 'Suspend Target',
            'email' => 'suspend.me@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'entity_id' => $this->entity->id,
            'department_id' => $this->dept->id,
            'is_active' => true,
            'registration_status' => 'active',
        ]);
        $plainToken = $staff->createToken('test-device')->plainTextToken;
        $this->assertEquals(1, $staff->tokens()->count());

        // Admin suspends the user -> tokens are immediately revoked
        $this->patchJson("/api/v1/admin/users/{$staff->id}/status", [
            'isActive' => false,
        ])->assertOk()
            ->assertJsonPath('data.isActive', false)
            ->assertJsonPath('data.activeSessionsCount', 0);

        $this->assertEquals(0, $staff->fresh()->tokens()->count());

        // Previously issued token can no longer authenticate
        $this->app['auth']->forgetGuards();
        $this->withHeader('Authorization', "Bearer {$plainToken}")
            ->getJson('/api/v1/auth/user')
            ->assertUnauthorized();
    }

    public function test_admin_can_issue_and_list_invitations(): void
    {
        Sanctum::actingAs($this->admin);

        $this->postJson('/api/v1/auth/invitations', [
            'email' => 'invited.lead@citadel.ng',
            'role' => 'HR_STAFF',
            'entityId' => 'CGCC',
            'departmentId' => $this->dept->id,
            'jobTitle' => 'HR Specialist',
        ])->assertCreated()
            ->assertJsonPath('data.role', 'HR_STAFF');

        $this->getJson('/api/v1/admin/invitations')
            ->assertOk()
            ->assertJsonCount(1, 'data')
            ->assertJsonPath('data.0.email', 'invited.lead@citadel.ng')
            ->assertJsonPath('data.0.status', 'pending');
    }
}
