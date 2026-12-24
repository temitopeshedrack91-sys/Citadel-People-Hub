<?php

declare(strict_types=1);

namespace App\Domain\Payroll\ValueObjects;

enum RoundingMode: string
{
    case HalfUp = 'half_up';
    case HalfEven = 'half_even';
    case Floor = 'floor';
    case Ceil = 'ceil';
}
