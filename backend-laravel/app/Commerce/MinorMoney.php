<?php

namespace App\Commerce;

use InvalidArgumentException;

final class MinorMoney
{
    public const MAX_POLICY_MINOR = '9007199254740991';

    public const MAX_TOTAL_MINOR = '999999999999999999999999';

    private const DECIMAL_INT_PATTERN = '/\A(?:0|[1-9][0-9]{0,23})\z/';

    public static function normalize(mixed $value, string $max = self::MAX_TOTAL_MINOR): string
    {
        if (is_int($value)) {
            if ($value < 0) {
                throw new InvalidArgumentException('Monetary value must be nonnegative.');
            }
            $text = (string) $value;
        } elseif (is_string($value)) {
            $text = $value;
        } else {
            throw new InvalidArgumentException('Monetary value must be an integer or base-10 integer string.');
        }

        if (preg_match(self::DECIMAL_INT_PATTERN, $text) !== 1) {
            throw new InvalidArgumentException('Invalid minor-unit monetary value.');
        }
        if (self::compare($text, $max) > 0) {
            throw new InvalidArgumentException('Monetary value exceeds supported bound.');
        }

        return $text;
    }

    public static function isValid(mixed $value, string $max = self::MAX_TOTAL_MINOR): bool
    {
        try {
            self::normalize($value, $max);

            return true;
        } catch (InvalidArgumentException) {
            return false;
        }
    }

    public static function compare(string $left, string $right): int
    {
        self::assertDecimal($left);
        self::assertDecimal($right);

        return bccomp($left, $right, 0);
    }

    public static function add(string $left, string $right, string $max = self::MAX_TOTAL_MINOR): string
    {
        self::assertDecimal($left);
        self::assertDecimal($right);
        $sum = bcadd($left, $right, 0);
        if (bccomp($sum, $max, 0) > 0) {
            throw new InvalidArgumentException('Monetary overflow.');
        }

        return $sum;
    }

    public static function subtract(string $left, string $right): string
    {
        self::assertDecimal($left);
        self::assertDecimal($right);
        if (bccomp($left, $right, 0) < 0) {
            throw new InvalidArgumentException('Monetary result cannot be negative.');
        }

        return bcsub($left, $right, 0);
    }

    public static function multiplyQuantity(string $unitMinor, int $quantity, string $max = self::MAX_TOTAL_MINOR): string
    {
        self::assertDecimal($unitMinor);
        if ($quantity < 0) {
            throw new InvalidArgumentException('Quantity cannot be negative.');
        }
        $product = bcmul($unitMinor, (string) $quantity, 0);
        if (bccomp($product, $max, 0) > 0) {
            throw new InvalidArgumentException('Monetary overflow.');
        }

        return $product;
    }

    /** @return array{amount_minor: string, currency: string} */
    public static function payload(string $amountMinor, string $currency): array
    {
        return [
            'amount_minor' => self::normalize($amountMinor),
            'currency' => $currency,
        ];
    }

    /** Format paise as INR display text using integer string operations only (zero floats). */
    public static function formatInrDisplay(string $paise): string
    {
        $normalized = self::normalize($paise);
        $len = strlen($normalized);
        if ($len <= 2) {
            $rupees = '0';
            $fraction = str_pad($normalized, 2, '0', STR_PAD_LEFT);
        } else {
            $rupees = substr($normalized, 0, -2);
            $fraction = substr($normalized, -2);
        }

        $grouped = self::indianGrouping($rupees);

        return $fraction === '00' ? '₹'.$grouped : '₹'.$grouped.'.'.$fraction;
    }

    private static function indianGrouping(string $digits): string
    {
        if (strlen($digits) <= 3) {
            return $digits;
        }
        $lastThree = substr($digits, -3);
        $rest = substr($digits, 0, -3);
        $chunks = [];
        while (strlen($rest) > 2) {
            $chunks[] = substr($rest, -2);
            $rest = substr($rest, 0, -2);
        }
        if ($rest !== '') {
            $chunks[] = $rest;
        }

        return implode(',', array_reverse($chunks)).','.$lastThree;
    }

    private static function assertDecimal(string $value): void
    {
        if (preg_match(self::DECIMAL_INT_PATTERN, $value) !== 1) {
            throw new InvalidArgumentException('Invalid minor-unit monetary value.');
        }
    }
}
