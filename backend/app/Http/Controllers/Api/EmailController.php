<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\SendByteEmailService;
use App\Support\AuditLogger;
use App\Support\RoleAuthorization;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Secured HR/Admin transactional email API powered by SendByte Africa SMTP.
 */
class EmailController extends Controller
{
    public function __construct(
        private readonly SendByteEmailService $emailService,
    ) {}

    /**
     * Return non-sensitive SMTP provider and configuration status.
     *
     * GET /api/v1/mail/status
     */
    public function status(Request $request): JsonResponse
    {
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($request->user()),
            403,
            'Only HR or Admin users may inspect email delivery configuration.'
        );

        return response()->json([
            'data' => $this->emailService->status(),
        ]);
    }

    /**
     * Send an official branded email through SendByte SMTP.
     *
     * POST /api/v1/mail/send
     */
    public function send(Request $request): JsonResponse
    {
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($request->user()),
            403,
            'Only HR or Admin users may dispatch transactional emails.'
        );

        $data = $request->validate([
            'to' => ['required'],
            'to.*' => ['sometimes', 'email:rfc', 'max:254'],
            'subject' => ['required', 'string', 'min:2', 'max:200'],
            'message' => ['required_without:html', 'nullable', 'string', 'max:20000'],
            'html' => ['required_without:message', 'nullable', 'string', 'max:50000'],
            'recipientName' => ['nullable', 'string', 'max:150'],
            'replyTo' => ['nullable', 'email:rfc', 'max:254'],
            'cc' => ['nullable', 'array', 'max:10'],
            'cc.*' => ['email:rfc', 'max:254'],
            'bcc' => ['nullable', 'array', 'max:10'],
            'bcc.*' => ['email:rfc', 'max:254'],
            'ctaLabel' => ['nullable', 'string', 'max:80'],
            'ctaUrl' => ['nullable', 'url', 'max:500'],
        ]);

        $recipients = is_array($data['to']) ? $data['to'] : [(string) $data['to']];
        foreach ($recipients as $addr) {
            if (! filter_var(trim((string) $addr), FILTER_VALIDATE_EMAIL)) {
                return response()->json([
                    'message' => "Invalid recipient email address: {$addr}",
                    'error' => 'Validation Error',
                    'errors' => ['to' => ["Invalid recipient email address: {$addr}"]],
                ], 422);
            }
        }

        if (! empty($data['html'])) {
            $result = $this->emailService->send(
                to: $recipients,
                subject: $data['subject'],
                html: $data['html'],
                text: $data['message'] ?? null,
                replyTo: $data['replyTo'] ?? null,
                cc: $data['cc'] ?? [],
                bcc: $data['bcc'] ?? [],
            );
        } else {
            $result = $this->emailService->sendTransactionalNotification(
                to: $recipients,
                subject: $data['subject'],
                message: (string) $data['message'],
                recipientName: $data['recipientName'] ?? null,
                ctaLabel: $data['ctaLabel'] ?? null,
                ctaUrl: $data['ctaUrl'] ?? null,
                replyTo: $data['replyTo'] ?? null,
                cc: $data['cc'] ?? [],
                bcc: $data['bcc'] ?? [],
            );
        }

        AuditLogger::record(
            $request,
            'Email Delivery',
            $result['sent'] ? 'Sent transactional email' : 'Email delivery failed',
            implode(',', $result['recipients']),
            $result['subject'],
            null,
            $result['sent'] ? 'Sent via '.$result['provider'] : ($result['error_category'] ?? 'failed'),
            $result['sent'] ? 'Info' : 'Warning'
        );

        if (! $result['sent']) {
            $httpStatus = in_array($result['smtp_code'], [535, 550], true) ? 422 : 502;

            return response()->json([
                'message' => $result['error'] ?? 'Failed to deliver email via SendByte SMTP.',
                'data' => $result,
            ], $httpStatus);
        }

        return response()->json([
            'message' => 'Email delivered successfully.',
            'data' => $result,
        ]);
    }

    /**
     * Send a diagnostic connectivity test email via SendByte SMTP.
     *
     * POST /api/v1/mail/test
     */
    public function sendTest(Request $request): JsonResponse
    {
        abort_unless(
            RoleAuthorization::isGlobalHrOrAdmin($request->user()),
            403,
            'Only HR or Admin users may send SMTP test emails.'
        );

        $data = $request->validate([
            'to' => ['sometimes', 'nullable', 'email:rfc', 'max:254'],
        ]);

        $target = trim((string) ($data['to'] ?? $request->user()->email));
        $status = $this->emailService->status();

        $result = $this->emailService->sendTransactionalNotification(
            to: $target,
            subject: 'Citadel People Hub — SendByte SMTP Connectivity Test',
            recipientName: $request->user()->name,
            message: "This is a live SMTP verification message from Citadel People Hub.\n\n"
                ."Host: {$status['host']}:{$status['port']} ({$status['encryption']})\n"
                ."Mode: {$status['mode']}\n"
                ."From: {$status['fromName']} <{$status['fromAddress']}>\n"
                .'Timestamp: '.now()->toDateTimeString().' '.config('app.timezone'),
        );

        AuditLogger::record(
            $request,
            'Email Delivery',
            $result['sent'] ? 'Sent SMTP test email' : 'SMTP test email failed',
            $target,
            'SendByte SMTP Connectivity Test',
            null,
            $result['sent'] ? 'OK' : ($result['error_category'] ?? 'failed'),
            $result['sent'] ? 'Info' : 'Warning'
        );

        if (! $result['sent']) {
            $httpStatus = in_array($result['smtp_code'], [535, 550], true) ? 422 : 502;

            return response()->json([
                'message' => $result['error'] ?? 'SendByte SMTP test failed.',
                'data' => $result,
            ], $httpStatus);
        }

        return response()->json([
            'message' => "Test email sent to {$target}.",
            'data' => $result,
        ]);
    }
}
