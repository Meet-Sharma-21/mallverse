<?php

namespace App\Catalogue;

use Illuminate\Database\ConnectionInterface;

final class CatalogueMedia
{
    public function __construct(private readonly ConnectionInterface $db) {}

    // One query per page or detail. Only the selected variants and shared media are eligible.
    public function forOffers(string $mallId, array $offers): array
    {
        if (! $offers) {
            return [];
        }

        $products = array_unique(array_column($offers, 'product_id'));
        $variants = array_unique(array_column($offers, 'variant_id'));
        $rows = $this->db->table('mallverse.product_media')
            ->where('mall_id', $mallId)
            ->whereIn('product_id', $products)
            ->where(fn ($q) => $q->whereNull('variant_id')->orWhereIn('variant_id', $variants))
            ->where('publication_status', 'published')
            ->whereNotNull('licence_ref')
            ->orderBy('sort_order')->orderBy('id')
            ->get(['product_id', 'variant_id', 'kind', 'asset_key', 'licence_ref', 'alt_text', 'sort_order']);

        return self::groupAssets($rows);
    }

    /** Group ordered, published media rows after checking licences and public asset paths. */
    public static function groupAssets(iterable $rows): array
    {
        $media = [];
        foreach ($rows as $row) {
            if (trim($row->licence_ref) === '' || ! self::safeKey($row->asset_key)) {
                continue;
            }
            $media[$row->product_id][] = [
                'variant' => $row->variant_id,
                'asset' => [
                    'kind' => $row->kind,
                    'asset_key' => $row->asset_key,
                    'licence_ref' => $row->licence_ref,
                    'alt_text' => $row->alt_text,
                    'sort_order' => (int) $row->sort_order,
                ],
            ];
        }

        return $media;
    }

    private static function safeKey(string $key): bool
    {
        if ($key === '' || preg_match('/^\s|\s$|[?#]|%(?![a-f0-9]{2})/iu', $key)) {
            return false;
        }
        foreach (explode('/', $key) as $segment) {
            $decoded = rawurldecode($segment);
            if (! mb_check_encoding($decoded, 'UTF-8') || preg_match('~[/:\\\\\x00-\x1f\x7f]|%[a-f0-9]{2}~i', $decoded)
                || in_array(strtolower($decoded), ['', '.', '..', '__premium-preview', '.premium-preview'], true)
                || preg_match('/^premium-(smartphone|laptop|tablet|smartwatch|earbuds|television|monitor)([.-]|$)/i', $decoded)) {
                return false;
            }
        }

        return true;
    }

    public static function primary(array $media, string $variant): ?array
    {
        $shared = null;
        foreach ($media as $item) {
            $asset = $item['asset'];
            if ($shared !== null && $asset['sort_order'] > $shared['sort_order']) {
                break;
            }
            if ($item['variant'] === $variant) {
                return $asset;
            }
            if ($item['variant'] === null) {
                $shared ??= $asset;
            }
        }

        return $shared;
    }

    public static function forVariant(array $media, string $variant): array
    {
        $scoped = array_filter($media, fn ($item) => $item['variant'] === null || $item['variant'] === $variant);

        return array_column($scoped, 'asset');
    }
}
