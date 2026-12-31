<?php

namespace App\Database;

use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Migrations\DatabaseMigrationRepository;
use Illuminate\Database\PostgresConnection;
use RuntimeException;

final class PostgresBaseline
{
    public const SIGNATURE = 'a4bd9f34ed2b6a2facd8821eecd2260f0b6b5262ffd6ef6b57979a995617564e';

    public const REVISION = '0002_customer_auth';

    public const LEDGER = 'mallverse_history.migrations';

    public const ADOPTION = '0000_00_00_000000_adopt_0002_customer_auth';

    private const FILES = __DIR__.'/../../database/baseline/';

    private const CATALOGUE = 'c6f902231d37ab276a0b7a5638e6d0d7ed54986fcf2c8c2c3ff441e34c89364d';

    private const DEVELOPMENT = [
        'database' => 'mallverse_laravel_dev',
        'oid' => '16859',
        'cluster' => '7720525215699676141',
        'port' => '55432',
    ];

    private const RECOVERY_ARCHIVE = '/Users/meetsharma/mallverse-recovery/otp-pre-migration/mallverse_laravel_dev.dump';

    private const RECOVERY_SHA256 = 'd3e774086434d9374b59644f89a4223ea5071913fc85f7bf2b1692de312a85a7';

    // Aggregate digest derived from a verified restore of the pinned archive.
    private const RECOVERY_STATE = 'a4d43f64237ec8909e4d7f29fbd307b147f18fb91b3f3b22c3a4d925341c7c5b';

    private const DEVELOPMENT_CONFIRMATION = 'ADOPT mallverse_laravel_dev 16859 7720525215699676141 0002_customer_auth';

    private const APPLICATION_TABLES = [
        'alembic_version', 'categories', 'customer_sessions', 'customers', 'floors', 'inventory',
        'malls', 'product_media', 'product_variants', 'products', 'store_listings', 'stores',
    ];

    public function __construct(private readonly PostgresConnection $db, private readonly string $target)
    {
        self::checkTarget($target);
    }

    public static function checkTarget(string $name): void
    {
        // Production and existing databases have no write path in this phase.
        if (! preg_match('/\Amallverse_baseline_verify_[a-f0-9]{12}\z/', $name)) {
            throw new RuntimeException('Unsafe baseline target.');
        }
    }

    public static function checkCluster(string $root, string $expected, string $protected, array $actual): void
    {
        if (! preg_match('~\A/private/tmp/mallverse-pg17\.[a-zA-Z0-9]{12}\z~', $root)
            || ! preg_match('/\A[0-9]{18,20}\z/', $expected)
            || ! preg_match('/\A[0-9]{18,20}\z/', $protected)
            || $expected === $protected
            || $actual !== [$expected, '55433', $root.'/data', $root.'/socket', '127.0.0.1', $root.'/data/pg_hba.conf']) {
            throw new RuntimeException('Unexpected verification cluster.');
        }
    }

    public static function catalogue(string $json): array
    {
        // Pin every field, including media keys and licence references, before using any identifiers.
        if (! hash_equals(self::CATALOGUE, hash('sha256', str_replace("\r\n", "\n", $json)))) {
            throw new RuntimeException('Unapproved catalogue.');
        }

        return json_decode($json, true, 16, JSON_THROW_ON_ERROR);
    }

    public function initialize(): void
    {
        $this->db->transaction(function () {
            $this->guard();
            if ($this->db->scalar("SELECT EXISTS (SELECT FROM pg_class WHERE relnamespace='mallverse'::regnamespace)")) {
                throw new RuntimeException('Expected an empty schema.');
            }

            $this->db->unprepared(strtr(file_get_contents(self::FILES.'schema.sql.template'), [
                '{{schema}}' => 'mallverse',
                '{{runtime}}' => $this->target.'_app',
            ]));
            $this->verifySchema();
            $this->loadCatalogue();
            $this->verifyData();
        });
    }

