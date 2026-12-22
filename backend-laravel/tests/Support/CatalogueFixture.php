<?php

namespace Tests\Support;

use Illuminate\Database\PostgresConnection;
use PDO;

/**
 * Bind rows as statement-local relations using the real PostgreSQL composite types.
 * The guarded test role cannot insert catalogue data. No DDL or writes are needed.
 */
final class CatalogueFixture extends PostgresConnection
{
    public array $tables;

    public function __construct(PDO $pdo)
    {
        parent::__construct($pdo, 'mallverse_laravel_test');
        $this->tables = $this->rows();
    }

    public function select($query, $bindings = [], $useReadPdo = true): array
    {
        $relations = [];
        $values = [];
        foreach ($this->tables as $table => $rows) {
            $qualified = '"mallverse"."'.$table.'"';
            if (str_contains($query, $qualified)) {
                $query = str_replace($qualified, '"'.$table.'"', $query);
                $relations[] = "$table AS (SELECT * FROM jsonb_populate_recordset(NULL::$qualified, ?::jsonb))";
                $values[] = json_encode($rows, JSON_THROW_ON_ERROR);
            }
        }

        return parent::select('WITH '.implode(', ', $relations).' '.$query, [...$values, ...$bindings], $useReadPdo);
    }

    public static function id(int $number): string
    {
        return sprintf('00000000-0000-4000-8000-%012d', $number);
    }

    private function rows(): array
    {
        $mall = ['mall_id' => self::id(1)];
        $tables = [];
        foreach ([[1, 'arcade', 'active'], [2, 'other', 'active'], [3, 'closed', 'archived']] as [$id, $slug, $status]) {
            $tables['malls'][] = [
                'id' => self::id($id), 'slug' => $slug, 'name' => ucfirst($slug),
                'currency' => 'INR', 'status' => $status, 'timezone' => 'Asia/Kolkata',
            ];
        }
        foreach (['G', 'L1', 'L2'] as $ordinal => $code) {
            $tables['floors'][] = $mall + [
                'id' => self::id(10 + $ordinal), 'code' => $code, 'name' => "Level $ordinal", 'ordinal' => $ordinal,
            ];
        }
        foreach ([[20, 'alpha', 10, 'active'], [21, 'beta', 11, 'active'], [22, 'future', 10, 'planned'], [23, 'old', 10, 'archived']] as [$id, $slug, $floor, $status]) {
            $tables['stores'][] = $mall + [
                'id' => self::id($id), 'floor_id' => self::id($floor), 'slug' => $slug,
                'name' => ucfirst($slug), 'status' => $status,
            ];
        }
        $tables['categories'][] = $mall + ['id' => self::id(30), 'slug' => 'tech', 'name' => 'Tech'];
        foreach ([[40, 'A', 'Studio'], [41, 'B', 'Studio'], [42, 'C', 'Audio'], [43, 'D', 'Hidden']] as [$id, $code, $name]) {
            $tables['products'][] = $mall + [
                'id' => self::id($id), 'product_code' => $code, 'category_id' => self::id(30),
                'name' => $name, 'description' => $code === 'B' ? '100% Sound_Stage\\Ref' : null,
                'status' => $code === 'D' ? 'draft' : 'published',
            ];
        }
        foreach ([
            [50, 40, 'A-HIGH'], [51, 40, 'B-LOW'], [52, 40, 'C-TIE'], [53, 40, 'D-DRAFT'],
            [54, 40, 'E-HIDDEN'], [55, 40, 'F-NO-INVENTORY'], [56, 41, 'B'], [57, 42, 'C'], [58, 43, 'D'],
        ] as [$id, $product, $sku]) {
            $tables['product_variants'][] = $mall + [
                'id' => self::id($id), 'product_id' => self::id($product), 'sku' => $sku, 'label' => $sku,
                'attributes' => $id === 51 ? ['colour' => 'Ivory'] : (object) [],
                'status' => $id === 53 ? 'draft' : 'published',
            ];
        }
        // Listing, store, variant, minor units, on hand, reserved.
        foreach ([
            [60, 20, 50, 999, 9, 3], [61, 20, 51, 101, 2, 2], [62, 20, 52, 101, 6, 1],
            [63, 20, 53, 1, 80, 0], [64, 20, 54, 2, 80, 0], [65, 20, 55, 0, null, 0],
            [66, 20, 56, 0, 3, 3], [67, 20, 57, 9007199254740991, 1, 0], [68, 20, 58, 1, 1, 0],
            [69, 21, 50, 101, 0, 0], [70, 22, 50, 5, 4, 0], [71, 23, 50, 9, 3, 0],
        ] as [$id, $store, $variant, $price, $stock, $reserved]) {
            $tables['store_listings'][] = $mall + [
                'id' => self::id($id), 'store_id' => self::id($store), 'variant_id' => self::id($variant),
                'price_minor' => $price, 'currency' => 'INR', 'status' => $id === 64 ? 'draft' : 'published',
            ];
            if ($stock !== null) {
                $tables['inventory'][] = $mall + ['listing_id' => self::id($id), 'on_hand' => $stock, 'reserved' => $reserved];
            }
        }
        foreach ([
            [80, null, 'shared.png', 1], [81, 51, 'low.png', 1], [82, 50, 'high.png', 3],
            [83, 53, 'draft.png', 0], [84, 54, 'hidden.png', 0], [85, 55, 'unlisted.png', 0],
            [86, null, 'unlicensed.png', 0], [87, null, 'private.png', 0],
            [88, null, '__premium-preview/example.glb', 0],
        ] as [$id, $variant, $key, $order]) {
            $tables['product_media'][] = $mall + [
                'id' => self::id($id), 'product_id' => self::id(40),
                'variant_id' => $variant === null ? null : self::id($variant),
                'kind' => 'image', 'asset_key' => $key, 'sort_order' => $order, 'alt_text' => null,
                'licence_ref' => $id === 86 ? null : 'fixture', 'publication_status' => $id === 87 ? 'draft' : 'published',
            ];
        }

        return $tables;
    }
}
