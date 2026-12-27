<?php

namespace App\Services;

use App\Mail\CitadelTransactionalMail;
use App\Models\User;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;

/**
 * Transactional email delivery tool backed by SendByte Africa SMTP.
 *
 * Connection defaults (supplied via .env — never hardcoded):
 * - Host:       smtp.sendbyte.africa
 * - Port:       587 (STARTTLS default), 2525 (STARTTLS fallback), 465 (implicit SSL)
 * - Username:   apikey
 * - Password:   SENDBYTE_API_KEY (sk_test_* for sandbox, sk_live_* for live delivery)
 * - From:       MAIL_FROM_ADDRESS (must be on a SendByte-verified domain for live keys)
 *
 * Reply-code handling per https://docs.sendbyte.africa/guides/smtp:
 * - 535: Missing, invalid, or revoked SendByte API key
 * - 550: Permanent rejection (unverified From domain, suppressed recipient, blocked content, or quota exhausted)
 * - 451 / 421: Temporary server/network failure (retried once automatically)
 */
class SendByteEmailService
{
    /**
     * Return non-sensitive SMTP health and configuration status.
     * Never returns the API key or password.
     *
     * @return array<string, mixed>
     */
    public function status(): array
    {
        $mailer = (string) config('mail.default', 'log');
        $mailerCfg = (array) config("mail.mailers.{$mailer}", config('mail.mailers.smtp', []));
        $smtpCfg = (array) config('mail.mailers.smtp', []);

        $host = (string) ($mailerCfg['host'] ?? $smtpCfg['host'] ?? 'smtp.sendbyte.africa');
        $port = (int) ($mailerCfg['port'] ?? $smtpCfg['port'] ?? 587);
        $scheme = (string) ($mailerCfg['scheme'] ?? $smtpCfg['scheme'] ?? ($port === 465 ? 'smtps' : 'smtp'));
        $username = (string) ($mailerCfg['username'] ?? $smtpCfg['username'] ?? 'apikey');
        $secret = (string) ($mailerCfg['password'] ?? $smtpCfg['password'] ?? '');

        $mode = 'unconfigured';
        if (str_starts_with($secret, 'sk_live_')) {
            $mode = 'live';
        } elseif (str_starts_with($secret, 'sk_test_')) {
            $mode = 'sandbox';
        } elseif ($secret !== '') {
            $mode = 'custom_smtp';
        }

        return [
            'provider' => str_contains(strtolower($host), 'sendbyte') ? 'sendbyte_smtp' : 'smtp',
            'mailer' => $mailer,
            'host' => $host,
            'port' => $port,
            'encryption' => $port === 465 || $scheme === 'smtps' ? 'SSL (Implicit TLS)' : 'STARTTLS',
            'username' => $username,
            'keyConfigured' => $secret !== '',
            'mode' => $mode,
            'fromAddress' => (string) config('mail.from.address', ''),
            'fromName' => (string) config('mail.from.name', 'Citadel People Hub'),
        ];
    }

