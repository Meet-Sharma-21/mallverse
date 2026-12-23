<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use PDOException;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\CatalogueFixture;
use Tests\TestCase;

final class CatalogueTest extends TestCase
{
    private const ROOT = '/api/v1/malls';

    private const MALL = self::ROOT.'/arcade';

    private const PRODUCTS = self::MALL.'/products';

    private const DETAIL = self::MALL.'/stores/alpha/products/';

    private function fixtures(): CatalogueFixture
    {
        $connection = new CatalogueFixture(DB::connection()->getPdo());
        $this->app->instance('db.connection', $connection);
        // This query wrapper shares the guarded PDO but is outside Laravel's connection manager.
        $this->beforeApplicationDestroyed(fn () => $connection->disconnect());

        return $connection;
    }

    private function problem(TestResponse $response, int $status, string $code): void
    {
        $id = $response->headers->get('X-Request-ID');
        $this->assertMatchesRegularExpression('/^[0-9a-f]{32}$/D', $id);
        $response->assertStatus($status)->assertHeader('Content-Type', 'application/problem+json')
            ->assertHeader('Cache-Control', 'no-cache, private')
            ->assertJsonPath('request_id', $id)->assertJsonPath('status', $status)
            ->assertJsonPath('code', $code)->assertJsonPath('type', 'urn:mallverse:problem:'.$code);
    }

    public function test_only_successful_catalogue_reads_allow_application_caching(): void
    {
        $this->fixtures();
        foreach ([
            self::ROOT, self::MALL.'/floors', self::MALL.'/stores',
            self::PRODUCTS, self::DETAIL.'A', self::DETAIL.'A/variants',
        ] as $path) {
            $this->get($path)->assertOk()
                ->assertHeaderMissing('Cache-Control')
                ->assertHeader('Vary', '*')
                ->assertHeader('Expires', 'Thu, 01 Jan 1970 00:00:00 GMT')
                ->assertHeaderMissing('Set-Cookie');
        }
    }

    public function test_empty_test_schema(): void
    {
        $this->get(self::ROOT)->assertOk()->assertExactJson(['items' => []]);
        $this->problem($this->get(self::PRODUCTS), 404, 'mall_not_found');
    }

    public function test_fixtures_are_local_to_the_query(): void
    {
        $this->fixtures();
        $this->get(self::ROOT)->assertOk()->assertJsonCount(2, 'items');
        $this->assertSame(0, DB::table('mallverse.malls')->count());
    }

    public function test_directory_visibility_counts_and_filters(): void
    {
        $this->fixtures();
        $malls = $this->get(self::ROOT)->assertOk()->assertHeader('Content-Type', 'application/json')->json('items');
        $this->assertSame(['arcade', 'other'], array_column($malls, 'slug'));
        $this->assertSame(['slug', 'name', 'status', 'currency', 'timezone'], array_keys($malls[0]));
        $floors = $this->get(self::MALL.'/floors')->assertOk()->assertJsonPath('mall_slug', 'arcade')->json('items');
        $this->assertSame(['G', 'L1', 'L2'], array_column($floors, 'code'));
        $this->assertSame([1, 1, 0], array_column($floors, 'active_store_count'));
        $this->assertSame([1, 0, 0], array_column($floors, 'planned_store_count'));
        $stores = $this->get(self::MALL.'/stores')->assertOk()->json('items');
        $this->assertSame(['alpha', 'future', 'beta'], array_column($stores, 'slug'));
        $this->assertSame([3, 0, 1], array_column($stores, 'published_product_count'));
        $this->assertSame(['code' => 'L1', 'ordinal' => 1, 'name' => 'Level 1'], $stores[2]['floor']);
        $this->get(self::MALL.'/stores?floor=G&status=planned')->assertOk()
            ->assertJsonCount(1, 'items')->assertJsonPath('items.0.slug', 'future');
        $this->get(self::MALL.'/stores?floor=other')->assertOk()->assertJsonPath('items', []);
        foreach (['floors', 'stores', 'products'] as $resource) {
            $this->get(self::ROOT.'/other/'.$resource)->assertOk()->assertJsonPath('items', []);
        }
    }

