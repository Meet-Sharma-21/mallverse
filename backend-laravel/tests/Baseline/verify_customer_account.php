<?php

use App\Database\PostgresBaseline;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

// The wrapper verifies the cluster and both runtime connections before any fixture writes.
return static function (PostgresConnection $owner, PostgresConnection $runtime, PostgresConnection $contender, string $name, string $root): void {
    $checks = 0;
    $pass = static function (bool $passed, string $label) use (&$checks): void {
        if (! $passed) {
            fwrite(STDERR, "FAIL $label\n");
            throw new RuntimeException('Account fixture assertion failed.');
        }
        $checks++;
        echo "PASS $label\n";
    };
    $denied = static function (string $sql, array $bindings, string $state, string $label) use ($pass, $runtime): void {
        try {
            $runtime->transaction(fn () => $runtime->statement($sql, $bindings));
        } catch (PDOException $error) {
            $pass((string) $error->getCode() === $state, $label);

            return;
        }
        $pass(false, $label);
    };

    $baseline = new PostgresBaseline($owner, $name);
    $baseline->initialize();
    $baseline->adopt();
    $pass((require __DIR__.'/../../database/forward/run_otp_foundation.php')($owner), 'verified batch-2 OTP foundation applied to disposable database');

    $session = static function (string $id, bool $expired = false) use ($owner, $runtime): string {
        $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $sessionId = (string) Str::uuid();
        $runtime->insert("INSERT INTO mallverse.customer_sessions (id, customer_id, token_digest, expires_at)
            VALUES (?, ?, decode(?, 'hex'), statement_timestamp() + interval '1 hour')",
            [$sessionId, $id, hash('sha256', $token)]);
        if ($expired) {
            $owner->update("UPDATE mallverse.customer_sessions SET created_at=now()-interval '2 hours',
                expires_at=now()-interval '1 hour' WHERE id=?", [$sessionId]);
        }

        return $token;
    };
    $emailId = (string) Str::uuid();
    $mobileId = (string) Str::uuid();
    $legacyId = (string) Str::uuid();
    $limitId = (string) Str::uuid();
    $hash = password_hash('Synthetic fixture only 7!', PASSWORD_ARGON2ID);
    $runtime->insert('INSERT INTO mallverse.customers (id,email,email_verified_at) VALUES (?,?,now())',
        [$emailId, 'profile-fixture@example.com']);
    $runtime->insert('INSERT INTO mallverse.customers (id,phone_e164,phone_verified_at) VALUES (?,?,now())',
        [$mobileId, '+919000000012']);
    $runtime->insert('INSERT INTO mallverse.customers (id,email,password_hash) VALUES (?,?,?), (?,?,?)',
        [$legacyId, 'legacy-fixture@example.com', $hash, $limitId, 'capacity-fixture@example.com', $hash]);
    $emailToken = $session($emailId);
    $mobileToken = $session($mobileId);
    $legacyToken = $session($legacyId);
    $limitToken = $session($limitId);
    $expiredToken = $session($mobileId, true);

    $runtime->insert(<<<'SQL'
        INSERT INTO mallverse.otp_challenges (channel,identity_key,purpose,challenge_id,code_digest,key_version,
             issued_at,expires_at,resend_after,remaining_attempts)
        VALUES ('email',decode(?,'hex'),'authenticate',?,decode(?,'hex'),1,statement_timestamp(),
             statement_timestamp()+interval '5 minutes',statement_timestamp()+interval '30 seconds',3)
        SQL, [bin2hex(random_bytes(32)), (string) Str::uuid(), bin2hex(random_bytes(32))]);
    $catalogue = array_keys(PostgresBaseline::catalogue(file_get_contents(__DIR__.'/../../database/baseline/catalogue.json')));
    $snapshot = static function () use ($owner, $catalogue): array {
        $rows = [];
        foreach ([...$catalogue, 'customers', 'customer_sessions', 'otp_challenges', 'alembic_version'] as $table) {
            $rows[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) - 'first_name' - 'last_name' ORDER BY t::text COLLATE \"C\") FROM mallverse.$table t");
        }

        return $rows;
    };
    $storage = dirname(__DIR__, 2).'/.customer-account-test-'.bin2hex(random_bytes(8));
    try {
        if (! mkdir($storage, 0700) || ! mkdir($storage.'/app', 0700) || ! mkdir($storage.'/app/private', 0700)) {
            throw new RuntimeException('Could not create private disposable test storage.');
        }
        putenv('APP_ENV=testing');
        $app = require __DIR__.'/../../bootstrap/app.php';
        $app->useEnvironmentPath($root);
        $app->useStoragePath(realpath($storage));
        $kernel = $app->make(Kernel::class);
        $kernel->bootstrap();
        config([
            'app.key' => 'base64:'.base64_encode(random_bytes(32)),
            'cors.allowed_origins' => ['http://localhost:5173'],
            'customer.secure' => false,
            'logging.default' => 'null',
        ]);
        $app->instance('db.connection', $runtime);
        $call = static function (string $method, string $path, ?string $token = null, array|string|null $data = null, array $headers = []) use ($kernel): array {
            $body = is_array($data) ? json_encode($data, JSON_THROW_ON_ERROR) : ($data ?? '');
            $request = Request::create('http://127.0.0.1:8001/api/v1/'.$path, $method, [],
                $token === null ? [] : ['mallverse_session' => $token], [], $headers + [
                    'HTTP_ORIGIN' => 'http://localhost:5173',
                    'HTTP_X_MALLVERSE_CSRF' => '1',
                    'CONTENT_TYPE' => 'application/json',
                    'CONTENT_LENGTH' => (string) strlen($body),
                    'REMOTE_ADDR' => '192.0.2.19',
                ], $body);
            $response = $kernel->handle($request);

            return [$response->getStatusCode(), json_decode($response->getContent() ?: 'null', true), $response->headers];
        };

        $missingCookie = str_repeat('A', 43);
        foreach ([null, $missingCookie, $expiredToken] as $invalid) {
            [$status, $body, $headers] = $call('GET', 'account/profile', $invalid);
            $pass($status === 401 && $body['code'] === 'authentication_required'
                && $headers->get('Cache-Control') === 'no-store', 'batch-2 profile rejects missing, unknown or expired session');
        }
        foreach (['account/profile', 'account/addresses'] as $endpoint) {
            [$status, $body, $headers] = $call('GET', $endpoint, $emailToken);
            $pass($status === 503 && $body['code'] === 'service_not_ready'
                && $headers->get('Cache-Control') === 'no-store' && ! str_contains(json_encode($body), 'profile-fixture'),
                'valid batch-2 session gets sanitized account-unavailable response');
        }
        $pass($call('GET', 'auth/me', $emailToken)[1] === ['id' => $emailId, 'email' => 'profile-fixture@example.com'],
            'batch-2 signed-in auth remains functional');
        $pass($call('GET', 'malls')[0] === 200 && $call('GET', 'health/live')[0] === 200,
            'batch-2 catalogue and liveness remain functional');

        $run = require __DIR__.'/../../database/forward/run_customer_account_details.php';
        (static function () use ($run, $owner, $root, $name, $pass): void {
            $liveAlias = new PostgresConnection($owner->getPdo(), 'mallverse_laravel_dev');
            $peer = null;
            try {
                try {
                    $run($liveAlias);
                    $pass(false, 'live-named database without separate peer attestation is rejected');
                } catch (RuntimeException $error) {
                    $pass(str_contains($error->getMessage(), 'read-only peer attestation'),
                        'live-named database without separate peer attestation is rejected');
                }

                $peer = new PDO('pgsql:host='.$root.'/socket;port=55433;dbname='.$name, options: [
                    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_STRINGIFY_FETCHES => false,
                ]);
                $peer->exec('SET default_transaction_read_only = on');
                $owner->transaction(static function () use ($owner, $peer, $name, $pass): void {
                    $label = 'mallverse_account_fixture_'.bin2hex(random_bytes(12));
                    $pid = $owner->selectOne("SELECT pg_backend_pid() AS pid, set_config('application_name', ?, true)", [$label], false)->pid;
                    $proof = $peer->prepare("SELECT count(*) FROM pg_catalog.pg_stat_activity
                        WHERE pid=? AND application_name=? AND datname=? AND usename=? AND client_addr='127.0.0.1'");
                    $proof->execute([$pid, $label, $name, $name.'_migrator']);
                    $pass($proof->fetchColumn() === 1, 'independent peer sees the transaction-local migrator witness on the disposable cluster');
                });
                try {
                    $run($liveAlias, $peer);
                    $pass(false, 'peer from the wrong cluster does not authorize a live migration');
                } catch (RuntimeException $error) {
                    $pass(str_contains($error->getMessage(), 'Unexpected live account details cluster'),
                        'peer from the wrong cluster does not authorize a live migration');
                }
            } finally {
                $liveAlias->disconnect();
                $peer = null;
                unset($error);
            }
        })();

        $before = $snapshot();
        $fail = true;
        $owner->beforeExecuting(static function (string $sql) use (&$fail): void {
            if ($fail && str_starts_with($sql, 'insert into "mallverse_history"."migrations"')) {
                $fail = false;
                throw new RuntimeException('Simulated account ledger failure.');
            }
        });
        try {
            $run($owner);
            $pass(false, 'ledger fault triggered');
        } catch (RuntimeException $error) {
            if ($error->getMessage() !== 'Simulated account ledger failure.') {
                throw $error;
            }
            $pass($owner->scalar("SELECT to_regclass('mallverse.customer_addresses')") === null
                && ! $owner->scalar("SELECT EXISTS (SELECT FROM pg_attribute WHERE attrelid='mallverse.customers'::regclass AND attname='first_name' AND NOT attisdropped)")
                && $owner->table(PostgresBaseline::LEDGER)->count() === 2 && $snapshot() === $before,
                'simulated ledger failure rolls back schema, grants and history');
        }
        $pass($run($owner) && ! $run($owner), 'forward migration applies once and declines replay');
        $pass($owner->table(PostgresBaseline::LEDGER)->orderBy('batch')->pluck('batch', 'migration')->all() === [
            PostgresBaseline::ADOPTION => 1,
            '2026_12_31_000001_add_customer_otp_foundation' => 2,
            '2027_01_01_000001_add_customer_account_details' => 3,
        ]
            && $snapshot() === $before, 'existing customer identities, password hashes, sessions, OTP rows and catalogue preserved');
        $pass($owner->scalar(<<<'SQL'
            SELECT (SELECT relowner=current_user::regrole AND relkind='r' FROM pg_class WHERE oid='mallverse.customer_addresses'::regclass)
                AND (SELECT count(*)=1 FROM pg_constraint WHERE conrelid='mallverse.customer_addresses'::regclass AND contype='f' AND confdeltype='c')
            SQL), 'new address table owned by migrator and has a cascading customer foreign key');

        $denied('UPDATE mallverse.customers SET email_verified_at=NULL WHERE false', [], '42501', 'runtime cannot change email verification');
        $denied('UPDATE mallverse.customers SET phone_e164=NULL WHERE false', [], '42501', 'runtime cannot change authentication mobile');
        $denied('UPDATE mallverse.customers SET password_hash=NULL WHERE false', [], '42501', 'runtime cannot change password hashes or use broad updates');
        $denied('UPDATE mallverse.customer_addresses SET customer_id=customer_id WHERE false', [], '42501', 'runtime cannot transfer addresses');
        $denied('UPDATE mallverse.customer_addresses SET slot=slot WHERE false', [], '42501', 'runtime cannot change occupied slots');
        $denied('CREATE TABLE mallverse.forbidden (id int)', [], '42501', 'runtime still cannot execute DDL');
        $denied("INSERT INTO mallverse_history.migrations(migration,batch) VALUES ('unauthorized',4)", [], '42501', 'runtime still cannot write migration history');

        $owner->beginTransaction();
        try {
            $owner->statement('DROP INDEX mallverse.uq_customer_address_default');
            try {
                $run($owner);
                $pass(false, 'batch-3 replay rejects missing default integrity index');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'ledger and schema disagree'),
                    'batch-3 replay rejects missing default integrity index');
            }
        } finally {
            $owner->rollBack();
        }
        $pass(! $run($owner), 'after reverting the isolated schema drift, batch-3 replay remains a verified no-op');

        $address = [
            'recipient_name' => 'अनन्या सेन', 'mobile' => '9000000011', 'house_number' => '4B',
            'street' => 'Fixture Street', 'locality' => 'Fixture Area', 'landmark' => null,
            'city' => 'Mumbai', 'state' => 'Maharashtra', 'pin_code' => '400001', 'country_code' => 'IN',
        ];
        $profiles = 'account/profile';
        $addresses = 'account/addresses';
        $post = static fn (string $token, array $fields) => $call('POST', $addresses, $token, $fields);
        $list = static fn (string $token) => $call('GET', $addresses, $token)[1]['addresses'];
        $profile = static fn (string $token) => $call('GET', $profiles, $token);
        $path = static fn (string $id) => $addresses.'/'.$id;
        $set = static fn (string $token, string $id) => $call('PATCH', $path($id).'/default', $token);
        $remove = static fn (string $token, string $id) => $call('DELETE', $path($id), $token);
        $update = static fn (string $token, string $id, array $fields) => $call('PATCH', $path($id), $token, $fields);

        foreach ([
            ['GET', $profiles, null], ['PATCH', $profiles, ['first_name' => 'Guest']],
            ['GET', $addresses, null], ['POST', $addresses, $address],
            ['PATCH', $path($emailId), ['city' => 'Guest']], ['DELETE', $path($emailId), null],
            ['PATCH', $path($emailId).'/default', null],
        ] as [$method, $endpoint, $data]) {
            [$status, $problem, $headers] = $call($method, $endpoint, data: $data);
            $pass($status === 401 && $problem['code'] === 'authentication_required' && $headers->get('Cache-Control') === 'no-store',
                'guest rejected on '.$method.' '.$endpoint);
        }
        $pass($profile($expiredToken)[0] === 401, 'expired cookie cannot open profile');
        $e = $profile($emailToken);
        $m = $profile($mobileToken);
        $l = $profile($legacyToken);
        $pass($e[0] === 200 && $e[1] === [
            'id' => $emailId, 'email' => 'profile-fixture@example.com', 'first_name' => null, 'last_name' => null,
            'masked_phone' => null, 'email_verified' => true, 'phone_verified' => false, 'has_password' => false,
        ] && $e[2]->get('Cache-Control') === 'no-store', 'verified email-only profile with nullable names and no password');
        $pass($m[0] === 200 && $m[1]['email'] === null && $m[1]['masked_phone'] === '+91 ••••• ••012'
            && $m[1]['phone_verified'] && ! $m[1]['email_verified'] && ! $m[1]['has_password'], 'mobile-only profile masks authentication phone');
        $pass($l[0] === 200 && $l[1]['has_password'] && ! $l[1]['email_verified'] && ! $l[1]['phone_verified']
            && ! str_contains(json_encode($l[1]), $hash), 'legacy password profile reports unverified status and only password presence');

        $updated = $call('PATCH', $profiles, $emailToken, ['first_name' => "  Jose\u{0301}  ", 'last_name' => 'शर्मा']);
        $pass($updated[0] === 200 && $updated[1]['first_name'] === 'José' && $updated[1]['last_name'] === 'शर्मा'
            && $updated[1]['id'] === $emailId && $updated[1]['email_verified'], 'Unicode profile names normalized with authentication fields preserved');
        $pass($call('PATCH', $profiles, $emailToken, ['first_name' => null])[1]['first_name'] === null
            && $profile($emailToken)[1]['last_name'] === 'शर्मा', 'partial profile clearing preserves omitted fields');
        foreach ([['email' => 'other@example.com'], ['email_verified_at' => 'tomorrow'], ['password_hash' => 'replaced'],
            ['id' => $mobileId], ['disabled' => true], ['last_name' => str_repeat('é', 81)], ['first_name' => "line\nbreak"],
            ['first_name' => "hidden\u{202e}text"], ['first_name' => ['bad']], '[]', '{'] as $bad) {
            $pass($call('PATCH', $profiles, $emailToken, $bad)[0] === 422, 'profile rejects protected or invalid input');
        }
        $pass($call('GET', 'auth/me', $emailToken)[1] === ['id' => $emailId, 'email' => 'profile-fixture@example.com'],
            'existing auth/me contract is unchanged');

        $pass($call('PATCH', $profiles, $emailToken, ['first_name' => 'Blocked'], ['HTTP_X_MALLVERSE_CSRF' => '0'])[0] === 403
            && $call('PATCH', $profiles, $emailToken, ['first_name' => 'Blocked'], ['HTTP_ORIGIN' => 'http://untrusted.invalid'])[0] === 403
            && $call('PATCH', $profiles, $emailToken, ['first_name' => 'Blocked'], ['CONTENT_LENGTH' => '1'])[0] === 422
            && $call('PATCH', $profiles, $emailToken, str_repeat('x', 8193))[0] === 413
            && $call('POST', $profiles, $emailToken, ['_method' => 'PATCH'])[0] === 405,
            'account wire methods, Origin, CSRF and payload framing enforced');
        $preflight = $call('OPTIONS', $profiles, headers: [
            'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'PATCH', 'HTTP_ACCESS_CONTROL_REQUEST_HEADERS' => 'content-type,x-mallverse-csrf',
        ]);
        $pass($preflight[0] === 200 && str_contains($preflight[2]->get('Access-Control-Allow-Methods'), 'PATCH'),
            'allowed origin can preflight account PATCH');
        $pass($call('OPTIONS', 'auth/me', headers: ['HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'PATCH'])[0] === 400,
            'existing authentication preflight methods remain unchanged');

        $created = $post($mobileToken, $address + ['is_default' => false]);
        $one = $created[1]['id'];
        $pass($created[0] === 201 && $created[1]['is_default'] && $created[1]['mobile'] === '+919000000011'
            && $created[1]['masked_mobile'] === '+91 ••••• ••011'
            && ! array_key_exists('customer_id', $created[1]) && ! array_key_exists('slot', $created[1])
            && $profile($mobileToken)[1]['masked_phone'] === '+91 ••••• ••012'
            && $created[2]->get('Cache-Control') === 'no-store', 'first address is default and delivery phone stays separate');
        $two = $post($mobileToken, array_replace($address, ['city' => 'Pune']))[1]['id'];
        $three = $post($mobileToken, array_replace($address, ['city' => 'Nashik']))[1]['id'];
        $pass(count($list($mobileToken)) === 3 && $list($mobileToken)[0]['id'] === $one
            && $list($legacyToken) === [], 'list contains only the session customer addresses');
        $pass($update($mobileToken, $two, ['landmark' => 'Near fixture square', 'city' => 'Pune'])[1]['landmark'] === 'Near fixture square'
            && $update($mobileToken, $two, ['landmark' => ' '])[1]['landmark'] === null, 'partial edit and optional-field clearing');
        $pass($set($mobileToken, $two)[1]['is_default'] && $list($mobileToken)[0]['id'] === $two
            && count(array_filter($list($mobileToken), static fn ($row) => $row['is_default'])) === 1, 'selecting default atomically swaps defaults');

        $noAccess = [
            $update($legacyToken, $one, ['city' => 'Blocked']),
            $remove($legacyToken, $one), $set($legacyToken, $one),
            $update($legacyToken, (string) Str::uuid(), ['city' => 'Blocked']),
            $update($legacyToken, 'not-a-uuid', ['city' => 'Blocked']),
        ];
        $expectedProblem = $noAccess[0][1];
        unset($expectedProblem['request_id']);
        foreach ($noAccess as [$status, $problem, $headers]) {
            unset($problem['request_id']);
            $pass($status === 404 && $problem['code'] === 'address_not_found' && $problem === $expectedProblem
                && $headers->get('Cache-Control') === 'no-store', 'foreign, missing or malformed address returns the same private not-found response');
        }
        $pass($remove($mobileToken, $two)[0] === 204 && $list($mobileToken)[0]['id'] === $one,
            'deleting the default promotes the oldest remaining address');
        $pass($remove($mobileToken, $three)[0] === 204 && $list($mobileToken)[0]['id'] === $one,
            'deleting a nondefault preserves the existing default');
        $newToken = $session($mobileId);
        $pass($list($newToken) === $list($mobileToken)
            && $call('POST', 'auth/logout', $newToken)[0] === 204
            && $call('GET', $addresses, $newToken)[0] === 401, 'addresses persist across authenticated sessions and logout revokes access');

        foreach (['mobile' => '+12025550111', 'pin_code' => '001001', 'country_code' => 'US',
            'state' => 'Unknown', 'street' => str_repeat('界', 161), 'city' => "line\nbreak",
            'customer_id' => $legacyId, 'slot' => 2, 'created_at' => 'now'] as $key => $value) {
            $pass($post($legacyToken, array_replace($address, [$key => $value]))[0] === 422, 'invalid or protected address field: '.$key);
        }
        $pass($update($mobileToken, $one, ['is_default' => false])[0] === 422
            && $update($mobileToken, $one, ['customer_id' => $legacyId])[0] === 422
            && $call('PATCH', $path($one).'/default', $mobileToken, ['customer_id' => $legacyId])[0] === 422,
            'patch and default operation reject direct ownership or default-state assignment');
        $pass($remove($mobileToken, $one)[0] === 204 && $list($mobileToken) === [],
            'deleting the final address leaves an empty list');

        (require __DIR__.'/customer_account_concurrency.php')(
            $owner, $runtime, $contender, $pass, $post, $list, $set, $remove, $denied, $address, $limitId, $limitToken,
        );
        $owner->table('mallverse.customers')->where('id', $legacyId)->update(['disabled' => true]);
        $pass($profile($legacyToken)[0] === 401 && $call('GET', $addresses, $legacyToken)[0] === 401,
            'disabled customers cannot use their existing cookies on account endpoints');
        echo "Customer account: $checks checks passed.\n";
    } finally {
        if (is_dir($storage)) {
            (new Filesystem)->deleteDirectory($storage);
        }
    }
};
