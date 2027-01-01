<?php

namespace App\Customer\Account;

use App\Customer\AuthProblem;
use JsonException;
use Normalizer;
use SensitiveParameter;

final class AccountInput
{
    private const STATES = [
        'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
        'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra',
        'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim',
        'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
        'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu',
        'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
    ];

    private const TEXT_LIMITS = [
        'recipient_name' => 100, 'house_number' => 120, 'street' => 160, 'locality' => 120,
        'landmark' => 120, 'city' => 100, 'state' => 40,
    ];

    public static function profile(#[SensitiveParameter] string $body): array
    {
        $fields = self::fields($body, ['first_name', 'last_name']);

        return array_map(static fn ($value) => self::text($value, 80, nullable: true), $fields);
    }

    public static function address(#[SensitiveParameter] string $body, bool $create): array
    {
        $allowed = [...array_keys(self::TEXT_LIMITS), 'mobile', 'pin_code', 'country_code'];
        $fields = self::fields($body, $create ? [...$allowed, 'is_default'] : $allowed);
        if ($create && array_diff(array_diff($allowed, ['landmark']), array_keys($fields)) !== []) {
            throw AuthProblem::invalid();
        }
        foreach ($fields as $field => $value) {
            $fields[$field] = match ($field) {
                'mobile' => self::mobile($value),
                'pin_code' => self::matching($value, '/\A[1-9][0-9]{5}\z/', 6),
                'country_code' => self::matching($value, '/\AIN\z/', 2),
                'is_default' => is_bool($value) ? $value : throw AuthProblem::invalid(),
                default => self::text($value, self::TEXT_LIMITS[$field], nullable: $field === 'landmark'),
            };
        }
        if (isset($fields['state']) && ! in_array($fields['state'], self::STATES, true)) {
            throw AuthProblem::invalid();
        }

        return $fields;
    }

    private static function mobile(#[SensitiveParameter] mixed $value): string
    {
        $number = self::matching($value, '/\A(?:\+91)?[6-9][0-9]{9}\z/', 13);

        return strlen($number) === 10 ? '+91'.$number : $number;
    }

    private static function matching(#[SensitiveParameter] mixed $value, string $pattern, int $limit): string
    {
        $clean = self::text($value, $limit, nullable: false);
        if (! preg_match($pattern, $clean)) {
            throw AuthProblem::invalid();
        }

        return $clean;
    }

    private static function fields(#[SensitiveParameter] string $body, array $allowed): array
    {
        try {
            $object = json_decode($body, false, 5, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw AuthProblem::invalid();
        }
        if (! is_object($object) || ! ($fields = get_object_vars($object))
            || array_diff(array_keys($fields), $allowed) !== []) {
            throw AuthProblem::invalid();
        }

        return $fields;
    }

    private static function text(#[SensitiveParameter] mixed $value, int $limit, bool $nullable): ?string
    {
        if ($value === null && $nullable) {
            return null;
        }
        // Preserve Indic joiners but reject control, line-break and other format characters.
        if (! is_string($value) || preg_match('/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?![\x{200C}\x{200D}])\p{Cf}/u', $value) !== 0) {
            throw AuthProblem::invalid();
        }
        $normalized = Normalizer::normalize($value, Normalizer::FORM_C);
        $clean = $normalized === false ? null : preg_replace('/\A\p{Zs}+|\p{Zs}+\z/u', '', $normalized);
        if ($clean === null || mb_strlen($clean, 'UTF-8') > $limit || ($clean === '' && ! $nullable)) {
            throw AuthProblem::invalid();
        }

        return $clean === '' ? null : $clean;
    }
}