    public function test_representative_offer_uses_price_then_sku_and_aggregate_stock(): void
    {
        $this->fixtures();
        $response = $this->get(self::PRODUCTS)->assertOk()->assertJsonCount(4, 'items');
        $this->assertSame(['limit' => 24, 'has_more' => false, 'next_cursor' => null], $response->json('pagination'));
        [$alpha, $beta, $b, $c] = $response->json('items');
        $this->assertSame(CatalogueFixture::id(61), $alpha['listing_id']);
        $this->assertSame('B-LOW', $alpha['default_variant_sku']);
        $this->assertSame(3, $alpha['variant_count']);
        $this->assertSame(['amount_minor' => 101, 'currency' => 'INR'], $alpha['price']);
        $this->assertSame(['in_stock' => true, 'available_quantity' => 11], $alpha['availability']);
        $this->assertNull($alpha['description']);
        $this->assertSame('low.png', $alpha['primary_media']['asset_key']);
        $this->assertSame('shared.png', $beta['primary_media']['asset_key']);
        $this->assertSame(CatalogueFixture::id(69), $beta['listing_id']);
        $this->assertSame(['in_stock' => false, 'available_quantity' => 0], $beta['availability']);
        $this->assertNull($b['primary_media']);
        $this->assertSame(0, $b['price']['amount_minor']);
        $this->assertSame(9007199254740991, $c['price']['amount_minor']);
        $this->get(self::PRODUCTS.'?in_stock=yes&category=tech&store=alpha')
            ->assertOk()->assertJsonCount(2, 'items')->assertJsonPath('items.0.default_variant_sku', 'B-LOW');
        $this->get(self::PRODUCTS.'?in_stock=FALSE')->assertOk()->assertJsonCount(2, 'items');
        $this->get(self::PRODUCTS.'?store=future')->assertOk()->assertJsonPath('items', []);
        $this->get(self::PRODUCTS.'?category=unknown')->assertOk()->assertJsonPath('items', []);
    }

    public function test_detail_and_variants_preserve_media_scopes_attributes_and_inventory(): void
    {
        $this->fixtures();
        $detail = $this->get(self::DETAIL.'A')->assertOk()->assertJsonPath('store.floor_name', 'Level 0')
            ->assertJsonPath('description', null)->assertJsonPath('price.amount_minor', 101)
            ->assertJsonPath('availability.available_quantity', 11)->assertJsonMissingPath('product_id');
        $this->assertSame(['shared.png', 'low.png', 'high.png'], array_column($detail->json('media'), 'asset_key'));
        $this->assertNull($detail->json('media.0.alt_text'));
        $variants = $detail->json('variants');
        $this->assertSame(['A-HIGH', 'B-LOW', 'C-TIE'], array_column($variants, 'sku'));
        $this->assertSame(['shared.png', 'high.png'], array_column($variants[0]['media'], 'asset_key'));
        $this->assertSame(['shared.png', 'low.png'], array_column($variants[1]['media'], 'asset_key'));
        $this->assertSame(['shared.png'], array_column($variants[2]['media'], 'asset_key'));
        $this->assertSame(CatalogueFixture::id(61), $variants[1]['listing_id']);
        $this->assertSame([6, 0, 5], array_column(array_column($variants, 'availability'), 'available_quantity'));
        $this->assertFalse($variants[1]['availability']['in_stock']);
        $this->assertSame(['colour' => 'Ivory'], $variants[1]['attributes']);
        $this->assertIsObject(json_decode($detail->getContent())->variants[0]->attributes);
        $this->get(self::DETAIL.'A/variants')->assertOk()->assertExactJson([
            'mall_slug' => 'arcade', 'store_slug' => 'alpha', 'product_code' => 'A', 'items' => $variants,
        ]);
        $this->get(self::DETAIL.'B')->assertOk()->assertJsonPath('media', [])->assertJsonPath('variants.0.media', []);
        $this->get(self::DETAIL.'C')->assertOk()->assertJsonPath('price.amount_minor', 9007199254740991);
    }

