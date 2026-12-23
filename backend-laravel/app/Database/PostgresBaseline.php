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

            // Bind the Laravel repository to this connection only. No framework default paths.
            $resolver = new ConnectionResolver(['baseline' => $this->db]);
            $resolver->setDefaultConnection('baseline');
            $ledger = new DatabaseMigrationRepository($resolver, self::LEDGER);
            $ledger->createRepository();
            $this->db->statement('ALTER TABLE mallverse_history.migrations ADD UNIQUE (migration)');
            $ledger->log(self::ADOPTION, 1);
            if ($ledger->getMigrationBatches() !== [self::ADOPTION => 1]
                || $this->db->scalar("SELECT has_schema_privilege(?, 'mallverse_history', 'USAGE,CREATE')", [$this->target.'_app'])) {
                throw new RuntimeException('Unsafe migration ledger.');
            }
        });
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
        $signature = $this->db->scalar(file_get_contents(self::FILES.'signature.sql.template'), [
            $this->target.'_migrator', $this->target.'_app',
        ]);
        if ($signature !== self::SIGNATURE) {
            throw new RuntimeException('Incompatible schema or grants.');
        }
        if ($this->db->table('mallverse.alembic_version')->pluck('version_num')->all() !== [self::REVISION]) {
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
