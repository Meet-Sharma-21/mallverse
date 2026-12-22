<?php

namespace App\Catalogue;

use Illuminate\Http\Request;

final class CatalogueInput
{
    // Preserve empty values, whitespace and literal parameter names as FastAPI sees them.
    // The standard PHP input bag rewrites dots, spaces and bracketed parameter names.
    private static function query(Request $request): array
    {
        $fields = [];
        foreach (explode('&', $request->server->get('QUERY_STRING', '')) as $pair) {
            [$key, $value] = array_pad(explode('=', $pair, 2), 2, '');
            $fields[urldecode($key)] = urldecode($value);
        }

        return $fields;
    }

    public static function slug(string $value): string
    {
        if (strlen($value) > 100 || ! preg_match('/^[a-z0-9]+(?:-[a-z0-9]+)*$/D', $value)) {
            throw CatalogueProblem::invalid();
        }

        return $value;
    }

    public static function productCode(string $value): string
    {
        if (! preg_match('/^[A-Za-z0-9_-]{1,64}$/D', $value)) {
            throw CatalogueProblem::invalid();
        }

        return $value;
    }

    public static function stores(Request $request): array
    {
        $fields = self::query($request);
        $floor = $fields['floor'] ?? null;
        $status = $fields['status'] ?? null;
        if (($floor !== null && ! preg_match('/^[A-Za-z0-9_-]{1,32}$/D', $floor))
            || ! in_array($status, [null, 'active', 'planned'], true)) {
            throw CatalogueProblem::invalid();
        }

        return [$floor, $status];
    }

    public static function products(Request $request): array
    {
        $fields = self::query($request);
        $q = $fields['q'] ?? null;
        $sort = $fields['sort'] ?? 'product_code_asc';
        $cursor = $fields['cursor'] ?? null;
        if (($q !== null && ($q === '' || ! mb_check_encoding($q, 'UTF-8') || mb_strlen($q) > 80 || str_contains($q, "\0")))
            || ($cursor !== null && ($cursor === '' || mb_strlen($cursor) > 512))
            || ! in_array($sort, ['product_code_asc', 'name_asc', 'price_asc', 'price_desc'], true)) {
            throw CatalogueProblem::invalid();
        }

        $stock = isset($fields['in_stock']) ? match (strtolower($fields['in_stock'])) {
            'true', '1', 't', 'y', 'yes', 'on' => true,
            'false', '0', 'f', 'n', 'no', 'off' => false,
            default => throw CatalogueProblem::invalid(),
        } : null;

        // The reference accepts integer-valued strings such as 1.0 and 1_0.
        $rawLimit = trim($fields['limit'] ?? '24');
        if (! preg_match('/^\+?[0-9](?:_?[0-9])*(?:\.0+)?$/D', $rawLimit)) {
            throw CatalogueProblem::invalid();
        }
        $limit = (int) str_replace('_', '', explode('.', $rawLimit)[0]);
        if ($limit < 1 || $limit > 100) {
            throw CatalogueProblem::invalid();
        }

        return [
            'q' => $q === null ? null : preg_replace('/^[\s\x1c-\x1f]+|[\s\x1c-\x1f]+$/u', '', $q),
            'store' => isset($fields['store']) ? self::slug($fields['store']) : null,
            'category' => isset($fields['category']) ? self::slug($fields['category']) : null,
            'in_stock' => $stock,
            'sort' => $sort,
            'limit' => $limit,
            'cursor' => $cursor,
        ];
    }
}
