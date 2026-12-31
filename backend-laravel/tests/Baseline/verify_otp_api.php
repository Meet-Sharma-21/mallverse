<?php

use App\Customer\Otp\MemoryOtpDelivery;
use App\Customer\Otp\OtpDelivery;
use App\Customer\Otp\OtpInput;
use App\Customer\Otp\OtpKeys;
use App\Database\PostgresBaseline;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

return static function (PostgresConnection $owner, PostgresConnection $runtime, PostgresConnection $contender, string $name, string $root): void {
    $baseline = new PostgresBaseline($owner, $name);
    $baseline->initialize();
    $baseline->adopt();
    (require __DIR__.'/../../database/forward/run_otp_foundation.php')($owner);

    $storage = dirname(__DIR__, 2).'/.otp-api-test-'.bin2hex(random_bytes(10));
    if (! mkdir($storage, 0700) || ! mkdir($storage.'/app', 0700) || ! mkdir($storage.'/app/private', 0700)
        || ! mkdir($storage.'/logs', 0700)) {
        throw new RuntimeException('Could not create disposable application storage.');
    }
    $checks = 0;
    $pass = static function (bool $ok, string $label) use (&$checks): void {
        if (! $ok) {
            fwrite(STDERR, "FAIL $label\n");
            throw new RuntimeException('OTP API assertion failed.');
        }
        $checks++;
        echo "PASS $label\n";
    };

    try {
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
            'otp.delivery' => 'fake',
            'otp.identity_key' => base64_encode(random_bytes(32)),
            'otp.digest_key' => base64_encode(random_bytes(32)),
        ]);
        $app->instance('db.connection', $runtime);
        // The real login releases its database connection while verifying Argon2. The fixture
        // has pinned authenticated backends and disabled further login, so reuse this PDO.
        $authenticated = $runtime->getPdo();
        $runtime->setReconnector(static fn (PostgresConnection $db) => $db->setPdo($authenticated));
        $delivery = new MemoryOtpDelivery;
        $app->instance(OtpDelivery::class, $delivery);
        $call = static function (string $action, ?array $data = null, string $ip = '192.0.2.11',
            ?string $token = null, array $headers = [], ?string $method = null) use ($kernel): array {
            $body = $data === null ? '' : json_encode($data, JSON_THROW_ON_ERROR);
            $request = Request::create('http://127.0.0.1:8001/api/v1/auth/'.$action, $method ?? ($action === 'me' ? 'GET' : 'POST'),
                [], $token === null ? [] : ['mallverse_session' => $token], [], $headers + [
                    'HTTP_ORIGIN' => 'http://localhost:5173',
                    'HTTP_X_MALLVERSE_CSRF' => '1',
                    'CONTENT_TYPE' => 'application/json',
                    'CONTENT_LENGTH' => (string) strlen($body),
                    'REMOTE_ADDR' => $ip,
                ], $body);
            $response = $kernel->handle($request);
            $cookies = $response->headers->getCookies();

            return [$response->getStatusCode(), json_decode($response->getContent() ?: 'null', true), $response->headers, $cookies[0] ?? null];
        };
        $email = static fn (string $name): array => ['channel' => 'email', 'identity' => $name.'@example.com'];
        $ask = static fn (array $identity, string $ip = '192.0.2.11') => $call('otp/request', $identity, $ip);
        $check = static fn (array $input, string $id, string $code, string $ip = '192.0.2.11', ?string $token = null) => $call('otp/verify', $input + ['challenge_id' => $id, 'code' => $code], $ip, $token);
        $issue = static function (array $input, string $ip = '192.0.2.11') use ($ask, $pass, $delivery): array {
            [$status, $body, $headers] = $ask($input, $ip);
            $pass($status === 202 && OtpInput::validId($body['challenge_id'] ?? null)
                && $body['expires_in_seconds'] === 300 && $body['resend_after_seconds'] === 30
                && $headers->get('Cache-Control') === 'no-store' && count($body) === 3, 'issue exact private 202 response');
            $id = $body['challenge_id'];
            $code = $delivery->code($id);
            if (! is_string($code)) {
                throw new RuntimeException('Fake delivery missing.');
            }

            return [$id, $code];
        };
        $advance = static function (string $id, int $seconds) use ($owner): void {
            $owner->update('UPDATE mallverse.otp_challenges SET issued_at=statement_timestamp()-make_interval(secs=>?),
                expires_at=statement_timestamp()+make_interval(secs=>300-?),resend_after=statement_timestamp()+make_interval(secs=>30-?)
                WHERE challenge_id=?', [$seconds, $seconds, $seconds, $id]);
        };
        $reject = static fn (array $result) => $result[0] === 401 && $result[1]['code'] === 'invalid_otp' && $result[3] === null;

        $pass($ask($email('strict') + ['purpose' => 'verify_legacy_email'])[0] === 422
            && $ask(['channel' => 'mobile', 'identity' => '+12025550124'])[0] === 422
            && $ask(['identity' => '+919876543210'])[0] === 422
            && $check($email('strict'), (string) Str::uuid(), '１２３４５６')[0] === 422
            && $ask($email('strict') + ['challenge_id' => null])[0] === 422, 'strict channel, fields, country and ASCII validation');
        $pass($call('otp/request', $email('strict'), headers: ['HTTP_ORIGIN' => 'http://elsewhere.invalid'])[0] === 403
            && $call('otp/request', $email('strict'), headers: ['HTTP_X_MALLVERSE_CSRF' => '0'])[0] === 403
            && $call('otp/request', $email('strict'), headers: ['CONTENT_LENGTH' => '1'])[0] === 422
            && $call('otp/request', $email('strict'), headers: ['HTTP_TRANSFER_ENCODING' => 'chunked'])[0] === 411
            && $call('otp/request', $email('strict'), method: 'GET')[0] === 405, 'origin, CSRF, method and framing are enforced');

        config(['customer.session_seconds' => 0]);
        $pass($check($email('bad-session'), (string) Str::uuid(), '123456')[0] === 503,
            'invalid session security configuration fails closed');
        config(['customer.session_seconds' => 43200]);

        $first = $email('First.Otp');
        [$id] = $issue($first);
        $normalized = $email('first.otp');
        $keys = OtpKeys::configured();
        $key = $keys->identity(OtpInput::parse(json_encode($normalized), false));
        $owner->update("UPDATE mallverse.otp_challenges SET code_digest=decode(?, 'hex') WHERE challenge_id=?",
            [$keys->digest('email', $key, $id, '000081'), $id]);
        [$status, $profile, , $cookie] = $check($normalized, $id, '000081');
        $firstToken = $cookie?->getValue();
        $stored = $owner->table('mallverse.customers')->where('id', $profile['id'] ?? '00000000-0000-0000-0000-000000000000')->first();
        $pass($status === 200 && $profile['email'] === 'first.otp@example.com' && array_key_exists('masked_phone', $profile)
            && $profile['masked_phone'] === null && $stored?->email_verified_at !== null && $stored->password_hash === null
            && $cookie->isHttpOnly() && $cookie->getSameSite() === 'lax' && $reject($check($normalized, $id, '000081')),
            'email-only registration accepts leading zero, sets a session and rejects replay');
        $advance($id, 31);
        [$id, $code] = $issue($normalized + ['challenge_id' => $id]);
        $again = $check($normalized, $id, $code, token: $firstToken);
        $pass($again[0] === 200 && $again[1]['id'] === $profile['id']
            && $call('me', token: $firstToken)[0] === 401
            && $call('me', token: $again[3]->getValue())[1]['id'] === $profile['id'], 'verified email login rotates the existing session');

        $mobile = ['channel' => 'mobile', 'identity' => '+919876543210'];
        [$id, $code] = $issue($mobile);
        $reply = $check($mobile, $id, $code);
        $mobileToken = $reply[3]?->getValue();
        $mobileId = $reply[1]['id'] ?? null;
        $mobileRow = $owner->table('mallverse.customers')->where('phone_e164', $mobile['identity'])->first();
        $pass($reply[0] === 200 && $reply[1]['email'] === null && $reply[1]['masked_phone'] === '+91 ••••• ••210'
            && $mobileRow?->email === null && $mobileRow?->password_hash === null && $mobileRow?->phone_verified_at !== null
            && $call('me', token: $mobileToken)[1] === $reply[1], 'mobile-only registration and session restoration without fabricated identity');
        $advance($id, 31);
        [$id, $code] = $issue($mobile + ['challenge_id' => $id]);
        $pass($check($mobile, $id, $code)[1]['id'] === $mobileId, 'verified mobile login preserves UUID');

        $legacy = $email('legacy');
        $credentials = ['email' => $legacy['identity'], 'password' => 'Safe synthetic 7@'.bin2hex(random_bytes(4))];
        $pass($call('register', $credentials)[0] === 204, 'existing password registration');
        $legacyId = $owner->table('mallverse.customers')->where('email', $legacy['identity'])->value('id');
        [$id, $code] = $issue($legacy);
        $pass($reject($check($legacy, $id, $code)) && $owner->table('mallverse.customers')->where('id', $legacyId)->value('email_verified_at') === null
            && ($call('login', $credentials)[1]['id'] ?? null) === $legacyId, 'legacy email stays unverified and password login preserves UUID');
        $owner->table('mallverse.customers')->where('id', $mobileId)->update(['disabled' => true]);
        $advance($owner->table('mallverse.otp_challenges')->where('channel', 'mobile')->value('challenge_id'), 31);
        [$id, $code] = $issue($mobile);
        $pass($reject($check($mobile, $id, $code)) && $call('me', token: $mobileToken)[0] === 401, 'disabled account rejected with generic response');

        $wrong = $email('wrong');
        [$id, $code] = $issue($wrong, '192.0.2.12');
        $other = $code === '123456' ? '654321' : '123456';
        for ($i = 1; $i <= 5; $i++) {
            $pass($reject($check($wrong, $id, $other, '192.0.2.12'))
                && (int) $owner->table('mallverse.otp_challenges')->where('challenge_id', $id)->value('remaining_attempts') === 5 - $i,
                'wrong code persists attempt '.$i);
        }
        $pass($reject($check($wrong, $id, $code, '192.0.2.12')), 'exhausted challenge rejects correct code');
        $advance($id, 31);
        [$replacement, $new] = $issue($wrong + ['challenge_id' => $id], '192.0.2.12');
        $pass($replacement !== $id && $delivery->code($id) === null && $reject($check($wrong, $id, $code, '192.0.2.12')),
            'resend supersedes the prior code and removes its message');
        $pass($ask($wrong + ['challenge_id' => $replacement], '192.0.2.12')[0] === 429, 'resend cooling period');
        $advance($replacement, 300);
        $pass($reject($check($wrong, $replacement, $new, '192.0.2.12')), 'database-time expiry boundary');
        [$third] = $issue($wrong + ['challenge_id' => $replacement], '192.0.2.12');
        $advance($third, 31);
        $pass($ask($wrong + ['challenge_id' => $third], '192.0.2.12')[0] === 429, 'send quota survives replacing slots');
        foreach (range(1, 2) as $_) {
            $pass($reject($check($wrong, $replacement, $new, '192.0.2.12')), 'invalid submissions count against the identity failure quota');
        }
        $pass($check($wrong, $third, '000000', '192.0.2.12')[0] === 429, 'ten failed checks limit verification independently of send count');

        $racer = $email('racer');
        $contender->beginTransaction();
        $contender->scalar('SELECT pg_advisory_xact_lock(130403,804)');
        try {
            $pass($ask($racer, '192.0.2.13')[0] === 429, 'overlapping request is rejected while another backend holds admission');
        } finally {
            $contender->rollBack();
        }
        [$id, $code] = $issue($racer, '192.0.2.13');
        $contender->beginTransaction();
        $contender->scalar('SELECT pg_advisory_xact_lock(130403,804)');
        try {
            $pass($check($racer, $id, $code, '192.0.2.13')[0] === 429, 'overlapping verification cannot consume while another backend holds admission');
        } finally {
            $contender->rollBack();
        }
        $pass($check($racer, $id, $code, '192.0.2.13')[0] === 200
            && $reject($check($racer, $id, $code, '192.0.2.13')), 'only one verification consumes and creates a session');

        $contender->beginTransaction();
        $contender->scalar('SELECT pg_advisory_xact_lock(130403,804)');
        try {
            for ($i = 0; $i < 60; $i++) {
                $reply = $check($racer, $id, $code, '192.0.2.15');
                if ($reply[0] !== 429 || $reply[2]->get('Retry-After') !== '1') {
                    throw new RuntimeException('Unexpected admission response during contention.');
                }
            }
        } finally {
            $contender->rollBack();
        }
        $reply = $check($racer, $id, $code, '192.0.2.15');
        $pass($reply[0] === 429 && (int) $reply[2]->get('Retry-After') > 1,
            'contention responses still consume the durable submission quota');

        $race = $email('signup-race');
        [$id, $code] = $issue($race, '192.0.2.13');
        $raceId = (string) Str::uuid();
        $hash = password_hash('synthetic race password', PASSWORD_ARGON2ID);
        $racePending = true;
        $runtime->beforeExecuting(static function (string $sql) use (&$racePending, $contender, $raceId, $race, $hash): void {
            if ($racePending && str_starts_with($sql, 'INSERT INTO mallverse.customers')) {
                $racePending = false;
                $contender->insert('INSERT INTO mallverse.customers(id,email,password_hash) VALUES(?,?,?)', [$raceId, $race['identity'], $hash]);
            }
        });
        $pass($reject($check($race, $id, $code, '192.0.2.13')) && ! $racePending
            && $owner->table('mallverse.customers')->where('id', $raceId)->value('password_hash') === $hash
            && $owner->table('mallverse.customers')->where('id', $raceId)->value('email_verified_at') === null,
            'racing password registration is neither elevated nor replaced');

        $rollback = $email('rollback');
        [$id, $code] = $issue($rollback, '192.0.2.13');
        $failSession = true;
        $runtime->beforeExecuting(static function (string $sql) use (&$failSession): void {
            if ($failSession && str_starts_with($sql, 'INSERT INTO mallverse.customer_sessions')) {
                $failSession = false;
                throw new RuntimeException('Synthetic session storage failure.');
            }
        });
        $prior = $again[3]->getValue();
        $failed = $check($rollback, $id, $code, '192.0.2.13', $prior);
        $pass($failed[0] === 503 && $failed[3] === null && ! str_contains(json_encode($failed[1]), $rollback['identity'])
            && ! $owner->table('mallverse.customers')->where('email', $rollback['identity'])->exists()
            && $owner->table('mallverse.otp_challenges')->where('challenge_id', $id)->value('consumed_at') === null
            && $call('me', token: $prior)[0] === 200
            && $check($rollback, $id, $code, '192.0.2.13', $prior)[0] === 200, 'session insert failure rolls back identity, consumption and prior-session revocation');

        $rotating = $email('rotating-key');
        [$id, $code] = $issue($rotating, '192.0.2.14');
        $oldId = $id;
        $oldCode = $code;
        $oldScope = $keys->identity(OtpInput::parse(json_encode($rotating), false));
        $oldDigest = $keys->digest('email', $oldScope, $oldId, $oldCode);
        config([
            'otp.previous_digest_key' => config('otp.digest_key'),
            'otp.previous_key_version' => 1,
            'otp.previous_key_until' => time() + 60,
            'otp.digest_key' => base64_encode(random_bytes(32)),
            'otp.key_version' => 2,
        ]);
        $pass($check($rotating, $id, $code, '192.0.2.14')[0] === 200, 'unexpired previous digest version can finish an already issued challenge');
        $advance($id, 31);
        [$replacement] = $issue($rotating + ['challenge_id' => $id], '192.0.2.14');
        $pass($owner->table('mallverse.otp_challenges')->where('challenge_id', $replacement)->value('key_version') === 2,
            'resend uses the new digest version without changing the identity scope');
        config(['otp.previous_key_until' => time() - 1]);
        $pass(! OtpKeys::configured()->check('email', $oldScope, $oldId, $oldCode, 1, $oldDigest),
            'retired digest version is rejected');

        (require __DIR__.'/otp_api_limits.php')($app, $owner, $runtime, $root, $storage, $pass, $ask, $check, $email, $delivery);
        echo "OTP API: $checks checks passed.\n";
    } finally {
        $runtime->setReconnector(static fn () => throw new RuntimeException('Fixture already closed.'));
        unset($authenticated);
        (new Filesystem)->deleteDirectory($storage);
    }
};
