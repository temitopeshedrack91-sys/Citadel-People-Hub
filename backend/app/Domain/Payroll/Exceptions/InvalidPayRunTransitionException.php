<?php

declare(strict_types=1);

namespace App\Domain\Payroll\Exceptions;

use RuntimeException;

final class InvalidPayRunTransitionException extends RuntimeException {}
