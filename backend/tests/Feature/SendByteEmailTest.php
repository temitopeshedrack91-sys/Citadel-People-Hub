<?php

namespace Tests\Feature;

use App\Mail\CitadelTransactionalMail;
use App\Models\User;
use App\Services\SendByteEmailService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use RuntimeException;
use Tests\TestCase;

class SendByteEmailTest extends TestCase
{
    use RefreshDatabase;

    public function test_sendbyte_email_service_dispatches_branded_html_and_text_mail_without_leaking_secrets(): void
    {
        Mail::fake();
        config([
            'mail.default' => 'smtp',
            'mail.mailers.smtp.host' => 'smtp.sendbyte.africa',
            'mail.mailers.smtp.port' => 587,
            'mail.mailers.smtp.scheme' => 'smtp',
            'mail.mailers.smtp.username' => 'apikey',
            'mail.mailers.smtp.password' => 'sk_test_fake_secret_token_for_unit_test',
            'mail.from.address' => 'noreply@citadel.ng',
            'mail.from.name' => 'Citadel People Hub',
        ]);

        $service = app(SendByteEmailService::class);
        $status = $service->status();

        $this->assertSame('sendbyte_smtp', $status['provider']);
        $this->assertSame('smtp.sendbyte.africa', $status['host']);
        $this->assertSame(587, $status['port']);
        $this->assertSame('STARTTLS', $status['encryption']);
        $this->assertSame('sandbox', $status['mode']);
        $this->assertTrue($status['keyConfigured']);
        $this->assertStringNotContainsString('sk_test_fake_secret', json_encode($status));

        $result = $service->sendTransactionalNotification(
            to: 'amaka@citadel.ng',
            subject: 'Leave Request Approved',
            recipientName: 'Amaka Okafor',
            message: 'Your Annual Leave request has been approved by PCCM.',
            ctaLabel: 'Open Citadel People Hub',
            ctaUrl: 'https://citadelhr.vercel.app',
        );

        $this->assertTrue($result['sent']);
        $this->assertSame(250, $result['smtp_code']);
        $this->assertSame(['amaka@citadel.ng'], $result['recipients']);

        Mail::assertSent(CitadelTransactionalMail::class, function (CitadelTransactionalMail $mail): bool {
            return $mail->hasTo('amaka@citadel.ng')
                && $mail->mailSubject === 'Leave Request Approved'
                && str_contains($mail->htmlBody, 'Amaka Okafor')
                && str_contains($mail->htmlBody, 'Citadel People Hub')
                && str_contains($mail->textBody, 'Annual Leave request has been approved');
        });
    }

    public function test_sendbyte_smtp_reply_code_classification_and_secret_redaction(): void
    {
        $service = app(SendByteEmailService::class);

        $authErr = $service->classifySmtpError(new RuntimeException(
            'Failed to authenticate on SMTP server using sk_live_secret123456: 535 Authentication failed',
            535
        ));
        $this->assertSame(535, $authErr['smtp_code']);
        $this->assertSame('auth_failed', $authErr['error_category']);
        $this->assertFalse($authErr['retryable']);
        $this->assertStringNotContainsString('sk_live_secret123456', $authErr['error']);

        $permErr = $service->classifySmtpError(new RuntimeException(
            'Expected response code "250" but got code "550", with message "550 Unverified sender domain"',
            550
        ));
        $this->assertSame(550, $permErr['smtp_code']);
        $this->assertSame('permanent_rejection', $permErr['error_category']);
        $this->assertFalse($permErr['retryable']);

        $tempErr = $service->classifySmtpError(new RuntimeException(
            'Expected response code "250" but got code "451", temporary local problem',
            451
        ));
        $this->assertSame(451, $tempErr['smtp_code']);
        $this->assertSame('temporary_failure', $tempErr['error_category']);
        $this->assertTrue($tempErr['retryable']);
    }

