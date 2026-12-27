<?php

namespace Tests\Feature;

use App\Models\ClaimEvent;
use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\ExpenseType;
use App\Models\IdentityLink;
use App\Models\LeaveCategory;
use App\Models\LeavePolicy;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\PersonalAccessToken;
use Tests\TestCase;

class AuthFlowTest extends TestCase
{
    use RefreshDatabase;

    public function test_login_respects_30_day_remember_device_vs_12_hour_session_expiry(): void
    {
        $user = User::factory()->create([
            'email' => 'remember.test@citadel.ng',
            'password' => Hash::make('CitadelPass123'),
            'role' => 'EMPLOYEE',
            'is_active' => true,
        ]);

        // 1. Login WITH remember=true -> ~30-day Sanctum token expiry
        $rememberRes = $this->postJson('/api/v1/auth/login', [
            'email' => 'remember.test@citadel.ng',
            'password' => 'CitadelPass123',
            'remember' => true,
        ])->assertOk()
            ->assertJsonPath('remember', true)
            ->assertJsonStructure(['token', 'expires_at', 'remember', 'user']);

        $rememberExpires = Carbon::parse($rememberRes->json('expires_at'));
        $daysUntilExpiry = now()->diffInDays($rememberExpires, false);
        $this->assertGreaterThanOrEqual(29, $daysUntilExpiry);
        $this->assertLessThanOrEqual(30, $daysUntilExpiry);

        $rememberToken = PersonalAccessToken::findToken($rememberRes->json('token'));
        $this->assertNotNull($rememberToken);
        $this->assertNotNull($rememberToken->expires_at);
        $this->assertGreaterThanOrEqual(29, now()->diffInDays($rememberToken->expires_at, false));

        // 2. Login WITH remember=false -> ~12-hour session token expiry
        $sessionRes = $this->postJson('/api/v1/auth/login', [
            'email' => 'remember.test@citadel.ng',
            'password' => 'CitadelPass123',
            'remember' => false,
        ])->assertOk()
            ->assertJsonPath('remember', false);

        $sessionExpires = Carbon::parse($sessionRes->json('expires_at'));
        $hoursUntilExpiry = now()->diffInHours($sessionExpires, false);
        $this->assertGreaterThanOrEqual(11, $hoursUntilExpiry);
        $this->assertLessThanOrEqual(12, $hoursUntilExpiry);

        // 3. Valid token accesses /auth/user; expired token is rejected with 401
        $this->withHeader('Authorization', 'Bearer '.$sessionRes->json('token'))
            ->getJson('/api/v1/auth/user')
            ->assertOk()
            ->assertJsonPath('user.email', 'remember.test@citadel.ng');

        $sessionTokenModel = PersonalAccessToken::findToken($sessionRes->json('token'));
        $sessionTokenModel->forceFill(['expires_at' => now()->subMinute()])->save();

        // Reset Sanctum auth guard cache before asserting expired token rejection
        $this->app['auth']->forgetGuards();
        $this->withHeader('Authorization', 'Bearer '.$sessionRes->json('token'))
            ->getJson('/api/v1/auth/user')
            ->assertUnauthorized();
    }

    public function test_user_can_register_auto_links_matching_employee_and_cannot_escalate_role(): void
    {
        $entity = Entity::create(['name' => 'Citadel Global Community Church', 'short_code' => 'CGCC', 'is_active' => true]);
        $dept = Department::create(['entity_id' => $entity->id, 'name' => 'ICT', 'code' => 'CGCC-ICT', 'is_active' => true]);
        $employee = Employee::create([
            'staff_id' => 'CGCC-099',
            'full_name' => 'Tomiwa Adeyemi',
            'first_name' => 'Tomiwa',
            'last_name' => 'Adeyemi',
            'email' => 'tomiwa.adeyemi@citadel.ng',
            'entity_id' => $entity->id,
            'department_id' => $dept->id,
            'job_title' => 'Systems Analyst',
            'status' => 'Active',
        ]);

        // Weak password fails validation
        $this->postJson('/api/v1/auth/register', [
            'name' => 'Tomiwa Adeyemi',
            'email' => 'tomiwa.adeyemi@citadel.ng',
            'password' => 'short',
            'password_confirmation' => 'short',
        ])->assertUnprocessable();

        // Valid registration ignores client-supplied role and links existing Employee
        $res = $this->postJson('/api/v1/auth/register', [
            'name' => 'Tomiwa Adeyemi',
            'email' => 'TOMIWA.ADEYEMI@citadel.ng',
            'password' => 'SecurePass2026',
            'password_confirmation' => 'SecurePass2026',
            'role' => 'PCCM_SUPER_ADMIN',
            'remember' => true,
        ])->assertCreated()
            ->assertJsonPath('user.email', 'tomiwa.adeyemi@citadel.ng')
            ->assertJsonPath('user.role', 'EMPLOYEE')
            ->assertJsonPath('user.staffId', 'CGCC-099')
            ->assertJsonPath('user.employeeId', (string) $employee->id)
            ->assertJsonPath('user.identityVerified', true)
            ->assertJsonPath('remember', true);

        $this->assertDatabaseHas('identity_links', [
            'employee_id' => $employee->id,
            'provider' => 'local',
            'status' => IdentityLink::STATUS_VERIFIED,
        ]);

        // Duplicate registration is rejected cleanly
        $this->postJson('/api/v1/auth/register', [
            'name' => 'Another User',
            'email' => 'tomiwa.adeyemi@citadel.ng',
            'password' => 'SecurePass2026',
            'password_confirmation' => 'SecurePass2026',
        ])->assertUnprocessable();

        // Issued token immediately works against /api/v1/auth/user
        $this->withHeader('Authorization', 'Bearer '.$res->json('token'))
            ->getJson('/api/v1/auth/user')
            ->assertOk()
            ->assertJsonPath('user.staffId', 'CGCC-099');
    }

