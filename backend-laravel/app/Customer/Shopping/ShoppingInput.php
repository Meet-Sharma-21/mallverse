<?php

namespace App\Customer\Shopping;

use App\Customer\AuthProblem;
use Illuminate\Http\Request;
use JsonException;
use SensitiveParameter;

final class ShoppingInput
{
    public const MAX_BAG_ITEMS = 50;

    public const MAX_ITEM_QUANTITY = 20;

    public const MAX_WISHLIST_ITEMS = 100;

    public const MAX_SAFE_INT = 9_007_199_254_740_991;

    private const UUID_PATTERN = '/\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/i';

    public static function uuid(string $value): ?string
    {
        return preg_match(self::UUID_PATTERN, $value) === 1 ? strtolower($value) : null;
    }

    /**
     * @return array{listing_id: string, operation_key: string, expected_revision: int, quantity: int, expected_unit_price: ?array, hash: string}
     */
    public static function bagAdd(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['listing_id', 'operation_key', 'expected_revision', 'quantity', 'expected_unit_price']);
        foreach (['listing_id', 'operation_key', 'expected_revision'] as $required) {
            if (! array_key_exists($required, $fields)) {
                throw AuthProblem::invalid();
            }
        }
        $listingId = self::requireUuid($fields['listing_id']);
        $operationKey = self::requireUuid($fields['operation_key']);
        $expectedRevision = self::requireRevision($fields['expected_revision']);
        $quantity = array_key_exists('quantity', $fields) ? self::requireQuantity($fields['quantity']) : 1;
        $expectedPrice = self::expectedPrice($fields);

        $canonical = [
            'listing_id' => $listingId,
            'quantity' => $quantity,
            'expected_revision' => $expectedRevision,
            'expected_unit_price' => $expectedPrice,
        ];

