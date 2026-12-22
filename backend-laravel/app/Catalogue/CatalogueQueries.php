<?php

namespace App\Catalogue;

use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

final class CatalogueQueries
{
    public function __construct(
        private readonly ConnectionInterface $db,
        private readonly CatalogueMedia $media,
    ) {}

    public function malls(): array
    {
        $malls = $this->db->table('mallverse.malls')
            ->where('status', 'active')->orderBy('slug')
            ->get(['slug', 'name', 'status', 'currency', 'timezone']);

        return ['items' => $malls->all()];
    }

    private function mall(string $slug): object
    {
        return $this->db->table('mallverse.malls')
            ->where('slug', $slug)->where('status', 'active')
            ->first(['id', 'currency']) ?? throw CatalogueProblem::missing('mall');
    }

    public function floors(string $slug): array
    {
        $mall = $this->mall($slug);
        $rows = $this->db->table('mallverse.floors as f')
            ->leftJoin('mallverse.stores as s', 's.floor_id', 'f.id')
            ->where('f.mall_id', $mall->id)
            ->groupBy('f.id', 'f.code', 'f.ordinal', 'f.name')
            ->orderBy('f.ordinal')->orderBy('f.code')
            ->select('f.code', 'f.ordinal', 'f.name')
            ->selectRaw("count(*) FILTER (WHERE s.status = 'active') AS active_store_count")
            ->selectRaw("count(*) FILTER (WHERE s.status = 'planned') AS planned_store_count")
            ->get();

        return ['mall_slug' => $slug, 'items' => $rows->all()];
    }

    public function stores(string $slug, ?string $floor, ?string $status): array
    {
        $mall = $this->mall($slug);
        $counts = $this->offers($mall)
            ->groupBy('l.store_id')
            ->selectRaw('l.store_id, count(distinct p.id) as products');
        $query = $this->db->table('mallverse.stores as s')
            ->join('mallverse.floors as f', 's.floor_id', 'f.id')
            ->leftJoinSub($counts, 'counts', 'counts.store_id', 's.id')
            ->where('s.mall_id', $mall->id)
            ->whereIn('s.status', ['active', 'planned']);
        if ($floor !== null) {
            $query->where('f.code', $floor);
        }
        if ($status !== null) {
            $query->where('s.status', $status);
        }
        $rows = $query->orderBy('f.ordinal')->orderBy('s.slug')->get([
            's.slug', 's.name', 's.status', 'f.code', 'f.ordinal', 'f.name as floor_name', 'counts.products',
        ]);

        return ['mall_slug' => $slug, 'items' => $rows->map(fn ($row) => [
            'slug' => $row->slug,
            'name' => $row->name,
            'status' => $row->status,
            'floor' => ['code' => $row->code, 'ordinal' => (int) $row->ordinal, 'name' => $row->floor_name],
            'published_product_count' => (int) $row->products,
        ])->all()];
    }

    // UUID primary keys are global. Composite foreign keys also enforce same-mall relationships.
    private function offers(object $mall): Builder
    {
        return $this->db->table('mallverse.store_listings as l')
            ->join('mallverse.inventory as i', 'i.listing_id', 'l.id')
            ->join('mallverse.stores as s', 's.id', 'l.store_id')
            ->join('mallverse.product_variants as v', 'v.id', 'l.variant_id')
            ->join('mallverse.products as p', 'p.id', 'v.product_id')
            ->where('l.mall_id', $mall->id)->where('l.currency', $mall->currency)
            ->where('s.status', 'active')->where('l.status', 'published')
            ->where('v.status', 'published')->where('p.status', 'published');
    }

    private function productOffers(object $mall): Builder
    {
        return $this->offers($mall)
            ->join('mallverse.categories as c', 'c.id', 'p.category_id')
            ->join('mallverse.floors as f', 'f.id', 's.floor_id')
            ->select([
                'p.id as product_id', 'p.product_code', 'p.name as product_name', 'p.description',
                'c.slug as category_slug', 'c.name as category_name', 's.slug as store_slug',
                's.name as store_name', 'f.code as floor_code', 'v.id as variant_id', 'v.sku',
                'l.id as listing_id', 'l.price_minor', 'l.currency',
            ]);
    }