    public function adopt(): void
    {
        $this->db->transaction(function () {
            $this->guard();
            $this->verifySchema();
            $this->verifyData();
            self::recordAdoption($this->db, $this->target.'_app');
        });
    }

    public static function rehearsePopulatedAdoption(
        PostgresConnection $db,
        string $database,
        string $oid,
        string $cluster,
        string $socket,
        int $port,
    ): void {
        if (! preg_match('/\Amallverse_otp_rehearsal_[a-f0-9]{12}\z/', $database)
            || ! preg_match('/\A[1-9][0-9]{0,9}\z/', $oid)
            || ! preg_match('/\A[0-9]{18,20}\z/', $cluster) || $cluster === '7720525215699676141'
            || ! preg_match('~\A/private/tmp/mv-otp-rehearsal\.[a-z0-9_]{8}/socket\z~', $socket)
            || realpath($socket) !== $socket
            || $port !== 55434
            || $db->getConfig('host') !== $socket || (int) $db->getConfig('port') !== $port
            || $db->getDatabaseName() !== $database || $db->transactionLevel() !== 0) {
            throw new RuntimeException('Unsafe populated rehearsal target.');
        }

        $owner = 'mallverse_laravel_migrator';
        $runtime = 'mallverse_laravel_app';
        $db->transaction(function () use ($db, $database, $oid, $cluster, $port, $owner, $runtime): void {
            $db->statement('SET LOCAL search_path = pg_catalog');
            $db->statement("SET LOCAL lock_timeout = '3s'");
            $identity = $db->selectOne(<<<'SQL'
                SELECT current_database() AS name, d.oid::text AS oid, session_user AS login, current_user AS role,
                       current_setting('port') AS port,
                       current_setting('server_version_num') AS version,
                       inet_server_addr() IS NULL AS unix_socket,
                       d.datcollate, d.datctype, pg_encoding_to_char(d.encoding) AS encoding
                FROM pg_database d WHERE d.datname=current_database()
                SQL);
            if ($identity === null || (array) $identity !== [
                'name' => $database, 'oid' => $oid, 'login' => $owner, 'role' => $owner,
                'port' => (string) $port, 'version' => '170012',
                'unix_socket' => true, 'datcollate' => 'C', 'datctype' => 'C', 'encoding' => 'UTF8',
            ] || $db->scalar('SELECT system_identifier::text FROM pg_control_system()') !== $cluster) {
                throw new RuntimeException('Unexpected populated rehearsal identity.');
            }

            $db->selectOne('SELECT pg_advisory_xact_lock(13801)');
            $safeHistory = $db->scalar(<<<'SQL'
                SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname='mallverse_history' AND nspowner=current_user::regrole)
                    AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='mallverse_history'::regnamespace)
                    AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='mallverse_history'::regnamespace)
                    AND NOT EXISTS (SELECT FROM pg_type WHERE typnamespace='mallverse_history'::regnamespace)
                    AND NOT has_schema_privilege(?, 'mallverse_history', 'USAGE,CREATE')
                    AND NOT has_schema_privilege(?, 'mallverse', 'CREATE')
                    AND NOT has_schema_privilege(?, 'public', 'CREATE')
                    AND NOT has_database_privilege(?, current_database(), 'CREATE,TEMP')
                SQL, [$runtime, $runtime, $runtime, $runtime]);
            if (! $safeHistory) {
                throw new RuntimeException('Unsafe history schema or existing ledger.');
            }