    public function test_forgot_password_and_reset_password_complete_lifecycle_and_revoke_old_tokens(): void
    {
        $user = User::factory()->create([
            'email' => 'reset.staff@citadel.ng',
            'password' => Hash::make('OldPassword123'),
            'role' => 'EMPLOYEE',
            'is_active' => true,
        ]);

        // Issue an active session token prior to reset
        $oldLogin = $this->postJson('/api/v1/auth/login', [
            'email' => 'reset.staff@citadel.ng',
            'password' => 'OldPassword123',
            'remember' => true,
        ])->assertOk();
        $oldToken = $oldLogin->json('token');

        // Anti-enumeration check: unknown email returns 200 without dev_reset_code
        $unknownRes = $this->postJson('/api/v1/auth/forgot-password', [
            'email' => 'nobody@citadel.ng',
        ])->assertOk();
        $this->assertNull($unknownRes->json('dev_reset_code'));

        // Request reset code for real user
        $forgotRes = $this->postJson('/api/v1/auth/forgot-password', [
            'email' => 'reset.staff@citadel.ng',
        ])->assertOk()
            ->assertJsonPath('expires_in_minutes', 60);

        $code = $forgotRes->json('dev_reset_code');
        $this->assertNotEmpty($code);
        $this->assertEquals(6, strlen($code));

        // Wrong code is rejected
        $this->postJson('/api/v1/auth/reset-password', [
            'email' => 'reset.staff@citadel.ng',
            'token' => '000000',
            'password' => 'NewSecurePass456',
            'password_confirmation' => 'NewSecurePass456',
        ])->assertUnprocessable();

        // Correct code updates password and revokes existing sessions
        $this->postJson('/api/v1/auth/reset-password', [
            'email' => 'reset.staff@citadel.ng',
            'token' => $code,
            'password' => 'NewSecurePass456',
            'password_confirmation' => 'NewSecurePass456',
        ])->assertOk();

        // Single-use token cannot be replayed
        $this->postJson('/api/v1/auth/reset-password', [
            'email' => 'reset.staff@citadel.ng',
            'token' => $code,
            'password' => 'AnotherPass789',
            'password_confirmation' => 'AnotherPass789',
        ])->assertUnprocessable();

        // Old token was revoked
        $this->assertNull(PersonalAccessToken::findToken($oldToken));

        // Old password no longer works
        $this->postJson('/api/v1/auth/login', [
            'email' => 'reset.staff@citadel.ng',
            'password' => 'OldPassword123',
        ])->assertUnprocessable();

        // New password signs in cleanly
        $this->postJson('/api/v1/auth/login', [
            'email' => 'reset.staff@citadel.ng',
            'password' => 'NewSecurePass456',
            'remember' => true,
        ])->assertOk()
            ->assertJsonPath('user.email', 'reset.staff@citadel.ng');
    }

    public function test_expired_password_reset_code_is_rejected(): void
    {
        User::factory()->create([
            'email' => 'expired.reset@citadel.ng',
            'password' => Hash::make('OldPassword123'),
            'role' => 'EMPLOYEE',
            'is_active' => true,
        ]);

        $forgotRes = $this->postJson('/api/v1/auth/forgot-password', [
            'email' => 'expired.reset@citadel.ng',
        ])->assertOk();

        $code = $forgotRes->json('dev_reset_code');
        DB::table('password_reset_tokens')
            ->where('email', 'expired.reset@citadel.ng')
            ->update(['created_at' => now()->subMinutes(65)]);

        $this->postJson('/api/v1/auth/reset-password', [
            'email' => 'expired.reset@citadel.ng',
            'token' => $code,
            'password' => 'NewSecurePass456',
            'password_confirmation' => 'NewSecurePass456',
        ])->assertUnprocessable();
    }