    public function test_unsafe_media_is_excluded_from_every_public_projection(): void
    {
        $connection = $this->fixtures();
        $sample = $connection->tables['product_media'][0];
        $unsafe = [
            '__premium-preview/model.glb', 'models/%5f%5fPREMIUM-preview/image.webp', '.premium-preview/file',
            'models/premium-smartphone.glb', 'models/premium-tablet-studio.png', '%255f%255fpremium-preview/file',
            'file:///private/image.jpg', '/private/a.png', '../private.png', 'models/%2e%2e/a', 'models/%2fb',
            'a\\b', 'models/a?x=1', 'file#fragment', 'bad%XY', 'foo//bar', 'a%00b', 'a%5cb', 'https://example.com',
        ];
        foreach ($unsafe as $index => $key) {
            $connection->tables['product_media'][] = array_replace($sample, [
                'id' => CatalogueFixture::id(100 + $index), 'asset_key' => $key, 'sort_order' => 0,
            ]);
        }
        $this->get(self::PRODUCTS)->assertOk()->assertJsonPath('items.0.primary_media.asset_key', 'low.png');
        $this->get(self::DETAIL.'A')->assertOk()->assertJsonCount(3, 'media');
        $this->get(self::DETAIL.'A/variants')->assertOk()->assertJsonCount(2, 'items.0.media');
    }

    public static function sorts(): array
    {
        return [
            ['product_code_asc', ['alpha/A', 'beta/A', 'alpha/B', 'alpha/C']],
            ['name_asc', ['alpha/C', 'alpha/A', 'alpha/B', 'beta/A']],
            ['price_asc', ['alpha/B', 'alpha/A', 'beta/A', 'alpha/C']],
            ['price_desc', ['alpha/C', 'alpha/A', 'beta/A', 'alpha/B']],
        ];
    }

    #[DataProvider('sorts')]
    public function test_keyset_ties_across_stores_and_products(string $sort, array $expected): void
    {
        $this->fixtures();
        $url = self::PRODUCTS.'?limit=1&sort='.$sort;
        $cursor = '';
        $items = [];
        foreach ($expected as $index => $unused) {
            $page = $this->get($url.$cursor)->assertOk()->assertJsonCount(1, 'items')
                ->assertJsonPath('pagination.has_more', $index < 3)->json();
            $product = $page['items'][0];
            $items[] = $product['store']['slug'].'/'.$product['product_code'];
            $next = $page['pagination']['next_cursor'];
            if ($index < 3) {
                $this->assertMatchesRegularExpression('/^[A-Za-z0-9_-]+$/D', $next);
                $cursor = '&cursor='.$next;
            } else {
                $this->assertNull($next);
            }
        }
        $this->assertSame($expected, $items);
    }

    public function test_scope_bound_cursor_and_literal_search(): void
    {
        $this->fixtures();
        foreach (['100%', 'sound_stage', 'Stage\\Ref', '%', '_', '\\'] as $literal) {
            $this->get(self::PRODUCTS.'?q='.rawurlencode($literal))->assertOk()
                ->assertJsonCount(1, 'items')->assertJsonPath('items.0.product_code', 'B');
        }
        $this->get(self::PRODUCTS.'?q='.rawurlencode("' OR 1=1 --"))->assertOk()->assertJsonPath('items', []);
        $token = $this->get(self::PRODUCTS.'?limit=1&q=%20studio%20')->assertOk()->json('pagination.next_cursor');
        $this->get(self::PRODUCTS.'?limit=100&q=studio&cursor='.$token)->assertOk()->assertJsonCount(2, 'items');
        foreach (['q=different', 'q=studio&sort=name_asc', 'q=studio&store=alpha', 'q=studio&category=tech', 'q=studio&in_stock=t'] as $change) {
            $this->problem($this->get(self::PRODUCTS.'?'.$change.'&cursor='.$token), 422, 'invalid_cursor');
        }
        $this->problem($this->get(self::ROOT.'/other/products?q=studio&cursor='.$token), 422, 'invalid_cursor');
    }

    public function test_cursor_rejects_malformed_types_and_extra_properties(): void
    {
        $this->fixtures();
        $base = ['mall' => 'arcade', 'sort' => 'price_asc', 'k' => [101, 'alpha', 'A']];
        foreach ([
            ['v' => 2], ['extra' => 1], ['k' => [true, 'a', 'b']], ['k' => [-1, 'a', 'b']],
            ['k' => [9007199254740992, 'a', 'b']], ['k' => [101, 'a']], ['k' => [101, '', 'b']],
            ['k' => [101, 'a', str_repeat('b', 65)]], ['k' => ['101', 'a', 'b']],
        ] as $override) {
            $token = rtrim(strtr(base64_encode(json_encode($override + $base)), '+/', '-_'), '=');
            $this->problem($this->get(self::PRODUCTS.'?sort=price_asc&cursor='.$token), 422, 'invalid_cursor');
        }
    }

