<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Address;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;
use Illuminate\Queue\SerializesModels;
use Symfony\Component\Mime\Email;

/**
 * Multipart (HTML + plain-text) transactional email dispatched via SendByte SMTP.
 */
class CitadelTransactionalMail extends Mailable
{
    use Queueable, SerializesModels;

    public function __construct(
        public readonly string $mailSubject,
        public readonly string $htmlBody,
        public readonly string $textBody,
        public readonly ?string $replyToAddress = null,
        public readonly ?string $fromAddressOverride = null,
        public readonly ?string $fromNameOverride = null,
    ) {}

    public function envelope(): Envelope
    {
        $fromAddress = $this->fromAddressOverride ?: (string) config('mail.from.address', 'noreply@africabroadcastingacademy.com');
        $fromName = $this->fromNameOverride ?: (string) config('mail.from.name', 'Citadel People Hub');

        $replyTo = $this->replyToAddress
            ? [new Address($this->replyToAddress)]
            : [];

        return new Envelope(
            from: new Address($fromAddress, $fromName),
            replyTo: $replyTo,
            subject: $this->mailSubject,
        );
    }

    public function content(): Content
    {
        return new Content(
            htmlString: $this->htmlBody,
        );
    }

    /**
     * Attach plain-text alternative part alongside HTML for optimal deliverability.
     */
    public function build(): self
    {
        return $this->withSymfonyMessage(function (Email $message): void {
            if ($this->textBody !== '') {
                $message->text($this->textBody);
            }
        });
    }
}
