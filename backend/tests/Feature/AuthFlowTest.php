<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Employee;
use App\Models\Entity;
use App\Models\IdentityLink;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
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
}