    public function test_missing_inactive_and_unlisted_resources(): void
    {
        $this->fixtures();
        foreach (['closed', 'missing'] as $mall) {
            $this->problem($this->get(self::ROOT.'/'.$mall.'/stores'), 404, 'mall_not_found');
        }
        foreach (['future', 'old', 'missing'] as $store) {
            $this->problem($this->get(self::MALL.'/stores/'.$store.'/products/A'), 404, 'store_not_found');
        }
        foreach ([self::DETAIL.'D', self::DETAIL.'missing', self::MALL.'/stores/beta/products/B/variants'] as $path) {
            $this->problem($this->get($path), 404, 'product_not_found');
        }
    }

    public function test_invalid_identifiers_filters_and_pagination(): void
    {
        $this->fixtures();
        foreach ([
            self::ROOT.'/Bad%20Mall/floors', self::MALL.'/stores?floor=G%20', self::MALL.'/stores?status=archived',
            self::MALL.'/stores/bad--slug/products/A', self::DETAIL.'bad%24', self::DETAIL.str_repeat('A', 65),
            self::MALL.'/stores?floor='.str_repeat('A', 33), self::ROOT.'/'.str_repeat('x', 101).'/products',
        ] as $path) {
            $this->problem($this->get($path), 422, 'invalid_request');
        }
        foreach ([
            'q=', 'q='.str_repeat('x', 81), 'store=%20alpha', 'category=Bad', 'in_stock=maybe',
            'sort=price_minor%20DESC', 'limit=0', 'limit=101', 'limit=2.5', 'limit=1%20OR%201=1',
            'cursor=', 'cursor='.str_repeat('x', 513), 'store=alpha%27%20OR%201=1',
        ] as $query) {
            $this->problem($this->get(self::PRODUCTS.'?'.$query), 422, 'invalid_request');
        }
        $this->problem($this->get(self::PRODUCTS.'?cursor=bad!'), 422, 'invalid_cursor');
        $this->get(self::PRODUCTS.'?q=%20%20')->assertStatus(422)
            ->assertJsonPath('title', 'Search query must be 1 to 80 non-space characters.');
        $this->get(self::PRODUCTS.'?q='.str_repeat('x', 80))->assertOk()->assertJsonPath('items', []);
        $this->get(self::PRODUCTS.'?limit=1&limit=2&unknown=1')->assertOk()->assertJsonCount(2, 'items');
    }

    public function test_only_get_is_allowed_and_unknown_paths_stay_missing(): void
    {
        $paths = [self::ROOT, self::MALL.'/floors', self::MALL.'/stores', self::PRODUCTS, self::DETAIL.'A', self::DETAIL.'A/variants'];
        foreach ($paths as $path) {
            foreach (['OPTIONS', 'POST', 'DELETE'] as $method) {
                $response = $this->call($method, $path)->assertHeader('Allow', 'GET');
                $this->problem($response, 405, 'http_405');
            }
            $this->call('HEAD', $path)->assertStatus(405)->assertHeader('Allow', 'GET');
        }
        $this->problem($this->post(self::MALL.'/absent'), 404, 'http_404');
    }

    public function test_database_connection_failure_is_redacted(): void
    {
        $connection = $this->fixtures();
        $connection->beforeExecuting(function (): void {
            throw new PDOException('SQLSTATE[08006] private database detail');
        });
        $response = $this->get(self::ROOT, ['X-Request-ID' => 'forged']);
        $this->problem($response, 503, 'service_not_ready');
        $response->assertDontSee('private database detail')->assertDontSee('forged');
    }

    public function test_query_count_does_not_grow_with_products_or_variants(): void
    {
        $connection = $this->fixtures();
        $connection->enableQueryLog();
        foreach ([
            self::ROOT => 1, self::MALL.'/floors' => 2, self::MALL.'/stores' => 2,
            self::PRODUCTS.'?limit=1' => 3, self::PRODUCTS.'?limit=100' => 3,
            self::DETAIL.'A' => 3, self::DETAIL.'B' => 3, self::DETAIL.'A/variants' => 3,
        ] as $path => $count) {
            $connection->flushQueryLog();
            $this->get($path)->assertOk();
            $this->assertCount($count, $connection->getQueryLog(), $path);
        }
    }
}