    /**
     * Send a transactional HTML + plain-text email through Laravel's configured SMTP mailer.
     *
     * @param  string|array<int, string>  $to
     * @param  array<int, string>  $cc
     * @param  array<int, string>  $bcc
     * @return array{
     *   sent: bool,
     *   provider: string,
     *   mode: string,
     *   recipients: array<int, string>,
     *   subject: string,
     *   smtp_code: int|null,
     *   error_category: string|null,
     *   error: string|null,
     *   retryable: bool
     * }
     */
    public function send(
        string|array $to,
        string $subject,
        string $html,
        ?string $text = null,
        ?string $replyTo = null,
        array $cc = [],
        array $bcc = [],
        bool $wrapLayout = true,
        ?string $preheader = null,
    ): array {
        $recipients = $this->normalizeEmails($to);
        $ccList = $this->normalizeEmails($cc);
        $bccList = $this->normalizeEmails($bcc);
        $status = $this->status();

        if ($recipients === []) {
            return [
                'sent' => false,
                'provider' => $status['provider'],
                'mode' => $status['mode'],
                'recipients' => [],
                'subject' => $subject,
                'smtp_code' => null,
                'error_category' => 'validation',
                'error' => 'At least one valid recipient email address is required.',
                'retryable' => false,
            ];
        }

        $cleanSubject = trim($subject);
        if ($cleanSubject === '') {
            return [
                'sent' => false,
                'provider' => $status['provider'],
                'mode' => $status['mode'],
                'recipients' => $recipients,
                'subject' => '',
                'smtp_code' => null,
                'error_category' => 'validation',
                'error' => 'Email subject cannot be empty.',
                'retryable' => false,
            ];
        }

        $finalHtml = $wrapLayout ? $this->wrapCitadelLayout($cleanSubject, $html, $preheader) : $html;
        $finalText = trim((string) ($text ?? strip_tags(preg_replace('/<br\s*\/?>/i', "\n", $html) ?? $html)));

        $mailable = new CitadelTransactionalMail(
            mailSubject: $cleanSubject,
            htmlBody: $finalHtml,
            textBody: $finalText,
            replyToAddress: $replyTo ? trim($replyTo) : null,
        );

        $attempts = 0;
        $maxAttempts = 2; // Automatic single retry on transient 451/421 SMTP errors
        $lastDiagnosis = null;

        while ($attempts < $maxAttempts) {
            $attempts++;
            try {
                $pending = Mail::to($recipients);
                if ($ccList !== []) {
                    $pending->cc($ccList);
                }
                if ($bccList !== []) {
                    $pending->bcc($bccList);
                }
                $pending->send($mailable);

                return [
                    'sent' => true,
                    'provider' => $status['provider'],
                    'mode' => $status['mode'],
                    'recipients' => $recipients,
                    'subject' => $cleanSubject,
                    'smtp_code' => 250,
                    'error_category' => null,
                    'error' => null,
                    'retryable' => false,
                ];
            } catch (\Throwable $e) {
                $lastDiagnosis = $this->classifySmtpError($e);

                Log::warning('SendByte SMTP email delivery attempt failed.', [
                    'attempt' => $attempts,
                    'recipients' => $recipients,
                    'subject' => $cleanSubject,
                    'smtp_code' => $lastDiagnosis['smtp_code'],
                    'error_category' => $lastDiagnosis['error_category'],
                    'error' => $lastDiagnosis['error'],
                ]);

                if (! $lastDiagnosis['retryable'] || $attempts >= $maxAttempts) {
                    break;
                }

                usleep(250_000); // 250ms brief backoff before single transient retry
            }
        }

        return [
            'sent' => false,
            'provider' => $status['provider'],
            'mode' => $status['mode'],
            'recipients' => $recipients,
            'subject' => $cleanSubject,
            'smtp_code' => $lastDiagnosis['smtp_code'] ?? null,
            'error_category' => $lastDiagnosis['error_category'] ?? 'transport_error',
            'error' => $lastDiagnosis['error'] ?? 'Email delivery failed.',
            'retryable' => (bool) ($lastDiagnosis['retryable'] ?? false),
        ];
    }

    /**
     * Send a branded 6-digit password reset verification email.
     *
     * @return array<string, mixed>
     */
    public function sendPasswordResetCode(User $user, string $code, string $resetLink, int $ttlMinutes = 60): array
    {
        $safeName = e($user->name ?: 'Colleague');
        $safeCode = e($code);
        $safeLink = e($resetLink);

        $html = <<<HTML
<p style="margin:0 0 14px;color:#334155;font-size:14px;line-height:1.6;">Hello <strong>{$safeName}</strong>,</p>
<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">
  We received a request to reset the password for your <strong>Citadel People Hub</strong> workspace account.
  Enter the 6-digit verification code below to complete your reset:
</p>
<div style="margin:20px 0;padding:18px 20px;background:#EFF6FF;border:1px solid #BFDBFE;border-radius:10px;text-align:center;">
  <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#174EA6;margin-bottom:6px;">
    Verification Code
  </div>
  <div style="font-family:'SFMono-Regular',Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:0.28em;color:#0B1F3A;">
    {$safeCode}
  </div>
  <div style="font-size:12px;color:#475569;margin-top:8px;">
    Valid for {$ttlMinutes} minutes · Single-use code
  </div>
</div>
<p style="margin:0 0 18px;text-align:center;">
  <a href="{$safeLink}" style="display:inline-block;padding:11px 22px;background:#174EA6;color:#FFFFFF;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">
    Open Password Reset Page
  </a>
</p>
<p style="margin:0;color:#64748B;font-size:12px;line-height:1.6;">
  If you did not request a password reset, you can safely ignore this message — your password will remain unchanged.
</p>
HTML;

        $text = "Hello {$user->name},\n\n"
            ."We received a request to reset your Citadel People Hub password.\n\n"
            ."Your 6-digit verification code is: {$code}\n"
            ."This code expires in {$ttlMinutes} minutes.\n\n"
            ."Direct reset link:\n{$resetLink}\n\n"
            ."If you did not request a password reset, you can safely ignore this email.\n\n"
            ."— Citadel People Hub Security\n";

        return $this->send(
            to: $user->email,
            subject: 'Citadel People Hub — Password Reset Code',
            html: $html,
            text: $text,
            preheader: "Your Citadel People Hub verification code is {$code} (expires in {$ttlMinutes} minutes).",
        );
    }

