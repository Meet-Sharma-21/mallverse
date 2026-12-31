<?php

use App\Database\PostgresBaseline;
use Illuminate\Container\Container;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Migrations\DatabaseMigrationRepository;
use Illuminate\Database\Migrations\Migrator;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Support\Facades\Facade;

// The caller supplies a connection bound to its verified development or disposable cluster.
return static function (PostgresConnection $db): bool {
    $path = __DIR__.'/otp/2026_12_31_000001_add_customer_otp_foundation.php';
    $migration = basename($path, '.php');

    return $db->transaction(static function () use ($db, $path, $migration): bool {
        $db->statement('SET LOCAL search_path = pg_catalog');
        $db->statement("SET LOCAL lock_timeout = '3s'");
        $db->statement("SET LOCAL statement_timeout = '15s'");
        $db->selectOne('SELECT pg_advisory_xact_lock(13801)');

        $name = $db->getDatabaseName();
        $prefix = $name === 'mallverse_laravel_dev' ? 'mallverse_laravel' : $name;
        $owner = $prefix.'_migrator';
        if (($name !== 'mallverse_laravel_dev' && ! preg_match('/\Amallverse_baseline_verify_[a-f0-9]{12}\z/', $name))
            || ! $db->scalar(<<<'SQL'
                SELECT current_database() = ? AND session_user = ? AND current_user = session_user
                    AND current_setting('server_version_num')::int / 10000 = 17
                    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
                    AND (SELECT count(*) = 2 FROM pg_namespace
                        WHERE nspname IN ('mallverse','mallverse_history') AND nspowner=r.oid)
                    AND (SELECT relowner=r.oid FROM pg_class WHERE oid=to_regclass('mallverse_history.migrations') AND relkind='r')
                FROM pg_roles r WHERE rolname=current_user
                SQL, [$name, $owner])
            || $db->table('mallverse.alembic_version')->pluck('version_num')->all() !== [PostgresBaseline::REVISION]) {
            throw new RuntimeException('Unexpected OTP foundation identity or historical revision.');
        }

        $resolver = new ConnectionResolver([$db->getName() => $db]);
        $resolver->setDefaultConnection($db->getName());
        $ledger = new DatabaseMigrationRepository($resolver, PostgresBaseline::LEDGER);
        $adopted = [PostgresBaseline::ADOPTION => 1];
        $applied = $adopted + [$migration => 2];
        $batches = $ledger->getMigrationBatches();
        if ($batches === $applied && $db->table(PostgresBaseline::LEDGER)->count() === 2) {
            return false;
        }
        if ($batches !== $adopted || $db->table(PostgresBaseline::LEDGER)->count() !== 1) {
            throw new RuntimeException('Unexpected Laravel migration ledger.');
        }
        $signature = $db->scalar(
            file_get_contents(__DIR__.'/../baseline/signature.sql.template'), [$owner, $prefix.'_app'],
        );
        if ($signature !== PostgresBaseline::SIGNATURE) {
            throw new RuntimeException('Incompatible baseline schema or grants.');
        }

        $container = new Container;
        $container->instance('db', $resolver);
        $previous = Facade::getFacadeApplication();
        Facade::clearResolvedInstance('db');
        Facade::setFacadeApplication($container);
        try {
            // Laravel's outer transaction covers the migration DDL and the ledger insert together.
            $migrator = new Migrator($ledger, $resolver, new Filesystem);
            if ($migrator->run([$path]) !== [$path] || $ledger->getMigrationBatches() !== $applied) {
                throw new RuntimeException('OTP foundation was not recorded in batch 2.');
            }
        } finally {
            Facade::clearResolvedInstance('db');
            Facade::setFacadeApplication($previous);
        }

        return true;
    });
};
