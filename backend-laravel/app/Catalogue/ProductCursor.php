<?php

namespace App\Catalogue;

use Illuminate\Database\Query\Builder;
use JsonException;

final class ProductCursor
{
    private readonly array $scope;

    private readonly array $columns;

    public function __construct(string $mall, array $filters)
    {
        // Alphabetical key order matches the reference's compact, sorted JSON.
        $this->scope = [
            'category' => $filters['category'],
            'in_stock' => $filters['in_stock'],
            'mall' => $mall,
            'q' => $filters['q'],
            'sort' => $filters['sort'],
            'store' => $filters['store'],
            'v' => 1,
        ];
        $this->columns = match ($filters['sort']) {
            'product_code_asc' => ['product_code' => 64, 'store_slug' => 100],
            'name_asc' => ['product_name' => 200, 'store_slug' => 100, 'product_code' => 64],
            'price_asc', 'price_desc' => ['price_minor' => null, 'store_slug' => 100, 'product_code' => 64],
        };
    }

    public function apply(Builder $query, ?string $token): void
    {
        $descending = $this->scope['sort'] === 'price_desc';
        foreach (array_keys($this->columns) as $column) {
            $query->orderBy($column, $descending && $column === 'price_minor' ? 'desc' : 'asc');
        }
        if ($token === null) {
            return;
        }

        $key = $this->decode($token);
        if ($descending) {
            $query->whereRaw('(price_minor < ? OR (price_minor = ? AND (store_slug, product_code) > (?, ?)))',
                [$key[0], ...$key]);

            return;
        }

        $tuple = implode(', ', array_keys($this->columns));
        $params = implode(', ', array_fill(0, count($key), '?'));
        $query->whereRaw("($tuple) > ($params)", $key);
    }

    public function encode(object $last): string
    {
        $key = [];
        foreach ($this->columns as $field => $maxLength) {
            $key[] = $maxLength === null ? (int) $last->$field : $last->$field;
        }
        $payload = $this->scope + ['k' => $key];
        ksort($payload);
        $json = json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);

        return self::base64url(str_replace("\x7f", '\u007f', $json));
    }

    private static function base64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private function decode(string $token): array
    {
        $invalid = new CatalogueProblem('invalid_cursor', 'Invalid or incompatible pagination cursor.');
        $bytes = base64_decode(strtr($token, '-_', '+/'), true);
        if ($bytes === false || self::base64url($bytes) !== $token) {
            throw $invalid;
        }
        try {
            $payload = json_decode($bytes, false, 16, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw $invalid;
        }

        if (! is_object($payload) || ! is_array($payload->k ?? null) || count($payload->k) !== count($this->columns)) {
            throw $invalid;
        }
        $key = $payload->k;
        unset($payload->k);
        $scope = (array) $payload + ['v' => 1, 'category' => null, 'store' => null, 'in_stock' => null, 'q' => null];
        ksort($scope);
        if ($scope !== $this->scope) {
            throw $invalid;
        }
        foreach (array_values($this->columns) as $i => $maxLength) {
            $value = $key[$i];
            if ($maxLength === null) {
                if (! is_int($value) || $value < 0 || $value > 9007199254740991) {
                    throw $invalid;
                }
            } elseif (! is_string($value) || $value === '' || mb_strlen($value) > $maxLength || str_contains($value, "\0")) {
                throw $invalid;
            }
        }

        return $key;
    }
}
