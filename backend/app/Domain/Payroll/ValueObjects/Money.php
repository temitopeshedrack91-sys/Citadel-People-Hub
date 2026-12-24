<?php

declare(strict_types=1);

namespace App\Domain\Payroll\ValueObjects;

use InvalidArgumentException;

/**
 * Exact monetary value stored in integer minor units (e.g., kobo for NGN, cents for USD).
 * Uses bcmath for fractional multiplication and explicit rounding so payroll totals
 * never suffer from IEEE-754 floating-point drift.
 */
final readonly class Money
{
    private const INTERNAL_SCALE = 12;

    public function __construct(
        public int $minorUnits,
        public string $currency = 'NGN',
    ) {
        if (! preg_match('/^[A-Z]{3}$/', $currency)) {
            throw new InvalidArgumentException("Invalid ISO-4217 currency code: {$currency}");
        }
    }

    public static function zero(string $currency = 'NGN'): self
    {
        return new self(0, $currency);
    }

    public static function fromMajor(string|int|float $amount, string $currency = 'NGN', RoundingMode $mode = RoundingMode::HalfUp): self
    {
        $normalized = is_string($amount) ? trim($amount) : number_format((float) $amount, 8, '.', '');
        if (! preg_match('/^-?\d+(\.\d+)?$/', $normalized)) {
            throw new InvalidArgumentException("Invalid monetary amount: {$normalized}");
        }

        $scaled = bcmul($normalized, '100', self::INTERNAL_SCALE);

        return new self(self::roundDecimalStringToInt($scaled, $mode), $currency);
    }

    public function toMajorString(): string
    {
        $sign = $this->minorUnits < 0 ? '-' : '';
        $abs = abs($this->minorUnits);
        $whole = intdiv($abs, 100);
        $fraction = $abs % 100;

        return sprintf('%s%d.%02d', $sign, $whole, $fraction);
    }

    public function toMajorFloat(): float
    {
        return (float) $this->toMajorString();
    }

    public function add(self $other): self
    {
        $this->assertSameCurrency($other);

        return new self($this->minorUnits + $other->minorUnits, $this->currency);
    }

    public function subtract(self $other): self
    {
        $this->assertSameCurrency($other);

        return new self($this->minorUnits - $other->minorUnits, $this->currency);
    }

    public function negate(): self
    {
        return new self(-$this->minorUnits, $this->currency);
    }

    public function isNegative(): bool
    {
        return $this->minorUnits < 0;
    }

    public function isZero(): bool
    {
        return $this->minorUnits === 0;
    }

    public function isPositive(): bool
    {
        return $this->minorUnits > 0;
    }

    public function max(self $other): self
    {
        $this->assertSameCurrency($other);

        return $this->minorUnits >= $other->minorUnits ? $this : $other;
    }

    public function min(self $other): self
    {
        $this->assertSameCurrency($other);

        return $this->minorUnits <= $other->minorUnits ? $this : $other;
    }

    public function clampToZero(): self
    {
        return $this->minorUnits < 0 ? self::zero($this->currency) : $this;
    }

    /**
     * Multiply by a decimal factor (e.g., "0.08" for 8% or "0.5" for 50%) with explicit rounding.
     */
    public function multiply(string $factor, RoundingMode $mode = RoundingMode::HalfUp): self
    {
        if (! preg_match('/^-?\d+(\.\d+)?$/', $factor)) {
            throw new InvalidArgumentException("Invalid decimal factor: {$factor}");
        }

        $product = bcmul((string) $this->minorUnits, $factor, self::INTERNAL_SCALE);

        return new self(self::roundDecimalStringToInt($product, $mode), $this->currency);
    }

    /**
     * Multiply by a rational fraction numerator/denominator in a single step to avoid intermediate rounding loss.
     */
    public function multiplyRatio(int|string $numerator, int|string $denominator, RoundingMode $mode = RoundingMode::HalfUp): self
    {
        $numStr = (string) $numerator;
        $denStr = (string) $denominator;

        if (bccomp($denStr, '0', self::INTERNAL_SCALE) === 0) {
            throw new InvalidArgumentException('Division by zero in Money::multiplyRatio.');
        }

        $product = bcmul((string) $this->minorUnits, $numStr, self::INTERNAL_SCALE);
        $quotient = bcdiv($product, $denStr, self::INTERNAL_SCALE);

        return new self(self::roundDecimalStringToInt($quotient, $mode), $this->currency);
    }

    public function divide(int|string $divisor, RoundingMode $mode = RoundingMode::HalfUp): self
    {
        return $this->multiplyRatio(1, $divisor, $mode);
    }

    public function equals(self $other): bool
    {
        return $this->currency === $other->currency && $this->minorUnits === $other->minorUnits;
    }

    public function greaterThan(self $other): bool
    {
        $this->assertSameCurrency($other);

        return $this->minorUnits > $other->minorUnits;
    }

    public function lessThan(self $other): bool
    {
        $this->assertSameCurrency($other);

        return $this->minorUnits < $other->minorUnits;
    }

    private function assertSameCurrency(self $other): void
    {
        if ($this->currency !== $other->currency) {
            throw new InvalidArgumentException(
                "Currency mismatch: cannot combine {$this->currency} and {$other->currency}."
            );
        }
    }

    private static function roundDecimalStringToInt(string $value, RoundingMode $mode): int
    {
        $negative = str_starts_with($value, '-');
        $unsigned = $negative ? substr($value, 1) : $value;

        if (! str_contains($unsigned, '.')) {
            $intVal = (int) $unsigned;

            return $negative ? -$intVal : $intVal;
        }

        [$intPart, $fracPart] = explode('.', $unsigned, 2);
        $intVal = (int) $intPart;
        $fracTrimmed = rtrim($fracPart, '0');

        if ($fracTrimmed === '') {
            return $negative ? -$intVal : $intVal;
        }

        $firstDigit = (int) $fracTrimmed[0];
        $hasTrailingNonZero = strlen($fracTrimmed) > 1;

        $roundUpMagnitude = match ($mode) {
            RoundingMode::HalfUp => $firstDigit >= 5,
            RoundingMode::HalfEven => $firstDigit > 5
                || ($firstDigit === 5 && ($hasTrailingNonZero || ($intVal % 2 !== 0))),
            RoundingMode::Floor => $negative,
            RoundingMode::Ceil => ! $negative,
        };

        if ($roundUpMagnitude) {
            $intVal++;
        }

        return $negative ? -$intVal : $intVal;
    }
}