    public function test_brand_new_self_registered_user_gets_employee_profile_and_can_upload_avatar_update_profile_and_submit_claims(): void
    {
        Storage::fake('public');

        $event = ClaimEvent::create([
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

        // Register a brand-new user with NO pre-existing employee row
        $reg = $this->postJson('/api/v1/auth/register', [
            'name' => 'Kemi Adesina',
            'email' => 'kemi.adesina@citadel.ng',
            'password' => 'CitadelPass2026',
            'password_confirmation' => 'CitadelPass2026',
            'remember' => true,
        ])->assertCreated();

        $token = $reg->json('token');
        $employeeId = $reg->json('user.employeeId');
        $this->assertNotEmpty($employeeId);
        $this->assertNotEmpty($reg->json('user.staffId'));
        $this->assertDatabaseHas('employees', [
            'id' => $employeeId,
            'email' => 'kemi.adesina@citadel.ng',
            'status' => 'Active',
        ]);

        // 1. Upload profile avatar photo
        $avatarFile = UploadedFile::fake()->image('kemi.jpg', 200, 200);
        $avatarRes = $this->withHeader('Authorization', 'Bearer '.$token)
            ->post("/api/v1/employees/{$employeeId}/avatar", ['file' => $avatarFile])
            ->assertCreated();
        $avatarUrl = $avatarRes->json('data.url');
        $this->assertStringContainsString('/storage/avatars/', $avatarUrl);

        // /auth/user returns the persisted avatarUrl
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/v1/auth/user')
            ->assertOk()
            ->assertJsonPath('user.avatarUrl', $avatarUrl);

        // 2. Update contact profile directly
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->patchJson('/api/v1/auth/profile', [
                'phone' => '08031234567',
                'location' => 'Lagos Campus',
            ])
            ->assertOk()
            ->assertJsonPath('data.phone', '08031234567');

        // 3. Submit profile change request (even if stale employeeId is sent)
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/v1/governance/profile-change-requests', [
                'employeeId' => 99999,
                'changes' => [
                    ['fieldKey' => 'phone', 'fieldLabel' => 'Phone', 'oldValue' => '08031234567', 'newValue' => '08039998888'],
                ],
                'reason' => 'Updated personal phone line',
            ])
            ->assertCreated()
            ->assertJsonPath('data.employeeId', (string) $employeeId);

        // 4. Submit expense claim (even if stale employee_id is sent)
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/v1/claims', [
                'employee_id' => 99999,
                'claim_event_id' => $event->id,
                'description' => 'Airport shuttle transport',
                'status' => 'SUBMITTED',
                'expenses' => [
                    [
                        'expense_type_id' => $expenseType->id,
                        'expense_date' => now()->toDateString(),
                        'amount' => 15000,
                        'note' => 'Bolt receipt',
                    ],
                ],
            ])
            ->assertCreated()
            ->assertJsonPath('data.employee_id', (int) $employeeId);

        // 5. Previously registered EMPLOYEE user with NO employee row auto-heals on /auth/user
        $legacyUser = User::factory()->create([
            'name' => 'Legacy Self Registered',
            'email' => 'legacy.new@citadel.ng',
            'password' => Hash::make('CitadelPass2026'),
            'role' => 'EMPLOYEE',
            'staff_id' => null,
            'is_active' => true,
        ]);

        $meRes = $this->actingAs($legacyUser)
            ->getJson('/api/v1/auth/user')
            ->assertOk();
        $this->assertNotEmpty($meRes->json('user.employeeId'));
        $this->assertDatabaseHas('employees', ['email' => 'legacy.new@citadel.ng']);

        // 6. Newly registered user can submit leave even when empty strings are sent for staff/entity/dept
        $casualCat = LeaveCategory::create([
            'name' => 'Casual Leave',
            'code' => 'CAS',
            'default_days' => 7,
            'is_active' => true,
        ]);
        LeavePolicy::create([
            'leave_category_id' => $casualCat->id,
            'name' => 'Standard Casual Policy',
            'days_allowed' => 7,
            'is_active' => true,
        ]);

        $this->app['auth']->forgetGuards();
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/v1/leave-requests', [
                'employeeId' => (int) $employeeId,
                'employeeStaffId' => '',
                'employeeName' => '',
                'entityName' => '',
                'departmentName' => '',
                'leaveType' => 'Casual Leave',
                'startDate' => now()->addDays(2)->toDateString(),
                'endDate' => now()->addDays(3)->toDateString(),
                'reason' => 'Family engagement',
            ])
            ->assertCreated()
            ->assertJsonPath('data.employeeId', (int) $employeeId);

        // 7. Newly registered user can create a Team Note and immediately sees it on GET /team-notes
        $noteRes = $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/v1/team-notes', [
                'title' => 'First Day Handover',
                'category' => 'Incoming',
                'description' => 'Completed onboarding setup.',
                'collaborators' => 'Collaborate with Bukola Adeleke',
            ])
            ->assertCreated();
        $createdNoteId = $noteRes->json('data.id');
        $this->assertNotEmpty($createdNoteId);

        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/v1/team-notes')
            ->assertOk()
            ->assertJsonFragment(['id' => $createdNoteId, 'title' => 'First Day Handover']);

        // 8. Legacy unlinked user creating a note (even with null entity/dept on existing row) still sees their own note
        $unlinkedNoteUser = User::factory()->create([
            'name' => 'Unlinked Note Author',
            'email' => 'unlinked.notes@citadel.ng',
            'password' => Hash::make('CitadelPass2026'),
            'role' => 'EMPLOYEE',
            'staff_id' => null,
            'entity_id' => null,
            'department_id' => null,
            'is_active' => true,
        ]);
        \App\Models\TeamNote::create([
            'title' => 'Pre-Fix Orphan Note',
            'category' => 'Ongoing',
            'description' => 'Created while entity/department were null.',
            'author_user_id' => $unlinkedNoteUser->id,
            'author_name' => $unlinkedNoteUser->name,
            'entity_id' => null,
            'department_id' => null,
            'avatars' => [],
        ]);
        $this->app['auth']->forgetGuards();
        $this->actingAs($unlinkedNoteUser)
            ->getJson('/api/v1/team-notes')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Pre-Fix Orphan Note']);

        // 9. Newly registered user can clock in even if stale/empty metadata is sent
        $this->app['auth']->forgetGuards();
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/v1/attendance/clock-in', [
                'employeeId' => (int) $employeeId,
                'employeeName' => '',
                'staffId' => '',
                'entity' => '',
                'department' => '',
            ])
            ->assertCreated();

        // 10. Staff Directory exposes all active colleagues across entities to EMPLOYEE accounts
        //     without leaking sensitive HR/payroll/PII fields, while /employees stays strictly scoped.
        $otherEntity = Entity::create([
            'id' => 'entity-csog',
            'name' => 'Citadel School of Government (CSOG)',
            'short_code' => 'CSOG',
            'is_active' => true,
        ]);
        $otherDept = Department::create([
            'entity_id' => $otherEntity->id,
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
            'entity_id' => $otherEntity->id,
            'department_id' => $otherDept->id,
            'job_title' => 'Programme Coordinator',
            'status' => 'Active',
            'address' => '12 Private Lane, Lagos',
            'bank_payroll' => ['accountNumber' => '0099887766', 'bankName' => 'GTBank'],
            'pension_hmo' => ['rsaPin' => 'PEN10009988'],
        ]);

        $dirRes = $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/v1/directory')
            ->assertOk();

        $dirStaffIds = collect($dirRes->json('data'))->pluck('staffId')->all();
        $this->assertContains('CSOG-002', $dirStaffIds);
        $this->assertContains($reg->json('user.staffId'), $dirStaffIds);

        // Sensitive fields must NEVER appear in public /directory response
        $adaobiDirRow = collect($dirRes->json('data'))->firstWhere('staffId', 'CSOG-002');
        $this->assertNotNull($adaobiDirRow);
        $this->assertArrayNotHasKey('bankPayroll', $adaobiDirRow);
        $this->assertArrayNotHasKey('pensionHmo', $adaobiDirRow);
        $this->assertArrayNotHasKey('address', $adaobiDirRow);
        $this->assertArrayNotHasKey('dateOfBirth', $adaobiDirRow);

        // Colleague reporting hierarchy works from /directory/{employee}/hierarchy
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson("/api/v1/directory/{$colleague->id}/hierarchy")
            ->assertOk()
            ->assertJsonPath('data.employee.staffId', 'CSOG-002');

        // Master /employees endpoint remains strictly scoped to the employee's own record
        $masterRes = $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/v1/employees')
            ->assertOk();
        $this->assertEquals([$reg->json('user.staffId')], collect($masterRes->json('data'))->pluck('staffId')->all());
    }
}
