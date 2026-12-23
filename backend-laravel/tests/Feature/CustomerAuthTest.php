<?php

namespace Tests\Feature;

use App\Customer\AuthLimiter;
use App\Customer\Credentials;
use App\Customer\CustomerSessions;
use Illuminate\Database\PostgresConnection;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use PDOException;
use Symfony\Component\Process\Process;
use Tests\Support\CustomerTestCase;

final class CustomerAuthTest extends CustomerTestCase
{
    private function identity(?string $token): TestResponse
    {
        return $this->call('GET', self::ROOT.'me?id=ignored', cookies: [self::COOKIE => $token]);
    }

    private function register(array $data): TestResponse
    {
        return $this->postJson(self::ROOT.'register', $data, self::HEADERS)
            ->assertNoContent()->assertHeaderMissing('Set-Cookie')->assertHeader('Cache-Control', 'no-store');
    }

    private function login(array $data, ?string $token = null): TestResponse
    {
        $this->withCredentials()->withUnencryptedCookie(self::COOKIE, $token ?? '');

        return $this->postJson(self::ROOT.'login', $data, self::HEADERS);
    }

    private function logout(string $token): TestResponse
    {
        return $this->withUnencryptedCookie(self::COOKIE, $token)->post(self::ROOT.'logout', [], self::HEADERS)
            ->assertNoContent()->assertHeader('Cache-Control', 'no-store');
    }

