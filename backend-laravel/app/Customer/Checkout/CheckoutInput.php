<?php

namespace App\Customer\Checkout;

use App\Customer\AuthProblem;
use App\Customer\Shopping\ShoppingInput;
use Illuminate\Http\Request;
use JsonException;
use SensitiveParameter;

final class CheckoutInput
{
    public const MAX_ORDERS_PAGE_SIZE = 30;

    public const DEFAULT_ORDERS_PAGE_SIZE = 20;

    public const ALLOWED_DELIVERY_METHODS = ['standard', 'express'];

    public const ALLOWED_PAYMENT_METHODS = ['cod', 'online_simulated'];

    public const ALLOWED_CANCEL_REASONS = [
        'customer_requested',
        'changed_mind',
        'ordered_by_mistake',
        'delivery_delay',
        'other',
    ];

    public const INDIAN_PIN_PATTERN = '/\A[1-9][0-9]{5}\z/';

    /** @return array{expected_revision: int, address_id: string} */
    public static function deliveryOptions(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['expected_revision', 'address_id'], allowEmpty: false);
        self::requireKeys($fields, ['expected_revision', 'address_id']);

        return [
            'expected_revision' => self::requireRevision($fields['expected_revision']),
            'address_id' => self::requireUuid($fields['address_id']),
        ];
    }

    /** @return array{expected_revision: int, address_id: string, delivery_method: string, payment_method: string} */
    public static function preview(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['expected_revision', 'address_id', 'delivery_method', 'payment_method'], allowEmpty: false);
        self::requireKeys($fields, ['expected_revision', 'address_id', 'delivery_method', 'payment_method']);

        $delivery = $fields['delivery_method'];
        if (! is_string($delivery) || ! in_array($delivery, self::ALLOWED_DELIVERY_METHODS, true)) {
            throw AuthProblem::invalid();
        }
        $payment = $fields['payment_method'];
        if (! is_string($payment) || ! in_array($payment, self::ALLOWED_PAYMENT_METHODS, true)) {
            throw AuthProblem::invalid();
        }

        return [
            'expected_revision' => self::requireRevision($fields['expected_revision']),
            'address_id' => self::requireUuid($fields['address_id']),
            'delivery_method' => $delivery,
            'payment_method' => $payment,
        ];
    }

    /** @return array{quote_id: string, placement_key: string, expected_revision: int, digest: string} */
    public static function placeOrder(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['quote_id', 'placement_key', 'expected_revision'], allowEmpty: false);
        self::requireKeys($fields, ['quote_id', 'placement_key', 'expected_revision']);

        $quoteId = self::requireUuid($fields['quote_id']);
        $placementKey = self::requireUuid($fields['placement_key']);
        $expectedRevision = self::requireRevision($fields['expected_revision']);

        $canonical = [
            'expected_revision' => $expectedRevision,
            'quote_id' => $quoteId,
        ];

        return [
            'quote_id' => $quoteId,
            'placement_key' => $placementKey,
            'expected_revision' => $expectedRevision,
            'digest' => hash('sha256', json_encode($canonical, JSON_THROW_ON_ERROR), true),
        ];
    }

    /** @return array{reason_code: string} */
    public static function cancelOrder(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['reason_code'], allowEmpty: true);
        if (! array_key_exists('reason_code', $fields)) {
            return ['reason_code' => 'customer_requested'];
        }
        $reason = $fields['reason_code'];
        if (! is_string($reason) || ! in_array($reason, self::ALLOWED_CANCEL_REASONS, true)) {
            throw AuthProblem::invalid();
        }

        return ['reason_code' => $reason];
    }

    /** @return array{limit: int, cursor: ?string} */
    public static function listOrdersQuery(Request $request): array
    {
        $raw = $request->server->get('QUERY_STRING', '');
        if (! is_string($raw)) {
            throw AuthProblem::invalid();
        }
        if ($raw === '') {
            return ['limit' => self::DEFAULT_ORDERS_PAGE_SIZE, 'cursor' => null];
        }
        $seen = [];
        $limit = self::DEFAULT_ORDERS_PAGE_SIZE;
        $cursor = null;
        foreach (explode('&', $raw) as $part) {
            if ($part === '' || ! str_contains($part, '=')) {
                throw AuthProblem::invalid();
            }
            [$rawKey, $rawVal] = explode('=', $part, 2);
            $key = rawurldecode($rawKey);
            $val = rawurldecode($rawVal);
            if (! in_array($key, ['limit', 'cursor'], true) || isset($seen[$key])) {
                throw AuthProblem::invalid();
            }
            $seen[$key] = true;
            if ($key === 'limit') {
                if (preg_match('/\A[1-9][0-9]{0,1}\z/', $val) !== 1) {
                    throw AuthProblem::invalid();
                }
                $parsed = (int) $val;
                if ($parsed < 1 || $parsed > self::MAX_ORDERS_PAGE_SIZE) {
                    throw AuthProblem::invalid();
                }
                $limit = $parsed;
            } else {
                if ($val === '' || strlen($val) > 256) {
                    throw AuthProblem::invalid();
                }
                $cursor = $val;
            }
        }

        return ['limit' => $limit, 'cursor' => $cursor];
    }

    public static function isValidIndianPin(string $pin): bool
    {
        return preg_match(self::INDIAN_PIN_PATTERN, $pin) === 1;
    }

    public static function orderId(string $id): string
    {
        return ShoppingInput::uuid($id) ?? throw new AuthProblem(404, 'resource_not_found');
    }

    /** @return array<string, mixed> */
    private static function objectFields(#[SensitiveParameter] string $body, array $allowed, bool $allowEmpty): array
    {
        try {
            $object = json_decode($body, false, 6, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw AuthProblem::invalid();
        }
        if (! is_object($object)) {
            throw AuthProblem::invalid();
        }
        $fields = get_object_vars($object);
        if ((! $allowEmpty && ! $fields) || array_diff(array_keys($fields), $allowed) !== []) {
            throw AuthProblem::invalid();
        }

        return $fields;
    }

    private static function requireKeys(array $fields, array $required): void
    {
        foreach ($required as $key) {
            if (! array_key_exists($key, $fields)) {
                throw AuthProblem::invalid();
            }
        }
    }

    private static function requireUuid(mixed $value): string
    {
        $normalized = is_string($value) ? ShoppingInput::uuid($value) : null;

        return $normalized ?? throw AuthProblem::invalid();
    }

    private static function requireRevision(mixed $value): int
    {
        if (! is_int($value) || $value < 0 || $value > ShoppingInput::MAX_SAFE_INT) {
            throw AuthProblem::invalid();
        }

        return $value;
    }
}