    /**
     * Send a branded workspace welcome email after self-registration.
     *
     * @return array<string, mixed>
     */
    public function sendWelcomeEmail(User $user, string $staffId, string $portalUrl): array
    {
        $safeName = e($user->name ?: 'Colleague');
        $safeStaffId = e($staffId);
        $safePortal = e($portalUrl);

        $html = <<<HTML
<p style="margin:0 0 14px;color:#334155;font-size:14px;line-height:1.6;">Welcome to <strong>Citadel People Hub</strong>, <strong>{$safeName}</strong>.</p>
<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">
  Your employee self-service account has been provisioned and linked to your official staff record.
</p>
<div style="margin:18px 0;padding:14px 18px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;">
  <div style="font-size:12px;color:#475569;line-height:1.7;">
    <strong>Assigned Staff ID:</strong> <span style="font-family:monospace;color:#0B1F3A;">{$safeStaffId}</span><br/>
    <strong>Work Email:</strong> {$user->email}<br/>
    <strong>Access Scope:</strong> Employee Self-Service (Attendance, Leave, Claims, Payslips, Directory &amp; Team Notes)
  </div>
</div>
<p style="margin:0 0 18px;text-align:center;">
  <a href="{$safePortal}" style="display:inline-block;padding:11px 22px;background:#0B1F3A;color:#FFFFFF;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">
    Sign In to Citadel People Hub
  </a>
</p>
HTML;

        $text = "Welcome to Citadel People Hub, {$user->name}.\n\n"
            ."Your workspace account is active.\n"
            ."Assigned Staff ID: {$staffId}\n"
            ."Portal: {$portalUrl}\n\n"
            ."— People, Culture & Change Management (PCCM)\n";

        return $this->send(
            to: $user->email,
            subject: 'Welcome to Citadel People Hub',
            html: $html,
            text: $text,
            preheader: "Your Citadel People Hub workspace account ({$staffId}) is ready.",
        );
    }

    /**
     * Send a general branded HR / operational notification email.
     *
     * @return array<string, mixed>
     */
    public function sendTransactionalNotification(
        string|array $to,
        string $subject,
        string $message,
        ?string $recipientName = null,
        ?string $ctaLabel = null,
        ?string $ctaUrl = null,
        ?string $replyTo = null,
        array $cc = [],
        array $bcc = [],
    ): array {
        $greeting = $recipientName
            ? '<p style="margin:0 0 14px;color:#334155;font-size:14px;line-height:1.6;">Hello <strong>'.e($recipientName).'</strong>,</p>'
            : '';

        $bodyHtml = $greeting
            .'<div style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.65;">'
            .nl2br(e(trim($message)))
            .'</div>';

        if ($ctaLabel && $ctaUrl) {
            $bodyHtml .= '<p style="margin:20px 0 8px;text-align:center;">'
                .'<a href="'.e($ctaUrl).'" style="display:inline-block;padding:11px 22px;background:#174EA6;color:#FFFFFF;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">'
                .e($ctaLabel)
                .'</a></p>';
        }

        $plainText = ($recipientName ? "Hello {$recipientName},\n\n" : '')
            .trim($message)
            .($ctaLabel && $ctaUrl ? "\n\n{$ctaLabel}: {$ctaUrl}" : '')
            ."\n\n— Citadel People Hub\n";

        return $this->send(
            to: $to,
            subject: $subject,
            html: $bodyHtml,
            text: $plainText,
            replyTo: $replyTo,
            cc: $cc,
            bcc: $bcc,
        );
    }