    public function products(string $slug, array $filters): array
    {
        $mall = $this->mall($slug);
        if ($filters['q'] === '') {
            throw CatalogueProblem::invalid('Search query must be 1 to 80 non-space characters.');
        }
        $ranked = $this->productOffers($mall)
            ->selectRaw('row_number() OVER (PARTITION BY s.id, p.id ORDER BY l.price_minor, v.sku, l.id) AS rank')
            ->selectRaw('sum(greatest(i.on_hand - i.reserved, 0)) OVER (PARTITION BY s.id, p.id) AS available_quantity')
            ->selectRaw('count(*) OVER (PARTITION BY s.id, p.id) AS variant_count');
        if ($filters['category'] !== null) {
            $ranked->where('c.slug', $filters['category']);
        }
        if ($filters['store'] !== null) {
            $ranked->where('s.slug', $filters['store']);
        }
        if ($filters['q'] !== null) {
            // PostgreSQL's default LIKE escape character is a backslash.
            $pattern = '%'.addcslashes($filters['q'], '\\%_').'%';
            $ranked->where(fn ($q) => $q->where('p.name', 'ilike', $pattern)
                ->orWhere('p.product_code', 'ilike', $pattern)
                ->orWhere('p.description', 'ilike', $pattern));
        }

        $query = $this->db->query()->fromSub($ranked, 'offers')->where('rank', 1);
        if ($filters['in_stock'] !== null) {
            $query->where('available_quantity', $filters['in_stock'] ? '>' : '=', 0);
        }
        $cursor = new ProductCursor($slug, $filters);
        $cursor->apply($query, $filters['cursor']);
        $limit = $filters['limit'];
        $rows = $query->limit($limit + 1)->get()->all();
        $more = count($rows) > $limit;
        if ($more) {
            array_pop($rows);
        }

        $media = $this->media->forOffers($mall->id, $rows);
        $items = [];
        foreach ($rows as $row) {
            $items[] = self::product($row) + [
                'store' => self::store($row),
                'listing_id' => $row->listing_id,
                'price' => self::price($row),
                'availability' => self::availability($row->available_quantity),
                'variant_count' => (int) $row->variant_count,
                'default_variant_sku' => $row->sku,
                'primary_media' => CatalogueMedia::primary($media[$row->product_id] ?? [], $row->variant_id),
            ];
        }

        return ['mall_slug' => $slug, 'items' => $items, 'pagination' => [
            'limit' => $limit,
            'has_more' => $more,
            'next_cursor' => $more ? $cursor->encode(end($rows)) : null,
        ]];
    }

    public function detail(string $slug, string $store, string $code, bool $variantsOnly): array
    {
        $mall = $this->mall($slug);
        $rows = $this->productOffers($mall)
            ->addSelect(['f.name as floor_name', 'v.label', 'v.attributes'])
            ->selectRaw('greatest(i.on_hand - i.reserved, 0) AS available_quantity')
            ->where('s.slug', $store)->where('p.product_code', $code)
            ->orderBy('v.sku')->get()->all();
        if (! $rows) {
            $active = $this->db->table('mallverse.stores')
                ->where('mall_id', $mall->id)->where('slug', $store)->where('status', 'active')->exists();
            throw CatalogueProblem::missing($active ? 'product' : 'store');
        }

        $first = $rows[0];
        $media = $this->media->forOffers($mall->id, $rows)[$first->product_id] ?? [];
        $variants = array_map(fn ($row) => [
            'listing_id' => $row->listing_id,
            'sku' => $row->sku,
            'label' => $row->label,
            'attributes' => json_decode($row->attributes, false, 512, JSON_THROW_ON_ERROR),
            'price' => self::price($row),
            'availability' => self::availability($row->available_quantity),
            'media' => CatalogueMedia::forVariant($media, $row->variant_id),
        ], $rows);

        if ($variantsOnly) {
            return ['mall_slug' => $slug, 'store_slug' => $store, 'product_code' => $code, 'items' => $variants];
        }

        return self::product($first) + [
            'mall_slug' => $slug,
            'store' => self::store($first) + ['floor_name' => $first->floor_name],
            'price' => ['amount_minor' => (int) min(array_column($rows, 'price_minor')), 'currency' => $first->currency],
            'availability' => self::availability(array_sum(array_column($rows, 'available_quantity'))),
            'media' => array_column($media, 'asset'),
            'variants' => $variants,
        ];
    }

    private static function product(object $row): array
    {
        return [
            'product_code' => $row->product_code,
            'name' => $row->product_name,
            'description' => $row->description,
            'category' => ['slug' => $row->category_slug, 'name' => $row->category_name],
        ];
    }

    private static function store(object $row): array
    {
        return ['slug' => $row->store_slug, 'name' => $row->store_name, 'floor_code' => $row->floor_code];
    }

    private static function price(object $row): array
    {
        return ['amount_minor' => (int) $row->price_minor, 'currency' => $row->currency];
    }

    private static function availability(int $quantity): array
    {
        return ['in_stock' => $quantity > 0, 'available_quantity' => $quantity];
    }
}