    public function test_forgot_password_and_register_dispatch_branded_emails_via_sendbyte_service(): void
    {
        Mail::fake();

        $reg = $this->postJson('/api/v1/auth/register', [
            'name' => 'Amaka Nwosu',
            'email' => 'amaka.nwosu@citadel.ng',
            'password' => 'CitadelPass2026',
            'password_confirmation' => 'CitadelPass2026',
        ])->assertCreated();

        Mail::assertSent(CitadelTransactionalMail::class, function (CitadelTransactionalMail $mail) use ($reg): bool {
            return $mail->hasTo('amaka.nwosu@citadel.ng')
                && str_contains($mail->mailSubject, 'Welcome to Citadel People Hub')
                && str_contains($mail->htmlBody, (string) $reg->json('user.staffId'));
        });

        $forgot = $this->postJson('/api/v1/auth/forgot-password', [
            'email' => 'amaka.nwosu@citadel.ng',
        ])->assertOk();

        $code = (string) $forgot->json('dev_reset_code');
        $this->assertEquals(6, strlen($code));

        Mail::assertSent(CitadelTransactionalMail::class, function (CitadelTransactionalMail $mail) use ($code): bool {
            return $mail->hasTo('amaka.nwosu@citadel.ng')
                && str_contains($mail->mailSubject, 'Password Reset Code')
                && str_contains($mail->htmlBody, $code)
                && str_contains($mail->textBody, $code);
        });
    }

    public function test_mail_api_endpoints_enforce_hr_admin_rbac_and_send_successfully(): void
    {
        Mail::fake();

        $employee = User::factory()->create([
            'email' => 'staff.mail@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'EMPLOYEE',
            'is_active' => true,
        ]);

        $hrAdmin = User::factory()->create([
            'name' => 'Dr. Bukola Adeleke',
            'email' => 'bukola.mail@citadel.ng',
            'password' => Hash::make('Password123!'),
            'role' => 'HR_STAFF',
            'is_active' => true,
        ]);

        // Employee cannot inspect mail config or send arbitrary emails
        $this->actingAs($employee)->getJson('/api/v1/mail/status')->assertForbidden();
        $this->actingAs($employee)->postJson('/api/v1/mail/send', [
            'to' => 'target@citadel.ng',
            'subject' => 'Unauthorized',
            'message' => 'Should fail',
        ])->assertForbidden();
        $this->actingAs($employee)->postJson('/api/v1/mail/test')->assertForbidden();

        // HR/Admin can inspect non-sensitive status, send email, and trigger test email
        $this->actingAs($hrAdmin)
            ->getJson('/api/v1/mail/status')
            ->assertOk()
            ->assertJsonStructure([
                'data' => ['provider', 'mailer', 'host', 'port', 'encryption', 'keyConfigured', 'mode', 'fromAddress', 'fromName'],
            ]);

        $this->actingAs($hrAdmin)
            ->postJson('/api/v1/mail/send', [
                'to' => ['recipient@citadel.ng'],
                'subject' => 'Monthly All-Staff Briefing',
                'message' => 'Please review the Q4 attendance schedule.',
                'recipientName' => 'Team Member',
            ])
            ->assertOk()
            ->assertJsonPath('data.sent', true);

        $this->actingAs($hrAdmin)
            ->postJson('/api/v1/mail/test', ['to' => 'ops@citadel.ng'])
            ->assertOk()
            ->assertJsonPath('data.sent', true);

        Mail::assertSent(CitadelTransactionalMail::class, 2);
    }

    public function test_artisan_mail_send_test_command_succeeds(): void
    {
        Mail::fake();

        $this->artisan('mail:send-test', [
            'to' => 'qa@citadel.ng',
            '--subject' => 'CLI SMTP Verification',
            '--message' => 'Testing SendByte SMTP from Artisan CLI.',
        ])->assertExitCode(0);

        Mail::assertSent(CitadelTransactionalMail::class, function (CitadelTransactionalMail $mail): bool {
            return $mail->hasTo('qa@citadel.ng')
                && $mail->mailSubject === 'CLI SMTP Verification';
        });
    }
}
