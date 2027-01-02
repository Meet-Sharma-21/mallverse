<?php

use App\Database\PostgresBaseline;
use Illuminate\Container\Container;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Migrations\DatabaseMigrationRepository;
use Illuminate\Database\Migrations\Migrator;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Support\Facades\Facade;

// Disposable callers verify their own cluster. A live connection also requires independent peer attestation here.
return static function (PostgresConnection $db, ?PDO $livePeer = null): bool {
    $path = __DIR__.'/checkout/2027_01_02_000003_add_customer_checkout_orders.php';
    $migration = basename($path, '.php');
    $name = $db->getDatabaseName();
    $live = $name === 'mallverse_laravel_dev';
    if ((! $live && ! preg_match('/\Amallverse_baseline_verify_[a-f0-9]{12}\z/', $name))
        || ($live && $livePeer === null)) {
        throw new RuntimeException('Customer checkout requires a verified target and read-only peer attestation for live development.');
    }

    return $db->transaction(static function () use ($db, $path, $migration, $name, $live, $livePeer): bool {
        $db->statement('SET LOCAL search_path = pg_catalog');
        $db->statement("SET LOCAL lock_timeout = '3s'");
        $db->statement("SET LOCAL statement_timeout = '15s'");
        if ($live) {
            $target = $livePeer->query(<<<'SQL'
                SELECT system_identifier::text = '7720525215699676141'
                    AND pg_catalog.current_database() = 'mallverse_laravel_dev'
                    AND pg_catalog.current_setting('port') = '55432' AND pg_catalog.inet_server_addr() IS NULL
                    AND pg_catalog.current_setting('server_version_num')::int / 10000 = 17
                    AND pg_catalog.current_setting('transaction_read_only') = 'on' AND session_user = current_user
                    AND EXISTS (SELECT FROM pg_catalog.pg_database
                        WHERE datname = pg_catalog.current_database() AND oid = 16859 AND datdba = current_user::pg_catalog.regrole)
                FROM pg_catalog.pg_control_system()
                SQL);
            if ($target === false || $target->fetchColumn() !== true) {
                throw new RuntimeException('Unexpected live customer checkout cluster or peer connection.');
            }

            $label = 'mallverse_checkout_'.bin2hex(random_bytes(12));
            $backend = $db->selectOne("SELECT pg_backend_pid() AS pid, set_config('application_name', ?, true)",
                [$label], false);
            $match = $livePeer->prepare(<<<'SQL'
                SELECT pg_catalog.count(*) FROM pg_catalog.pg_stat_activity
                WHERE pid = ? AND application_name = ? AND datid = 16859
                    AND usename = 'mallverse_laravel_migrator' AND client_addr = '127.0.0.1'
                SQL);
            if ($match === false || ! $match->execute([$backend->pid, $label]) || $match->fetchColumn() !== 1) {
                throw new RuntimeException('Unverified live customer checkout migrator backend.');
            }
        }

        $prefix = $live ? 'mallverse_laravel' : $name;
        $owner = $prefix.'_migrator';
        if (! $db->scalar(<<<'SQL'
                SELECT current_database() = ? AND session_user = ? AND current_user = session_user
                    AND current_setting('server_version_num')::int / 10000 = 17
                    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
                    AND (SELECT count(*) = 2 FROM pg_namespace
                        WHERE nspname IN ('mallverse','mallverse_history') AND nspowner=r.oid)
                    AND (SELECT relowner=r.oid FROM pg_class WHERE oid=to_regclass('mallverse_history.migrations') AND relkind='r')
                FROM pg_roles r WHERE rolname=current_user
                SQL, [$name, $owner])
            || $db->table('mallverse.alembic_version')->pluck('version_num')->all() !== [PostgresBaseline::REVISION]) {
            throw new RuntimeException('Unexpected customer checkout identity or historical revision.');
        }
        $db->selectOne('SELECT pg_advisory_xact_lock(13801)');

        $resolver = new ConnectionResolver([$db->getName() => $db]);
        $resolver->setDefaultConnection($db->getName());
        $ledger = new DatabaseMigrationRepository($resolver, PostgresBaseline::LEDGER);
        $previousBatches = [
            PostgresBaseline::ADOPTION => 1,
            '2026_12_31_000001_add_customer_otp_foundation' => 2,
            '2027_01_01_000001_add_customer_account_details' => 3,
            '2027_01_01_000002_add_customer_shopping' => 4,
        ];
        $applied = $previousBatches + [$migration => 5];
        $batches = $ledger->getMigrationBatches();
        $count = $db->table(PostgresBaseline::LEDGER)->count();
        $preSignature = static fn () => $db->scalar(
            file_get_contents(__DIR__.'/../baseline/signature.sql.template'), [$owner, $prefix.'_app'],
        );
        $postSignature = static fn () => $db->scalar(
            file_get_contents(__DIR__.'/checkout/signature.sql.template'), [$owner, $prefix.'_app'],
        );
        $checkoutSignature = 'e20b25969eb8621612b9b47ca034e7f0a0f0fa1996653e6a69d262ef81e9347f';
        if ($batches === $applied && $count === 5) {
            if ($postSignature() !== $checkoutSignature) {
                throw new RuntimeException('Customer checkout ledger and schema disagree.');
            }

            return false;
        }
        if ($batches !== $previousBatches || $count !== 4) {
            throw new RuntimeException('Unexpected Laravel migration ledger.');
        }
        if ($preSignature() !== 'c300d451956e5a0a976bc1d2caf1f2e70792f071a10f02cd0d0f9a15f0af9399') {
            throw new RuntimeException('Incompatible customer shopping schema or grants.');
        }

        $container = new Container;
        $container->instance('db', $resolver);
        $previous = Facade::getFacadeApplication();
        Facade::clearResolvedInstance('db');
        Facade::setFacadeApplication($container);
        try {
            $migrator = new Migrator($ledger, $resolver, new Filesystem);
            if ($migrator->run([$path]) !== [$path] || $ledger->getMigrationBatches() !== $applied) {
                throw new RuntimeException('Customer checkout was not recorded in batch 5.');
            }
            if ($postSignature() !== $checkoutSignature) {
                throw new RuntimeException('Unexpected customer checkout schema, grants or routines after migration.');
            }
        } finally {
            Facade::clearResolvedInstance('db');
            Facade::setFacadeApplication($previous);
        }

        return true;
    });
};
