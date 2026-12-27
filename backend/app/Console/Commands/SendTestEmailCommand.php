<?php

namespace App\Console\Commands;

use App\Services\SendByteEmailService;
use Illuminate\Console\Command;

class SendTestEmailCommand extends Command
{
    protected $signature = 'mail:send-test
        {to : Recipient email address}
        {--subject=Citadel People Hub — SendByte SMTP Test : Custom email subject}
        {--message= : Custom email body message}';

    protected $description = 'Send a test email through the configured SendByte Africa SMTP connection';

    public function handle(SendByteEmailService $emailService): int
    {
        $to = (string) $this->argument('to');
        $subject = (string) $this->option('subject');
        $status = $emailService->status();

        $this->line("Provider:   {$status['provider']} ({$status['mode']})");
        $this->line("SMTP Host:  {$status['host']}:{$status['port']} ({$status['encryption']})");
        $this->line("From:       {$status['fromName']} <{$status['fromAddress']}>");
        $this->line("API Key:    ".($status['keyConfigured'] ? 'configured' : 'MISSING'));

        $message = (string) ($this->option('message') ?: sprintf(
            "This test message confirms Citadel People Hub can deliver email via %s:%d (%s).\nTimestamp: %s",
            $status['host'],
            $status['port'],
            $status['encryption'],
            now()->toDateTimeString()
        ));

        $result = $emailService->sendTransactionalNotification(
            to: $to,
            subject: $subject,
            message: $message,
        );

        if ($result['sent']) {
            $this->info("OK: Email accepted by {$result['provider']} for {$to}.");

            return self::SUCCESS;
        }

        $this->error("FAILED ({$result['error_category']}"
            .($result['smtp_code'] ? " / SMTP {$result['smtp_code']}" : '')
            ."): {$result['error']}");

        return self::FAILURE;
    }
}
