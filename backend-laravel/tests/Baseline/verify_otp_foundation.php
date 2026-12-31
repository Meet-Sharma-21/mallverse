<?php

use App\Database\PostgresBaseline;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Migrations\DatabaseMigrationRepository;
use Illuminate\Database\Migrations\Migrator;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;

// Both connections were checked against the distinct disposable cluster by verify_baseline.php.
return static function (PostgresConnection $owner, PostgresConnection $runtime, string $name): void {
    $checks = 0;
    $pass = static function (bool $condition, string $label) use (&$checks): void {
        if (! $condition) {
            throw new RuntimeException('OTP fixture assertion failed.');
        }
        $checks++;
        echo "PASS $label\n";
    };
    $denied = static function (string $sql, array $params, string $state, string $label) use ($pass, $runtime): void {
        $runtime->beginTransaction();
        try {
            $runtime->statement($sql, $params);
            $pass(false, $label);
        } catch (PDOException $error) {
            $pass((string) $error->getCode() === $state, $label);
        } finally {
            $runtime->rollBack();
        }
    };

    $baseline = new PostgresBaseline($owner, $name);
    $baseline->initialize();
    $baseline->adopt();
    $pass($owner->scalar('SELECT version_num FROM mallverse.alembic_version') === PostgresBaseline::REVISION,
        'verified historical baseline and adoption');

    $password = 'Synthetic only 5!'.bin2hex(random_bytes(12));
    $hash = password_hash($password, PASSWORD_ARGON2ID);
    $customer = $runtime->scalar("INSERT INTO mallverse.customers(id,email,password_hash)
        VALUES(gen_random_uuid(),'existing@example.invalid',?) RETURNING id", [$hash]);
    $session = $runtime->scalar("INSERT INTO mallverse.customer_sessions(id,customer_id,token_digest,expires_at)
        VALUES(gen_random_uuid(),?,decode(?,'hex'),now()+interval '1 hour') RETURNING id",
        [$customer, bin2hex(random_bytes(32))]);
    $sessionSnapshot = static fn (): array => (array) $owner->table('mallverse.customer_sessions')
        ->selectRaw("id, customer_id, encode(token_digest, 'hex') AS digest, created_at, expires_at, revoked_at")
        ->where('id', $session)->first();
    $sessionBefore = $sessionSnapshot();
    $catalogue = array_keys(PostgresBaseline::catalogue(file_get_contents(__DIR__.'/../../database/baseline/catalogue.json')));
    $snapshot = static function () use ($owner, $catalogue): array {
        $data = [];
        foreach ($catalogue as $table) {
            $data[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE \"C\") FROM mallverse.$table t");
        }

        return $data;
    };
    $catalogueBefore = $snapshot();

    $run = require __DIR__.'/../../database/forward/run_otp_foundation.php';
    $fail = true;
    $owner->beforeExecuting(static function (string $sql) use (&$fail): void {
        if ($fail && str_starts_with($sql, 'insert into "mallverse_history"."migrations"')) {
            $fail = false;
            throw new RuntimeException('Simulated OTP ledger failure.');
        }
    });
    try {
        $run($owner);
        $pass(false, 'simulated ledger failure');
    } catch (RuntimeException $error) {
        if ($error->getMessage() !== 'Simulated OTP ledger failure.') {
            throw $error;
        }
        $pass($owner->scalar("SELECT to_regclass('mallverse.otp_challenges')") === null
            && ! $owner->scalar("SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='mallverse.customers'::regclass AND attname='phone_e164' AND NOT attisdropped)")
            && $owner->table(PostgresBaseline::LEDGER)->count() === 1, 'ledger failure rolls back both schema changes and grants');
    }
    $pass($run($owner), 'forward OTP migration applied as the disposable migrator');
    $pass(! $run($owner), 'duplicate run did not replay the migration');
    $resolver = new ConnectionResolver([$owner->getName() => $owner]);
    $resolver->setDefaultConnection($owner->getName());
    $ledger = new DatabaseMigrationRepository($resolver, PostgresBaseline::LEDGER);
    $migration = '2026_12_31_000001_add_customer_otp_foundation';
    $pass($ledger->getMigrationBatches() === [PostgresBaseline::ADOPTION => 1, $migration => 2]
        && $owner->scalar('SELECT version_num FROM mallverse.alembic_version') === PostgresBaseline::REVISION,
        'qualified ledger advanced once and Alembic revision preserved');
    $existing = $runtime->table('mallverse.customers')->where('id', $customer)->first();
    $pass($existing->id === $customer && $existing->password_hash === $hash
        && password_verify($password, $existing->password_hash) && $existing->email_verified_at === null,
        'existing UUID and password hash preserved; legacy email remains unverified');
    $pass($sessionSnapshot() === $sessionBefore,
        'existing session and relationship preserved');
    $pass($snapshot() === $catalogueBefore, 'all existing catalogue records preserved');

    $insert = <<<'SQL'
        INSERT INTO mallverse.customers (id,email,password_hash,email_verified_at,phone_e164,phone_verified_at)
        VALUES (gen_random_uuid(),?,?,?,?,?)
        SQL;
    $stamp = '2026-12-31 08:00:00+00';
    $pass($runtime->insert($insert, ['email-only@example.invalid', null, $stamp, null, null]), 'verified email-only account');
    $pass($runtime->insert($insert, [null, null, null, '+919000000001', $stamp]), 'verified mobile-only account');
    $pass($runtime->insert($insert, ['linked@example.invalid', null, $stamp, '+919000000002', $stamp]), 'verified linked representation');
    foreach ([
        [['existing@example.invalid', null, $stamp, null, null], '23505', 'duplicate email rejected'],
        [[null, null, null, '+919000000001', $stamp], '23505', 'duplicate canonical phone rejected'],
        [['EXISTING@example.invalid', null, $stamp, null, null], '23514', 'non-normalized email rejected'],
        [[null, $hash, null, '+919000000003', $stamp], '23514', 'password without email rejected'],
        [['not-verified@example.invalid', null, null, null, null], '23514', 'unverified email-only identity rejected'],
        [[null, null, null, '+919000000003', null], '23514', 'unverified phone-only identity rejected'],
        [[null, null, $stamp, '+919000000003', $stamp], '23514', 'email verification without email rejected'],
        [['bad-phone@example.invalid', null, $stamp, '919000000003', $stamp], '23514', 'noncanonical phone rejected'],
        [['bad-phone@example.invalid', null, $stamp, "+919000000003\n", $stamp], '23514', 'phone with trailing whitespace rejected'],
        [['missing-phone@example.invalid', null, $stamp, null, $stamp], '23514', 'phone verification without phone rejected'],
    ] as [$params, $state, $label]) {
        $denied($insert, $params, $state, $label);
    }

    $challenge = <<<'SQL'
        INSERT INTO mallverse.otp_challenges
            (channel,identity_key,purpose,challenge_id,code_digest,key_version,issued_at,expires_at,resend_after,remaining_attempts)
        VALUES (?,?,?,?::uuid,?,?,statement_timestamp(),statement_timestamp()+?::interval,
                statement_timestamp()+?::interval,?)
        SQL;
    $params = ['email', '\x'.str_repeat('00', 32), 'authenticate', '80000000-0000-4000-a000-000000000001',
        '\x'.str_repeat('11', 32), 1, '5 minutes', '30 seconds', 5];
    $pass($runtime->insert($challenge, $params), 'email challenge slot accepts keyed values');
    $mobile = array_replace($params, [0 => 'mobile', 3 => '80000000-0000-4000-a000-000000000002']);
    $pass($runtime->insert($challenge, $mobile), 'mobile challenge uses the same table with a separate channel scope');
    $altId = '80000000-0000-4000-a000-000000000003';
    $altKey = '\x'.str_repeat('22', 32);
    foreach ([
        [[3 => $altId], '23505', 'duplicate active slot rejected'],
        [[1 => $altKey], '23505', 'duplicate public challenge ID rejected'],
        [[1 => $altKey, 3 => $altId, 4 => '\x01'], '23514', 'short OTP digest rejected'],
        [[1 => '\x01', 3 => $altId], '23514', 'short identity key rejected'],
        [[1 => $altKey, 3 => $altId, 5 => 0], '23514', 'invalid digest key version rejected'],
        [[1 => $altKey, 3 => $altId, 6 => '6 minutes'], '23514', 'invalid expiry rejected'],
        [[1 => $altKey, 3 => $altId, 7 => '10 seconds'], '23514', 'invalid resend time rejected'],
        [[1 => $altKey, 3 => $altId, 8 => 6], '23514', 'attempt count above the limit rejected'],
        [[1 => $altKey, 3 => $altId, 8 => 0], '23514', 'exhaustion without invalidation rejected'],
        [[0 => 'mobile', 1 => $altKey, 2 => 'verify_legacy_email', 3 => $altId], '23514', 'legacy email proof restricted to email'],
        [[1 => $altKey, 2 => 'unknown', 3 => $altId], '23514', 'unknown challenge purpose rejected'],
    ] as [$changes, $state, $label]) {
        $denied($challenge, array_replace($params, $changes), $state, $label);
    }
    $denied("UPDATE mallverse.otp_challenges SET consumed_at=expires_at WHERE channel='email'", [], '23514', 'consumption at expiry rejected');
    $consume = 'UPDATE mallverse.otp_challenges SET consumed_at=clock_timestamp()
        WHERE challenge_id=? AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at>clock_timestamp()';
    $pass($runtime->update($consume, [$params[3]]) === 1 && $runtime->update($consume, [$params[3]]) === 0,
        'conditional consume changes a live slot exactly once');
    $owner->update("UPDATE mallverse.otp_challenges SET issued_at=issued_at-interval '31 seconds',
        expires_at=expires_at-interval '31 seconds', resend_after=resend_after-interval '31 seconds' WHERE channel='mobile'");
    $pass($runtime->update('UPDATE mallverse.otp_challenges SET challenge_id=?,code_digest=?,
        issued_at=statement_timestamp(),expires_at=statement_timestamp()+interval \'5 minutes\',
        resend_after=statement_timestamp()+interval \'30 seconds\',remaining_attempts=5
        WHERE challenge_id=? AND resend_after<=statement_timestamp()', [$altId, '\x'.str_repeat('33', 32), $mobile[3]]) === 1
        && $runtime->update($consume, [$mobile[3]]) === 0, 'resend replacement rejects the superseded challenge ID');
    $denied("UPDATE mallverse.otp_challenges SET invalidated_at=issued_at WHERE channel='email'", [], '23514', 'mutually exclusive terminal states');
    $denied('UPDATE mallverse.otp_challenges SET identity_key=identity_key WHERE false', [], '42501', 'runtime cannot change challenge scope');
    $denied('UPDATE mallverse.customers SET email_verified_at=now() WHERE false', [], '42501', 'runtime cannot promote legacy email');
    $denied('DELETE FROM mallverse.otp_challenges WHERE false', [], '42501', 'runtime cannot delete challenges');
    $denied('CREATE TABLE mallverse.forbidden (id integer)', [], '42501', 'runtime DDL denied');
    $pass($runtime->scalar("SELECT NOT has_table_privilege('mallverse.otp_challenges','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')"),
        'challenge writes are limited to column grants');
    $denied("INSERT INTO mallverse_history.migrations(migration,batch) VALUES('forbidden',3)", [], '42501', 'runtime ledger write denied');
    $pass($owner->scalar("SELECT count(*) FROM pg_indexes WHERE schemaname='mallverse'
        AND indexname IN ('uq_customers_phone_e164','otp_challenges_pkey','otp_challenges_challenge_id_key','ix_otp_challenges_expiry')") === 4,
        'identity, slot, public challenge ID and expiry indexes present');

    $path = __DIR__.'/../../database/forward/otp/'.$migration.'.php';
    try {
        (new Migrator($ledger, $resolver, new Filesystem))->rollback([$path]);
        $pass(false, 'forward-only rollback refusal');
    } catch (RuntimeException $error) {
        if (! str_starts_with($error->getMessage(), 'OTP foundation is forward-only.')) {
            throw $error;
        }
        $pass($runtime->table('mallverse.customers')->whereNull('email')->whereNotNull('phone_e164')->exists()
            && $ledger->getMigrationBatches()[$migration] === 2
            && $runtime->table('mallverse.otp_challenges')->count() === 2
            && $sessionSnapshot() === $sessionBefore,
            'rollback refuses to destroy populated OTP identities, challenges or legacy sessions');
    }
    echo "OTP foundation: $checks checks passed.\n";
};