            self::verifyBaselineSchema($db, $owner, $runtime);
            self::recordAdoption($db, $runtime);
        });
    }

    public static function verifyDevelopmentAuthorization(string $confirmation): void
    {
        if (PHP_SAPI !== 'cli' || ! stream_isatty(STDIN) || $confirmation !== self::DEVELOPMENT_CONFIRMATION) {
            throw new RuntimeException('Explicit interactive development adoption authorization required.');
        }

        $archive = self::RECOVERY_ARCHIVE;
        foreach ([dirname($archive, 2), dirname($archive), $archive] as $path) {
            $stat = @lstat($path);
            $mode = $path === $archive ? 0100600 : 040700;
            if ($stat === false || realpath($path) !== $path
                || ($stat['mode'] & 0177777) !== $mode || $stat['uid'] !== posix_geteuid()) {
                throw new RuntimeException('Recovery archive permissions or path changed.');
            }
        }
        if (hash_file('sha256', $archive) !== self::RECOVERY_SHA256) {
            throw new RuntimeException('Recovery archive checksum mismatch.');
        }
    }

    public static function adoptAuthorizedDevelopment(PostgresConnection $db, string $confirmation): void
    {
        self::verifyDevelopmentAuthorization($confirmation);
        if ($db->getConfig('host') !== '/Users/meetsharma/mallverse/backend/.pgsocket') {
            throw new RuntimeException('Unexpected development socket.');
        }
        self::adoptExistingBaseline($db, self::DEVELOPMENT, self::RECOVERY_STATE);
    }

    private static function adoptExistingBaseline(PostgresConnection $db, array $target, string $expectedState): void
    {
        if ($db->transactionLevel() !== 0 || $db->getPdo()->inTransaction()) {
            throw new RuntimeException('Adoption needs its own transaction.');
        }
        $migrator = 'mallverse_laravel_migrator';
        $runtime = 'mallverse_laravel_app';

        $db->transaction(function () use ($db, $target, $expectedState, $migrator, $runtime): void {
            $db->statement('SET LOCAL search_path = pg_catalog');
            $db->statement("SET LOCAL lock_timeout = '3s'");
            $db->statement("SET LOCAL statement_timeout = '15s'");
            $identity = $db->selectOne(<<<'SQL'
                SELECT current_database() AS database, d.oid::text AS oid, current_setting('port') AS port,
                       current_setting('server_version_num')::int / 10000 = 17 AS pg17,
                       inet_server_addr() IS NULL AS unix_socket,
                       d.datcollate='C' AND d.datctype='C' AND pg_encoding_to_char(d.encoding)='UTF8' AS encoding,
                       session_user = current_user AND d.datdba = current_user::regrole AND r.rolsuper AS authorized_owner
                FROM pg_database d JOIN pg_roles r ON r.rolname=current_user WHERE d.datname=current_database()
                SQL);
            if ($identity === null || $identity->database !== $target['database'] || $identity->oid !== $target['oid']
                || $identity->port !== $target['port'] || ! $identity->pg17 || ! $identity->unix_socket
                || ! $identity->encoding || ! $identity->authorized_owner
                || $db->scalar('SELECT system_identifier::text FROM pg_control_system()') !== $target['cluster']) {
                throw new RuntimeException('Unexpected adoption target or database owner.');
            }

            $db->selectOne('SELECT pg_advisory_xact_lock(13801)');
            if ($db->scalar("SELECT to_regnamespace('mallverse_history') IS NOT NULL OR to_regclass('public.migrations') IS NOT NULL")) {
                throw new RuntimeException('Unexpected history schema or existing ledger.');
            }
            if (! $db->scalar(<<<'SQL'
                SELECT (SELECT count(*) = 2 FROM pg_roles r WHERE rolname IN (?, ?) AND rolcanlogin
                    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
                    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
                    AND has_database_privilege(r.oid,current_database(),'CONNECT')
                    AND NOT has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
                    AND NOT has_schema_privilege(r.oid,'public','CREATE'))
                    AND (SELECT nspowner=?::regrole FROM pg_namespace WHERE nspname='mallverse')
                    AND has_schema_privilege(?, 'mallverse', 'USAGE')
                    AND NOT has_schema_privilege(?, 'mallverse', 'CREATE')
                SQL, [$migrator, $runtime, $migrator, $runtime, $runtime])) {
                throw new RuntimeException('Unexpected migrator, runtime privileges or schema ownership.');
            }

            $relations = implode(', ', array_map(static fn (string $name): string => 'mallverse.'.$name, self::APPLICATION_TABLES));
            $db->statement('LOCK TABLE '.$relations.' IN SHARE MODE');
            self::verifyBaselineSchema($db, $migrator, $runtime);
            if (! hash_equals($expectedState, self::applicationState($db))) {
                throw new RuntimeException('Recovery point does not match current application data.');
            }

            // The peer-authenticated database owner creates the namespace. The migrator owns the ledger.
            $db->statement('CREATE SCHEMA mallverse_history AUTHORIZATION mallverse_laravel_migrator');
            $db->statement('SET LOCAL SESSION AUTHORIZATION mallverse_laravel_migrator');
            if (! $db->scalar('SELECT current_user = ? AND session_user = ?', [$migrator, $migrator])) {
                throw new RuntimeException('Could not bind the ledger writer to the migrator.');
            }
            self::recordAdoption($db, $runtime);
            self::verifyBaselineSchema($db, $migrator, $runtime);
            if (! hash_equals($expectedState, self::applicationState($db))) {
                throw new RuntimeException('Application data changed during adoption.');
            }
        });
    }

    private static function applicationState(PostgresConnection $db): string
    {
        $db->statement("SET LOCAL TIME ZONE 'UTC'");
        $db->statement("SET LOCAL DateStyle = 'ISO, YMD'");
        $db->statement("SET LOCAL bytea_output = 'hex'");
        $entries = [];
        foreach (self::APPLICATION_TABLES as $table) {
            $row = $db->selectOne(<<<SQL
                SELECT count(*) AS rows,
                    encode(sha256(convert_to(coalesce(string_agg(row_to_json(t)::text, chr(10)
                    ORDER BY row_to_json(t)::text COLLATE "C"), ''),'UTF8')),'hex') AS digest
                FROM mallverse.{$table} t
                SQL);
            $entries[] = "$table:{$row->rows}:{$row->digest}";
        }

        return hash('sha256', implode("\n", $entries));
    }

    private static function recordAdoption(PostgresConnection $db, string $runtime): void
    {
        // Bind the Laravel repository to this connection only. No framework default paths.
        $resolver = new ConnectionResolver(['baseline' => $db]);
        $resolver->setDefaultConnection('baseline');
        $ledger = new DatabaseMigrationRepository($resolver, self::LEDGER);
        $ledger->createRepository();
        $db->statement('ALTER TABLE mallverse_history.migrations ADD UNIQUE (migration)');
        $ledger->log(self::ADOPTION, 1);
        if ($ledger->getMigrationBatches() !== [self::ADOPTION => 1]
            || $db->scalar("SELECT has_schema_privilege(?, 'mallverse_history', 'USAGE,CREATE')", [$runtime])
            || $db->scalar("SELECT has_table_privilege(?, 'mallverse_history.migrations', 'INSERT,UPDATE,DELETE,TRUNCATE')", [$runtime])) {
            throw new RuntimeException('Unsafe migration ledger.');
        }
    }

    private function guard(): void
    {
        $this->db->statement('SET LOCAL search_path = pg_catalog');
        $owner = $this->target.'_migrator';
        $app = $this->target.'_app';
        $ok = $this->db->scalar(<<<'SQL'
            SELECT current_database() = ? AND session_user = ? AND current_user = session_user
                AND current_setting('server_version_num')::int / 10000 = 17
                AND inet_server_addr() = '127.0.0.1' AND inet_server_port() = 55433
                AND (SELECT datcollate='C' AND datctype='C' AND pg_encoding_to_char(encoding)='UTF8'
                     AND NOT EXISTS (SELECT FROM aclexplode(coalesce(datacl,acldefault('d',datdba))) WHERE grantee=0)
                     FROM pg_database WHERE datname=current_database())
                AND (SELECT count(*) = 2 FROM pg_roles r WHERE rolname IN (?, ?)
                     AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
                     AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
                     AND has_database_privilege(r.oid,current_database(),'CONNECT')
                     AND NOT has_database_privilege(r.oid,current_database(),'CREATE,TEMP')
                     AND NOT has_schema_privilege(r.oid,'public','CREATE')
                     AND NOT EXISTS (SELECT FROM pg_database d WHERE d.datallowconn
                         AND d.datname <> current_database() AND has_database_privilege(r.oid,d.oid,'CONNECT')))
                AND (SELECT count(*) = 2 FROM pg_namespace WHERE nspname IN ('mallverse','mallverse_history')
                     AND nspowner=current_user::regrole)
                AND has_schema_privilege(?, 'mallverse','USAGE')
                AND NOT has_schema_privilege(?, 'mallverse','CREATE')
                AND NOT has_schema_privilege(?, 'mallverse_history','USAGE,CREATE')
            SQL, [$this->target, $owner, $owner, $app, $app, $app, $app]);
        if (! $ok) {
            throw new RuntimeException('Unexpected database identity or privileges.');
        }

        $this->db->selectOne('SELECT pg_advisory_xact_lock(13801)');
        if ($this->db->scalar(<<<'SQL'
            SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname NOT LIKE 'pg\_%'
                          AND nspname NOT IN ('information_schema','public','mallverse','mallverse_history'))
                OR EXISTS (SELECT FROM pg_class WHERE relnamespace IN ('public'::regnamespace, 'mallverse_history'::regnamespace))
                OR EXISTS (SELECT FROM pg_proc WHERE pronamespace IN ('public'::regnamespace,'mallverse'::regnamespace,'mallverse_history'::regnamespace))
                OR EXISTS (SELECT FROM pg_type WHERE typnamespace IN ('public'::regnamespace,'mallverse'::regnamespace,'mallverse_history'::regnamespace)
                          AND typrelid=0 AND typelem=0)
                OR EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')
                OR EXISTS (SELECT FROM pg_default_acl)
            SQL)) {
            throw new RuntimeException('Unexpected objects or existing ledger.');
        }
    }

    private function verifySchema(): void
    {
        self::verifyBaselineSchema($this->db, $this->target.'_migrator', $this->target.'_app');
    }

    private static function verifyBaselineSchema(PostgresConnection $db, string $owner, string $runtime): void
    {
        $signature = $db->scalar(file_get_contents(self::FILES.'signature.sql.template'), [
            $owner, $runtime,
        ]);
        if ($signature !== self::SIGNATURE) {
            throw new RuntimeException('Incompatible schema or grants.');
        }
        if ($db->table('mallverse.alembic_version')->pluck('version_num')->all() !== [self::REVISION]) {
            throw new RuntimeException('Unexpected Alembic revision.');
        }
    }

    private function loadCatalogue(): void
    {
        foreach (self::catalogue(file_get_contents(self::FILES.'catalogue.json')) as $table => $rows) {
            foreach ($rows as $row) {
                if (isset($row['attributes'])) {
                    $row['attributes'] = json_encode($row['attributes'], JSON_THROW_ON_ERROR);
                }
                $this->db->table('mallverse.'.$table)->insert($row);
            }
        }
    }

    private function verifyData(): void
    {
        foreach (self::catalogue(file_get_contents(self::FILES.'catalogue.json')) as $table => $rows) {
            $columns = implode(',', array_keys($rows[0]));
            $actual = $this->db->scalar("SELECT json_agg(r) FROM (SELECT $columns FROM mallverse.$table ORDER BY 1) r");
            if ($actual === null || json_decode($actual, true, 16, JSON_THROW_ON_ERROR) !== $rows) {
                throw new RuntimeException('Incomplete or changed catalogue.');
            }
        }

        if ($this->db->table('mallverse.customers')->exists() || $this->db->table('mallverse.customer_sessions')->exists()) {
            throw new RuntimeException('Expected empty customer tables.');
        }
    }
}
