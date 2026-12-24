<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Exceptions;

use InvalidArgumentException;

final class PayrollValidationException extends InvalidArgumentException
{
    /**
     * @param  array<string, list<string>>  $errors
     */
    public function __construct(
        public readonly array $errors,
        string $message = 'Payroll input validation failed.',
    ) {
        $flat = [];
        foreach ($errors as $field => $messages) {
            foreach ($messages as $msg) {
                $flat[] = "{$field}: {$msg}";
            }
        }

        parent::__construct($message . ($flat !== [] ? ' ' . implode('; ', $flat) : ''));
    }
}
