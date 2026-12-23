<?php

use App\Database\PostgresBaseline;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Migrations\DatabaseMigrationRepository;
use Illuminate\Database\Migrations\Migrator;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;

// Called only by the disposable verifier, outside the Laravel application and PHPUnit database suites.
return static function (PostgresConnection $owner, PostgresConnection $runtime, string $name): void {
    $pass = static function (bool $condition, string $label): void {
        if (! $condition) {
            throw new RuntimeException('Assertion failed.');
        }
        echo "PASS $label\n";
    };
    $reject = static function (callable $operation, string $reason) use ($pass): void {
        try {
            $operation();
        } catch (RuntimeException $e) {
            if ($e->getMessage() !== $reason) {
                throw $e;
            }
            $pass(true, 'rejected as expected: '.$reason);

            return;
        }
        throw new RuntimeException('Missing rejection.');
    };
    $baseline = new PostgresBaseline($owner, $name);
    $guard = 'Unexpected database identity or privileges.';
    $reject(fn () => (new PostgresBaseline($runtime, $name))->initialize(), $guard);
    $other = 'mallverse_baseline_verify_'.substr(hash('sha256', $name), 0, 12);
    $reject(fn () => (new PostgresBaseline($owner, $other))->initialize(), $guard);

    $owner->beginTransaction();
    $owner->statement('CREATE TABLE mallverse.unexpected (id integer)');
    $reject($baseline->initialize(...), 'Expected an empty schema.');
    $reject($baseline->adopt(...), 'Incompatible schema or grants.');
    $owner->rollBack();

    // Inject a failure after schema creation and the first catalogue insert.
    $fail = true;
    $owner->beforeExecuting(static function (string $sql) use (&$fail): void {
        if ($fail && str_starts_with($sql, 'insert into "mallverse"."categories"')) {
            $fail = false;
            throw new RuntimeException('Simulated seed interruption.');
        }
    });
    $reject($baseline->initialize(...), 'Simulated seed interruption.');
    $pass(! $owner->scalar("SELECT EXISTS (SELECT FROM pg_class WHERE relnamespace='mallverse'::regnamespace)"), 'DDL and seed rollback');

    $baseline->initialize();
    $pass($owner->scalar("SELECT count(*) FROM pg_tables WHERE schemaname='mallverse'") === 12
        && $owner->scalar("SELECT count(*) FROM pg_indexes WHERE schemaname='mallverse'") === 40,
        '12 tables, 40 indexes and reference schema signature');
    $reject($baseline->initialize(...), 'Expected an empty schema.');

    foreach ([
        ["UPDATE mallverse.alembic_version SET version_num='unexpected'", 'Unexpected Alembic revision.'],
        ["REVOKE SELECT ON mallverse.floors FROM {$name}_app", 'Incompatible schema or grants.'],
        ['UPDATE mallverse.inventory SET on_hand=on_hand+1', 'Incomplete or changed catalogue.'],
        ['CREATE TABLE mallverse.extra (id integer)', 'Incompatible schema or grants.'],
    ] as [$mutation,$reason]) {
        $owner->beginTransaction();
        $owner->statement($mutation);
        $reject($baseline->adopt(...), $reason);
        $pass($owner->scalar("SELECT to_regclass('mallverse_history.migrations')") === null, 'ledger absent after rejection');
        $owner->rollBack();
    }

    $baseline->adopt();
    $reject($baseline->adopt(...), 'Unexpected objects or existing ledger.');
    $resolver = new ConnectionResolver(['baseline' => $owner]);
    $resolver->setDefaultConnection('baseline');
    $ledger = new DatabaseMigrationRepository($resolver, PostgresBaseline::LEDGER);
    $pass($ledger->getRan() === [PostgresBaseline::ADOPTION] && $ledger->getNextBatchNumber() === 2
        && $owner->scalar('SELECT version_num FROM mallverse.alembic_version') === PostgresBaseline::REVISION, 'Alembic preserved, Laravel batch 1 adopted exactly once');
    $owner->beginTransaction();
    $probe = __DIR__.'/2026_01_01_000001_forward_probe.php';
    require_once $probe;
    ForwardProbe::$verificationDatabase = $owner;
    $migrator = new Migrator($ledger, $resolver, new Filesystem);
    $pass($migrator->run([$probe]) === [$probe] && $ledger->getNextBatchNumber() === 3
        && $owner->scalar("SELECT to_regclass('mallverse_history.forward_probe')") !== null, 'Laravel batch 2 applied isolated probe');
    $pass($migrator->run([$probe]) === [], 'no migration replay');
    $owner->rollBack();
    $pass($ledger->getRan() === [PostgresBaseline::ADOPTION]
        && $owner->scalar("SELECT to_regclass('mallverse_history.forward_probe')") === null, 'no probe table or batch persisted');

    $pass($runtime->scalar(<<<'SQL'
        SELECT NOT has_schema_privilege('mallverse','CREATE')
            AND NOT has_schema_privilege('mallverse_history','USAGE,CREATE')
            AND NOT has_table_privilege('mallverse.alembic_version','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
            AND NOT EXISTS (
                SELECT FROM pg_class WHERE relnamespace IN ('mallverse'::regnamespace,'mallverse_history'::regnamespace)
                AND relkind='r' AND has_table_privilege(oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'))
            AND has_column_privilege('mallverse.customers','email','INSERT')
            AND has_column_privilege('mallverse.customer_sessions','token_digest','INSERT')
            AND has_column_privilege('mallverse.customer_sessions','revoked_at','UPDATE')
        SQL), 'no runtime DDL, blanket writes, DELETE, TRUNCATE or ledger access');
    foreach ([
        'DDL' => 'CREATE TABLE mallverse.forbidden (id integer)',
        'DELETE' => 'DELETE FROM mallverse.customers WHERE false',
        'TRUNCATE' => 'TRUNCATE mallverse.customer_sessions',
        'ledger write' => "INSERT INTO mallverse_history.migrations(migration,batch) VALUES ('forbidden',3)",
    ] as $permission => $statement) {
        $runtime->beginTransaction();
        try {
            $runtime->statement($statement);
            throw new RuntimeException('Unexpected runtime permission.');
        } catch (PDOException $e) {
            $pass((string) $e->getCode() === '42501', "runtime denied $permission");
        } finally {
            $runtime->rollBack();
        }
    }
    $runtime->beginTransaction();
    try {
        $customer = $runtime->scalar("INSERT INTO mallverse.customers(id,email,password_hash) VALUES(gen_random_uuid(),'synthetic@example.invalid',?) RETURNING id",
            ['$argon2id$'.bin2hex(random_bytes(8))]);
        $id = $runtime->scalar("INSERT INTO mallverse.customer_sessions(id,customer_id,token_digest,expires_at)
            VALUES(gen_random_uuid(),?,decode(?,'hex'),now()+interval '1 hour') RETURNING id", [$customer, bin2hex(random_bytes(32))]);
        $pass($runtime->update('UPDATE mallverse.customer_sessions SET revoked_at=now() WHERE id=?', [$id]) === 1, 'synthetic registration, session insert and revocation grants');
    } finally {
        $runtime->rollBack();
    }
    $pass(! $runtime->table('mallverse.customers')->exists() && ! $runtime->table('mallverse.customer_sessions')->exists(), 'zero customers, zero sessions');
    $baselineData = PostgresBaseline::catalogue(file_get_contents(__DIR__.'/../../database/baseline/catalogue.json'));
    foreach ($baselineData as $table => $rows) {
        $pass($runtime->table('mallverse.'.$table)->count() === count($rows), $table.' '.count($rows));
    }
};
