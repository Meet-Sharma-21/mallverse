<?php

namespace Tests\Unit;

use App\Database\PostgresBaseline;
use Illuminate\Database\PostgresConnection;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use RuntimeException;

final class PostgresBaselineTest extends TestCase
{
    public static function unsafeTargets(): iterable
    {
        foreach (['mallverse_dev', 'mallverse_test', 'mallverse_laravel_dev', 'mallverse_laravel_test',
            'postgres', 'mallverse_baseline_verify_', 'mallverse_baseline_verify_abcdef012345;', 'mallverse_baseline_verify_abcdef012345'."\n"] as $target) {
            yield [$target];
        }
    }

    #[DataProvider('unsafeTargets')]
    public function test_target_is_checked_before_connecting(string $target): void
    {
        $this->expectException(RuntimeException::class);
        PostgresBaseline::checkTarget($target);
    }

    public function test_populated_rehearsal_rejects_protected_database_before_connecting(): void
    {
        $protected = 'mallverse_laravel_dev';
        $this->expectExceptionMessage('Unsafe populated rehearsal target.');
        PostgresBaseline::rehearsePopulatedAdoption(
            new PostgresConnection(null, $protected),
            $protected, '16859', '7720525215699676141', '/private/tmp/mv-otp-rehearsal.abcdefgh/socket', 55432,
        );
    }

    public function test_development_adoption_rejects_missing_authorization_without_connecting(): void
    {
        $this->expectExceptionMessage('Explicit interactive development adoption authorization required.');
        PostgresBaseline::adoptAuthorizedDevelopment(new PostgresConnection(null, 'mallverse_laravel_dev'), '');
    }

    public static function clusterMismatches(): iterable
    {
        yield 'unexpected cluster' => [0, '7000000000000000003'];
        yield 'protected cluster' => [0, '7000000000000000002'];
        yield 'protected port' => [1, '55432'];
        yield 'different data directory' => [2, '/wrong'];
        yield 'different socket' => [3, '/wrong'];
        yield 'public listener' => [4, '*'];
        yield 'external rules' => [5, '/wrong'];
    }

    #[DataProvider('clusterMismatches')]
    public function test_cluster_identity_must_match(int $field, string $value): void
    {
        $root = '/private/tmp/mallverse-pg17.abcdefghijkl';
        $id = '7000000000000000001';
        $protected = '7000000000000000002';
        $actual = [$id, '55433', $root.'/data', $root.'/socket', '127.0.0.1', $root.'/data/pg_hba.conf'];
        $actual[$field] = $value;
        $this->expectException(RuntimeException::class);
        PostgresBaseline::checkCluster($root, $value === $protected ? $protected : $id, $protected, $actual);
    }

    private function fixture(): string
    {
        return file_get_contents(__DIR__.'/../../database/baseline/catalogue.json');
    }

    public function test_approved_fixture(): void
    {
        $data = PostgresBaseline::catalogue($this->fixture());
        $this->assertSame([
            'malls' => 1, 'categories' => 1, 'floors' => 4, 'stores' => 20, 'products' => 8,
            'product_variants' => 8, 'store_listings' => 8, 'inventory' => 8, 'product_media' => 8,
        ], array_map('count', $data));
        foreach ($data['product_media'] as $row) {
            $this->assertMatchesRegularExpression('~^models/electronics/[a-z-]+/[a-z-]+\.glb$~D', $row['asset_key']);
            $this->assertNotEmpty($row['licence_ref']);
        }
    }

    public static function changes(): iterable
    {
        yield ['customers', 'id'];
        yield ['customer_sessions', 'id'];
        yield ['product_media', 'asset_key'];
        yield ['store_listings', 'price_minor'];
        yield ['products', 'password_hash'];
    }

    #[DataProvider('changes')]
    public function test_unapproved_seed_is_rejected(string $table, string $column): void
    {
        $data = PostgresBaseline::catalogue($this->fixture());
        $data[$table][0][$column] = '../unexpected';
        $this->expectException(RuntimeException::class);
        PostgresBaseline::catalogue(json_encode($data, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n");
    }

    public function test_composer_does_not_bootstrap_a_database_or_replace_keys(): void
    {
        $manifest = json_decode(file_get_contents(__DIR__.'/../../composer.json'), true, flags: JSON_THROW_ON_ERROR);
        $this->assertDoesNotMatchRegularExpression('/artisan\s+(?:key:generate|migrate|db:)/', json_encode($manifest['scripts']));
    }
}