    public function test_duplicate_registration_normalization_and_cookie_contract(): void
    {
        $data = $this->data();
        $data['email'] = '  Shopper@bücher.de ';
        $data['password'] = " Cafe\u{301}9! with spaces ";
        $this->register($data);
        $normalized = 'shopper@xn--bcher-kva.de';
        $this->register(['email' => $normalized, 'password' => $this->data()['password']]);
        $this->assertSame(1, DB::table('mallverse.customers')->count());
        $this->assertSame(0, DB::table('mallverse.customer_sessions')->count());
        $row = DB::table('mallverse.customers')->first();
        $this->assertSame($normalized, $row->email);
        $this->assertTrue(Str::isUuid($row->id, 4));
        $info = password_get_info($row->password_hash);
        $this->assertSame('argon2id', $info['algoName']);
        $this->assertSame(['memory_cost' => 65536, 'time_cost' => 3, 'threads' => 1], $info['options']);
        $this->assertTrue(password_verify(' Café9! with spaces ', $row->password_hash));
        $login = $this->login($data)->assertOk()->assertHeader('Cache-Control', 'no-store')
            ->assertExactJson(['id' => $row->id, 'email' => $normalized]);
        $cookie = $login->headers->getCookies()[0];
        $this->assertSame(self::COOKIE, $cookie->getName());
        $this->assertTrue($cookie->isHttpOnly());
        $this->assertFalse($cookie->isSecure());
        $this->assertSame('lax', $cookie->getSameSite());
        $this->assertSame('/', $cookie->getPath());
        $this->assertNull($cookie->getDomain());
        $this->assertEqualsWithDelta(43200, $cookie->getMaxAge(), 1);
        $token = $cookie->getValue();
        $this->assertTrue((bool) preg_match('/^[A-Za-z0-9_-]{43}$/D', $token));
        $this->assertSame(32, strlen(base64_decode(strtr($token, '-_', '+/'), true)));
        $session = DB::selectOne("SELECT encode(token_digest, 'hex') AS digest,
            extract(epoch FROM expires_at - created_at)::int AS lifetime FROM mallverse.customer_sessions");
        $this->assertTrue(hash_equals(hash('sha256', $token), $session->digest));
        $this->assertSame(43200, $session->lifetime);
        $this->identity($token)->assertOk()->assertExactJson($login->json())->assertHeader('Cache-Control', 'no-store');
    }

    public function test_simultaneous_registration_waits_on_unique_email_and_retries_after_rollback(): void
    {
        // Both connections use the already guarded configuration. Never commit either one.
        $data = $this->data();
        DB::beginTransaction();
        $this->register($data);
        config(['database.connections.contender' => config('database.connections.pgsql')]);
        $other = DB::connection('contender');
        try {
            $identity = $other->selectOne('SELECT current_database() AS db, current_user AS role, session_user AS login');
            $this->assertSame('mallverse_laravel_test', $identity->db);
            $this->assertSame('mallverse_laravel_test_app', $identity->role);
            $this->assertSame($identity->role, $identity->login);
            $other->beginTransaction();
            $other->statement("SET LOCAL lock_timeout = '150ms'");
            $other->beginTransaction();
            $service = new CustomerSessions($other, app(AuthLimiter::class));
            $credentials = Credentials::fromJson(json_encode(['email' => strtoupper($data['email'])] + $data));
            try {
                $service->register($credentials);
                $this->fail('Expected PostgreSQL to wait for the competing uncommitted identity.');
            } catch (QueryException $error) {
                $this->assertSame('55P03', $error->errorInfo[0]);
            }
            $other->rollBack();
            DB::rollBack();
            $service->register($credentials);
            $this->assertSame(1, $other->table('mallverse.customers')->count());
            $this->assertSame(0, DB::table('mallverse.customers')->count());
        } finally {
            $other->rollBack(0);
            DB::purge('contender');
        }
    }

    public function test_wrong_password_unknown_and_disabled_accounts_are_indistinguishable(): void
    {
        $data = $this->data();
        $this->register($data);
        // The role cannot update disabled. Project the existing synthetic row as disabled in SELECTs.
        $connection = new class(DB::connection()) extends PostgresConnection
        {
            public bool $disabled = false;

            public function __construct(PostgresConnection $guarded)
            {
                parent::__construct($guarded->getPdo());
                // Nested operations must use savepoints within the same rollback-only transaction.
                $this->transactions = $guarded->transactionLevel();
            }

            public function select($query, $bindings = [], $useReadPdo = true): array
            {
                if (! $this->disabled) {
                    return parent::select($query, $bindings, $useReadPdo);
                }
                $query = str_replace('"mallverse"."customers" as "c"',
                    '(SELECT id,email,password_hash,true AS disabled FROM mallverse.customers) AS "c"', $query);

                return parent::select($query, $bindings, $useReadPdo);
            }
        };
        $this->app->instance('db.connection', $connection);
        $this->beforeApplicationDestroyed(fn () => $connection->disconnect());
        $wrong = $this->login(['password' => $this->data()['password']] + $data);
        $missing = $this->login($this->data());
        $active = $this->login($data)->assertOk()->headers->getCookies()[0]->getValue();
        $connection->disabled = true;
        $disabled = $this->login($data);
        foreach ([$wrong, $missing, $disabled] as $response) {
            $this->problem($response, 401, 'invalid_credentials');
            $response->assertJsonPath('title', 'Invalid email or password.')->assertHeaderMissing('Set-Cookie');
        }
        $this->problem($this->identity($active), 401, 'authentication_required');
        $this->assertSame(1, DB::table('mallverse.customer_sessions')->count());
    }

    public function test_rotation_revokes_only_presented_session_and_logout_is_idempotent(): void
    {
        $first = $this->data();
        $second = $this->data();
        $this->register($first);
        $this->register($second);
        $original = $this->login($first)->assertOk()->headers->getCookies()[0]->getValue();
        $otherDevice = $this->login($first)->assertOk()->headers->getCookies()[0]->getValue();
        $current = $this->login($second, $original)->assertOk()->headers->getCookies()[0]->getValue();
        $this->assertFalse(hash_equals($original, $current));
        $this->problem($this->identity($original), 401, 'authentication_required');
        $this->identity($current)->assertOk()->assertJsonPath('email', $second['email']);
        $this->problem($this->withUnencryptedCookie(self::COOKIE, $current)->post(self::ROOT.'logout', [], [
            'X-MallVerse-CSRF' => '0',
        ] + self::HEADERS), 403, 'csrf_failed');
        $this->identity($current)->assertOk();
        $cookie = $this->logout($current)->headers->getCookies()[0];
        $this->assertSame(0, $cookie->getMaxAge());
        $this->assertTrue($cookie->isHttpOnly());
        $this->assertSame('lax', $cookie->getSameSite());
        $this->problem($this->identity($current), 401, 'authentication_required');
        $history = DB::table('mallverse.customer_sessions')->orderBy('id')->pluck('revoked_at')->all();
        $this->logout($current);
        $this->logout('malformed');
        $this->post(self::ROOT.'logout', [], self::HEADERS)->assertNoContent();
        $this->assertSame($history, DB::table('mallverse.customer_sessions')->orderBy('id')->pluck('revoked_at')->all());
        $this->identity($otherDevice)->assertOk()->assertJsonPath('email', $first['email']);
    }

    public function test_expired_missing_unknown_and_malformed_tokens(): void
    {
        $data = $this->data();
        $this->register($data);
        $token = Str::random(43);
        DB::insert("INSERT INTO mallverse.customer_sessions (id,customer_id,token_digest,expires_at)
            SELECT ?,id,decode(?, 'hex'),now()+interval '1 microsecond' FROM mallverse.customers",
            [(string) Str::uuid(), hash('sha256', $token)]);
        foreach ([null, '', $token, Str::random(43), Str::random(42), Str::random(44), str_repeat('!', 43)] as $value) {
            $this->problem($this->identity($value), 401, 'authentication_required');
        }
        $this->logout($token);
        $this->assertSame(1, DB::table('mallverse.customer_sessions')->whereNotNull('revoked_at')->count());
    }

    public function test_failed_session_issue_rolls_back_revocation_and_redacts_exception(): void
    {
        $data = $this->data();
        $this->register($data);
        $token = $this->login($data)->assertOk()->headers->getCookies()[0]->getValue();
        DB::connection()->beforeExecuting(function (string $sql): void {
            if (str_contains($sql, 'INSERT INTO mallverse.customer_sessions')) {
                throw new PDOException('SQLSTATE[08006] private driver detail');
            }
        });
        Log::shouldReceive('error')->once()->with('request_failed', \Mockery::on(
            fn ($context) => $context === ['request_id' => request()->attributes->get('request_id'), 'error_type' => PDOException::class]
        ));
        $response = $this->login($data, $token);
        $this->problem($response, 503, 'service_not_ready');
        $response->assertHeaderMissing('Set-Cookie')->assertDontSee('private driver detail');
        $this->identity($token)->assertOk();
    }

    public function test_python_interoperability_and_success_contracts(): void
    {
        $data = $this->data();
        $registration = $this->register($data);
        $wrong = $this->login(['password' => $this->data()['password']] + $data)->assertUnauthorized();
        $login = $this->login($data)->assertOk();
        $token = $login->headers->getCookies()[0]->getValue();
        $current = $this->identity($token)->assertOk();
        $logout = $this->logout($token);
        $hash = DB::table('mallverse.customers')->value('password_hash');
        $digest = DB::selectOne("SELECT encode(token_digest, 'hex') AS digest FROM mallverse.customer_sessions")->digest;

        // Only synthetic, uncommitted fixtures cross the private subprocess pipes.
        $process = new Process([base_path('../backend/.venv/bin/python'), '-B', base_path('tests/Support/auth_reference.py')]);
        $process->setInput(json_encode([
            'data' => $data, 'id' => $login->json('id'), 'hash' => $hash, 'token' => $token, 'digest' => $digest,
        ], JSON_THROW_ON_ERROR));
        $this->assertSame(0, $process->run(), 'Reference ASGI check failed. Check the existing backend Python venv.');
        $reference = json_decode($process->getOutput(), true, 16, JSON_THROW_ON_ERROR);

        $contracts = array_map(function (TestResponse $response) {
            $body = json_decode($response->getContent(), true);
            unset($body['request_id']);

            return [$response->getStatusCode(), $body];
        }, [$registration, $wrong, $login, $current, $logout]);
        $this->assertEquals($reference['contracts'], $contracts);
        $this->assertTrue($reference['php_digest_matches']);
        $this->assertTrue(Credentials::fromJson(json_encode($data))->verify($reference['hash']));
        $this->assertFalse(Credentials::fromJson(json_encode($this->data()))->verify($reference['hash']));

        DB::insert("INSERT INTO mallverse.customer_sessions (id,customer_id,token_digest,expires_at)
            VALUES (?, ?, decode(?, 'hex'), now()+interval '1 hour')",
            [(string) Str::uuid(), $login->json('id'), $reference['python_digest']]);
        $this->identity($reference['python_token'])->assertOk()->assertExactJson($login->json());
    }

    public function test_legacy_login_and_production_cookie_security(): void
    {
        config([
            'app.env' => 'production', 'app.url' => 'https://shop.example.com', 'network.proxies' => '',
            'customer.secure' => true, 'customer.session_seconds' => 300, 'cors.allowed_origins' => ['https://shop.example.com'],
        ]);
        $data = $this->data();
        $data['password'] = 'legacy '.bin2hex(random_bytes(12));
        DB::table('mallverse.customers')->insert([
            'id' => (string) Str::uuid(), 'email' => $data['email'],
            'password_hash' => Credentials::fromJson(json_encode($data))->hash(),
        ]);
        $headers = ['Origin' => 'https://shop.example.com'] + self::HEADERS;
        $this->problem($this->postJson('http://shop.example.com'.self::ROOT.'login', $data,
            $headers + ['X-Forwarded-Proto' => 'https']), 403, 'https_required');
        $base = 'https://shop.example.com'.self::ROOT;
        $this->problem($this->postJson($base.'register', $data, $headers), 422, 'weak_password');
        $login = $this->postJson($base.'login', $data, $headers)->assertOk();
        $cookie = $login->headers->getCookies()[0];
        $this->assertEqualsWithDelta(300, $cookie->getMaxAge(), 1);
        $this->call('GET', $base.'me', cookies: [self::COOKIE => $cookie->getValue()])->assertUnauthorized();
        $logout = $this->call('POST', $base.'logout', cookies: [$cookie->getName() => $cookie->getValue()],
            server: ['HTTP_ORIGIN' => 'https://shop.example.com', 'HTTP_X_MALLVERSE_CSRF' => '1'])->assertNoContent();
        $deleted = $logout->headers->getCookies()[0];
        $this->assertSame(0, $deleted->getMaxAge());
        foreach ([$login, $logout] as $response) {
            $response->assertHeader('Cache-Control', 'no-store')->assertHeader('Vary', 'Origin')
                ->assertHeader('Strict-Transport-Security')->assertHeader('X-Request-ID');
        }
        foreach ([$cookie, $deleted] as $item) {
            $this->assertSame('__Host-mallverse_session', $item->getName());
            $this->assertTrue($item->isSecure());
            $this->assertTrue($item->isHttpOnly());
            $this->assertSame('/', $item->getPath());
            $this->assertSame('lax', $item->getSameSite());
            $this->assertNull($item->getDomain());
        }
    }
}