    /**
     * Classify Symfony / SendByte SMTP errors into actionable categories (535, 550, 451, network)
     * while redacting any accidental API key appearance in raw error text.
     *
     * @return array{smtp_code: int|null, error_category: string, error: string, retryable: bool}
     */
    public function classifySmtpError(\Throwable $e): array
    {
        $raw = $this->redactSecrets($e->getMessage());
        $code = (int) $e->getCode();

        if ($code === 0 && preg_match('/\b(535|550|451|421|530|554)\b/', $raw, $m)) {
            $code = (int) $m[1];
        }

        if ($code === 535 || str_contains(strtolower($raw), '535') || str_contains(strtolower($raw), 'authentication failed')) {
            return [
                'smtp_code' => 535,
                'error_category' => 'auth_failed',
                'error' => 'SendByte SMTP authentication failed (535): SENDBYTE_API_KEY is missing, invalid, or revoked.',
                'retryable' => false,
            ];
        }

        if ($code === 550 || str_contains(strtolower($raw), '550')) {
            return [
                'smtp_code' => 550,
                'error_category' => 'permanent_rejection',
                'error' => 'SendByte SMTP permanently rejected this message (550): verify MAIL_FROM_ADDRESS belongs to a verified domain in SendByte Domains, recipient is not suppressed, and sending quota is available.',
                'retryable' => false,
            ];
        }

        if ($code === 451 || $code === 421 || str_contains(strtolower($raw), '451') || str_contains(strtolower($raw), 'timed out') || str_contains(strtolower($raw), 'connection could not be established')) {
            return [
                'smtp_code' => $code > 0 ? $code : 451,
                'error_category' => 'temporary_failure',
                'error' => 'Temporary SendByte SMTP failure (451 / connection timeout). Safe to retry; if port 587 is blocked on your host, switch MAIL_PORT to 2525 (STARTTLS) or 465 (SSL).',
                'retryable' => true,
            ];
        }

        return [
            'smtp_code' => $code > 0 ? $code : null,
            'error_category' => 'transport_error',
            'error' => $raw !== '' ? $raw : 'Unable to send email through SMTP transport.',
            'retryable' => false,
        ];
    }

    /**
     * Wrap body markup in the classic Citadel People Hub institutional email frame.
     */
    private function wrapCitadelLayout(string $subject, string $bodyHtml, ?string $preheader = null): string
    {
        $safeSubject = e($subject);
        $safePreheader = e($preheader ?: $subject);
        $year = date('Y');

        return <<<HTML
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{$safeSubject}</title>
</head>
<body style="margin:0;padding:0;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">{$safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F1F5F9;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="background-color:#0B1F3A;padding:20px 28px;border-bottom:3px solid #174EA6;">
              <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#93C5FD;">
                People, Culture &amp; Change Management
              </div>
              <div style="font-size:19px;font-weight:700;color:#FFFFFF;margin-top:4px;letter-spacing:-0.01em;">
                Citadel People Hub
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 28px;">
              {$bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFC;padding:16px 28px;border-top:1px solid #E2E8F0;font-size:11px;color:#64748B;line-height:1.6;">
              Citadel Global Community Church (CGCC) · Citadel Holdings · Citadel School of Government (CSOG)<br/>
              &copy; {$year} Citadel People Hub. This is an automated institutional message.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
HTML;
    }

    /**
     * @param  string|array<int, string>  $input
     * @return array<int, string>
     */
    private function normalizeEmails(string|array $input): array
    {
        $items = is_array($input) ? $input : [$input];
        $clean = [];
        foreach ($items as $raw) {
            $email = strtolower(trim((string) $raw));
            if ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL) !== false) {
                $clean[] = $email;
            }
        }

        return array_values(array_unique($clean));
    }

    private function redactSecrets(string $message): string
    {
        return (string) preg_replace('/sk_(live|test)_[A-Za-z0-9]+/', 'sk_$1_[REDACTED]', $message);
    }
}
