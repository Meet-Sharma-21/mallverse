<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use PDOException;

final class CatalogueReadiness
{
    private const TABLES = [
        'malls', 'floors', 'stores', 'categories', 'products', 'product_variants',
        'store_listings', 'inventory', 'product_media',
    ];

    public function isReady(): bool
    {
        $config = config('database.connections.pgsql');
        $expected = match (app()->environment()) {
            'local' => ['mallverse_laravel_dev', 'mallverse_laravel_app'],
            'testing' => ['mallverse_laravel_test', 'mallverse_laravel_test_app'],
            default => [$config['database'], $config['username']],
        };
        if (config('database.default') !== 'pgsql' || ! empty($config['url'])
            || [$config['database'], $config['username']] !== $expected
            || ! str_ends_with($config['username'], '_app')) {
            return false;
        }

        // Inspect the Alembic marker without reading its restricted contents.
        $bindings = implode(', ', array_fill(0, count(self::TABLES), '?'));
        try {
            $row = DB::selectOne(<<<SQL
                SELECT current_database() AS database, current_user AS username,
                       to_regclass('mallverse.alembic_version') IS NOT NULL AS version_present,
                       count(*) AS readable
                FROM pg_catalog.pg_class AS relation
                JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                WHERE namespace.nspname = 'mallverse' AND relation.relkind = 'r'
                  AND relation.relname IN ($bindings)
                  AND has_table_privilege(relation.oid, 'SELECT')
                SQL, self::TABLES);
        } catch (PDOException) {
            return false;
        }

        return $row->database === $config['database']
            && $row->username === $config['username']
            && $row->version_present === true
            && (int) $row->readable === count(self::TABLES);
    }
}