        return $canonical + [
            'operation_key' => $operationKey,
            'hash' => self::hashCanonical(['kind' => 'bag_add'] + $canonical),
        ];
    }

    /**
     * @return array{quantity: int, expected_revision: int, expected_unit_price: ?array}
     */
    public static function bagUpdate(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['quantity', 'expected_revision', 'expected_unit_price']);
        if (! array_key_exists('quantity', $fields) || ! array_key_exists('expected_revision', $fields)) {
            throw AuthProblem::invalid();
        }

        return [
            'quantity' => self::requireQuantity($fields['quantity']),
            'expected_revision' => self::requireRevision($fields['expected_revision']),
            'expected_unit_price' => self::expectedPrice($fields),
        ];
    }

    public static function wishlistAdd(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['listing_id', 'expected_revision']);
        if (! array_key_exists('listing_id', $fields) || ! array_key_exists('expected_revision', $fields)) {
            throw AuthProblem::invalid();
        }

        return [
            'listing_id' => self::requireUuid($fields['listing_id']),
            'expected_revision' => self::requireRevision($fields['expected_revision']),
        ];
    }

    /**
     * @return array{listing_id: string, operation_key: string, expected_revision: int, hash: string}
     */
    public static function wishlistMove(string $listingId, #[SensitiveParameter] string $body): array
    {
        $normalizedListing = self::uuid($listingId) ?? throw new AuthProblem(404, 'wishlist_item_not_found');
        $fields = self::objectFields($body, ['operation_key', 'expected_revision']);
        if (! array_key_exists('operation_key', $fields) || ! array_key_exists('expected_revision', $fields)) {
            throw AuthProblem::invalid();
        }
        $operationKey = self::requireUuid($fields['operation_key']);
        $expectedRevision = self::requireRevision($fields['expected_revision']);

        return [
            'listing_id' => $normalizedListing,
            'operation_key' => $operationKey,
            'expected_revision' => $expectedRevision,
            'hash' => self::hashCanonical([
                'kind' => 'wishlist_move',
                'listing_id' => $normalizedListing,
                'expected_revision' => $expectedRevision,
            ]),
        ];
    }

    /**
     * @return array{merge_id: string, merge_context: string, expected_revision: int, bag: list<array{listing_id: string, quantity: int}>, wishlist: list<string>, hash: string}
     */
    public static function merge(#[SensitiveParameter] string $body): array
    {
        $fields = self::objectFields($body, ['merge_id', 'merge_context', 'expected_revision', 'bag', 'wishlist']);
        foreach (['merge_id', 'merge_context', 'expected_revision', 'bag', 'wishlist'] as $required) {
            if (! array_key_exists($required, $fields)) {
                throw AuthProblem::invalid();
            }
        }
        $mergeId = self::requireUuid($fields['merge_id']);
        $context = $fields['merge_context'];
        if (! is_string($context) || preg_match('/\A[a-f0-9]{64}\z/', $context) !== 1) {
            throw AuthProblem::invalid();
        }
        $revision = self::requireRevision($fields['expected_revision']);
        if (! is_array($fields['bag']) || ! is_array($fields['wishlist'])) {
            throw AuthProblem::invalid();
        }
        if (count($fields['bag']) > self::MAX_BAG_ITEMS || count($fields['wishlist']) > self::MAX_WISHLIST_ITEMS) {
            throw AuthProblem::invalid();
        }
        if ($fields['bag'] === [] && $fields['wishlist'] === []) {
            throw AuthProblem::invalid();
        }

        $bag = [];
        $seenBag = [];
        foreach ($fields['bag'] as $entry) {
            if (! is_object($entry)) {
                throw AuthProblem::invalid();
            }
            $vars = get_object_vars($entry);
            if (array_diff(array_keys($vars), ['listing_id', 'quantity']) !== []
                || ! array_key_exists('listing_id', $vars) || ! array_key_exists('quantity', $vars)) {
                throw AuthProblem::invalid();
            }
            $id = self::requireUuid($vars['listing_id']);
            if (isset($seenBag[$id])) {
                throw AuthProblem::invalid();
            }
            $seenBag[$id] = true;
            $bag[] = ['listing_id' => $id, 'quantity' => self::requireQuantity($vars['quantity'])];
        }
        usort($bag, static fn (array $a, array $b): int => strcmp($a['listing_id'], $b['listing_id']));

        $wishlist = [];
        $seenWishlist = [];
        foreach ($fields['wishlist'] as $entry) {
            $id = self::requireUuid($entry);
            if (isset($seenWishlist[$id])) {
                throw AuthProblem::invalid();
            }
            $seenWishlist[$id] = true;
            $wishlist[] = $id;
        }
        sort($wishlist, SORT_STRING);

        return [
            'merge_id' => $mergeId,
            'merge_context' => $context,
            'expected_revision' => $revision,
            'bag' => $bag,
            'wishlist' => $wishlist,
            'hash' => self::hashCanonical([
                'kind' => 'guest_merge',
                'merge_id' => $mergeId,
                'expected_revision' => $revision,
                'bag' => $bag,
                'wishlist' => $wishlist,
            ]),
        ];
    }

    public static function expectedRevisionQuery(Request $request): int
    {
        $raw = $request->server->get('QUERY_STRING', '');
        if (! is_string($raw) || preg_match('/\Aexpected_revision=(0|[1-9][0-9]{0,15})\z/', $raw, $match) !== 1) {
            throw AuthProblem::invalid();
        }
        $value = (int) $match[1];
        if ((string) $value !== $match[1] || $value > self::MAX_SAFE_INT) {
            throw AuthProblem::invalid();
        }

        return $value;
    }

    private static function objectFields(#[SensitiveParameter] string $body, array $allowed): array
    {
        try {
            $object = json_decode($body, false, 8, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw AuthProblem::invalid();
        }
        if (! is_object($object)) {
            throw AuthProblem::invalid();
        }
        $fields = get_object_vars($object);
        if (! $fields || array_diff(array_keys($fields), $allowed) !== []) {
            throw AuthProblem::invalid();
        }

        return $fields;
    }

    private static function requireUuid(mixed $value): string
    {
        $normalized = is_string($value) ? self::uuid($value) : null;

        return $normalized ?? throw AuthProblem::invalid();
    }

    private static function requireQuantity(mixed $value): int
    {
        if (! is_int($value) || $value < 1 || $value > self::MAX_ITEM_QUANTITY) {
            throw AuthProblem::invalid();
        }

        return $value;
    }

    private static function requireRevision(mixed $value): int
    {
        if (! is_int($value) || $value < 0 || $value > self::MAX_SAFE_INT) {
            throw AuthProblem::invalid();
        }

        return $value;
    }

    /** @return ?array{amount_minor: int, currency: string} */
    private static function expectedPrice(array $fields): ?array
    {
        if (! array_key_exists('expected_unit_price', $fields)) {
            return null;
        }
        $price = $fields['expected_unit_price'];
        if (! is_object($price) || count(get_object_vars($price)) !== 2
            || ! is_int($price->amount_minor ?? null) || $price->amount_minor < 0 || $price->amount_minor > self::MAX_SAFE_INT
            || ! is_string($price->currency ?? null) || preg_match('/\A[A-Z]{3}\z/', $price->currency) !== 1) {
            throw AuthProblem::invalid();
        }

        return ['amount_minor' => $price->amount_minor, 'currency' => $price->currency];
    }

    private static function hashCanonical(array $canonical): string
    {
        return hash('sha256', json_encode($canonical, JSON_THROW_ON_ERROR), true);
    }
}
