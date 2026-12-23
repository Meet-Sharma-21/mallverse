<?php

namespace Tests\Feature;

use App\Customer\AuthLimiter;
use Illuminate\Support\Facades\DB;
use Tests\Support\CustomerTestCase;

final class CustomerPolicyTest extends CustomerTestCase
{
    public function test_origin_and_csrf_are_required_for_every_write(): void
    {
        foreach (['login', 'register', 'logout'] as $route) {
            foreach ([
                [], ['Origin' => self::HEADERS['Origin']], ['X-MallVerse-CSRF' => '1'],
                ['X-MallVerse-CSRF' => 'true'] + self::HEADERS,
                ['X-MallVerse-CSRF' => '1, 1'] + self::HEADERS,
            ] as $headers) {
                $this->problem($this->postJson(self::ROOT.$route, [], $headers), 403, 'csrf_failed');
            }
            foreach (['null', '*', 'http://localhost:5173/', 'http://localhost:5173.invalid',
                'http://localhost:5173@other.example', 'https://external.example', 'http://localhost:5173, http://localhost:5173'] as $origin) {
                $response = $this->postJson(self::ROOT.$route, [], ['Origin' => $origin] + self::HEADERS);
                $this->problem($response, 403, 'origin_denied');
                $response->assertHeaderMissing('Access-Control-Allow-Origin');
            }
        }
        foreach (['http://127.0.0.1:5173', 'http://localhost:5173'] as $origin) {
            $this->post(self::ROOT.'logout', [], ['Origin' => $origin] + self::HEADERS)
                ->assertNoContent()->assertHeader('Access-Control-Allow-Origin', $origin)
                ->assertHeader('Access-Control-Allow-Credentials', 'true');
            $this->problem($this->get(self::ROOT.'me', ['Origin' => $origin]), 401, 'authentication_required');
        }
        $this->problem($this->get(self::ROOT.'me', ['Origin' => 'null']), 403, 'origin_denied');
        $this->problem($this->get(self::ROOT.'me', ['X-Request-ID' => 'forged']), 401, 'authentication_required');
    }

    public function test_only_wire_methods_are_accepted(): void
    {
        $this->problem($this->get(self::ROOT.'login')->assertHeader('Allow', 'POST'), 405, 'http_405');
        $this->call('HEAD', self::ROOT.'me')->assertStatus(405)->assertHeader('Allow', 'GET');
        $this->problem($this->post(self::ROOT.'me', [], self::HEADERS), 405, 'http_405');
        $this->problem($this->post(self::ROOT.'logout', ['_method' => 'GET']), 403, 'csrf_failed');
        $this->problem($this->post(self::ROOT.'login', [], ['X-HTTP-Method-Override' => 'OPTIONS']), 403, 'csrf_failed');
    }

    public function test_body_framing_is_checked_before_identity_or_hash_work(): void
    {
        $server = [
            'HTTP_ORIGIN' => self::HEADERS['Origin'], 'HTTP_X_MALLVERSE_CSRF' => '1',
            'CONTENT_TYPE' => 'application/json; charset=utf-8',
        ];
        foreach (['register', 'login'] as $operation) {
            foreach ([
                [['CONTENT_TYPE' => 'text/plain'], 415, 'json_required'],
                [[], 411, 'length_required'],
                [['CONTENT_LENGTH' => '-1'], 411, 'length_required'],
                [['CONTENT_LENGTH' => '2', 'HTTP_TRANSFER_ENCODING' => 'chunked'], 411, 'length_required'],
                [['CONTENT_LENGTH' => '8193'], 413, 'request_too_large'],
                [['CONTENT_LENGTH' => '00002'], 413, 'request_too_large'],
                [['CONTENT_LENGTH' => '2'], 422, 'invalid_request'],
            ] as [$override, $status, $code]) {
                $result = $this->call('POST', self::ROOT.$operation, server: $override + $server, content: '{}');
                $this->problem($result, $status, $code);
            }
        }
        $this->problem($this->postJson(self::ROOT.'login', ['body' => str_repeat('x', 8192)], self::HEADERS),
            413, 'request_too_large');
        $this->problem($this->call('POST', self::ROOT.'register', server: $server + ['CONTENT_LENGTH' => '1'], content: '{'),
            422, 'invalid_request');
    }

    public function test_invalid_fields_and_weak_registration_are_rejected_before_writes(): void
    {
        foreach ([
            ['email' => 'bad'], ['email' => 'a@invalid'], ['email' => 'é@example.com'], ['email' => 'a..b@example.com'],
            ['email' => 'box@local.test'], ['email' => 'me@localhost'], ['email' => 'x@a.123'],
            ['password' => 17], ['password' => ''], ['password' => str_repeat('x', 129)], ['disabled' => true],
            ['password' => ['not a string']], ['email' => null], ['password' => null],
        ] as $override) {
            $this->problem($this->postJson(self::ROOT.'register', $override + $this->data(), self::HEADERS), 422, 'invalid_request');
        }
        foreach (['Breez7!', 'breeze7!', 'BREEZE7!', 'Breezes!', 'Breeze 7', 'Aa1!Aa1!', 'Password1!', 'MallVerse123!',
            'E'."\u{301}".'toil3!', 'Welcome123!'] as $weak) {
            $this->problem($this->postJson(self::ROOT.'register', ['password' => $weak] + $this->data(), self::HEADERS),
                422, 'weak_password');
        }
        $this->problem($this->postJson(self::ROOT.'register', ['email' => 'sample@example.com', 'password' => 'Sample99!'], self::HEADERS),
            422, 'weak_password');
        $this->assertSame(0, DB::table('mallverse.customers')->count());
    }

    public function test_unicode_categories_and_length_boundaries(): void
    {
        foreach (['Breeze7!', 'Étoile٣_', 'Aa2'.str_repeat('🌙', 125)] as $password) {
            $this->postJson(self::ROOT.'register', ['password' => $password] + $this->data(), self::HEADERS)->assertNoContent();
        }
        $this->problem($this->postJson(self::ROOT.'register', ['password' => 'Aa2'.str_repeat('🌙', 126)] + $this->data(), self::HEADERS),
            422, 'invalid_request');
        $this->assertSame(3, DB::table('mallverse.customers')->count());
    }

    public function test_address_limit_is_shared_and_ignores_spoofed_forwarding_headers(): void
    {
        for ($i = 0; $i < 30; $i++) {
            $this->postJson(self::ROOT.($i % 2 ? 'login' : 'register'), [], [
                'X-Forwarded-For' => '192.0.2.'.$i, 'X-Real-IP' => '192.0.2.'.$i,
            ] + self::HEADERS)->assertStatus(422);
        }
        $response = $this->postJson(self::ROOT.'login', [], self::HEADERS);
        $this->problem($response, 429, 'rate_limited');
        $response->assertHeader('Retry-After', '60');
        $this->get('/api/v1/health/live')->assertOk();
        $this->get('/api/v1/malls')->assertOk();
        $this->travel(61)->seconds();
        $this->postJson(self::ROOT.'register', [], self::HEADERS)->assertStatus(422);
    }

    public function test_trusted_edge_preserves_per_client_address_limits(): void
    {
        $origin = 'https://shop.example.com';
        config([
            'app.env' => 'production', 'app.url' => $origin, 'customer.secure' => true,
            'network.proxies' => '192.0.2.20', 'cors.allowed_origins' => [$origin],
        ]);
        $this->withServerVariables(['REMOTE_ADDR' => '192.0.2.20']);
        $headers = ['Origin' => $origin, 'X-Forwarded-Proto' => 'https', 'X-MallVerse-CSRF' => '1'];
        for ($i = 0; $i < 30; $i++) {
            app(AuthLimiter::class)->address('2001:db8::1');
        }
        $url = $origin.self::ROOT.'login';
        $this->problem($this->postJson($url, [], $headers + ['X-Forwarded-For' => '2001:db8:0:0:0:0:0:1']), 429, 'rate_limited');
        $this->problem($this->postJson($url, [], $headers + ['X-Forwarded-For' => '2001:db8::2']), 422, 'invalid_request');
    }

    public function test_identity_limits_are_normalized_scoped_and_expire(): void
    {
        $data = ['email' => 'sample@example.com', 'password' => 'weak'];
        for ($i = 0; $i < 5; $i++) {
            $this->postJson(self::ROOT.'register', $data, self::HEADERS)->assertStatus(422);
        }
        $data['email'] = '  SAMPLE@EXAMPLE.COM ';
        $denied = $this->postJson(self::ROOT.'register', $data, self::HEADERS);
        $this->problem($denied, 429, 'rate_limited');
        $denied->assertHeader('Retry-After', '60');
        $this->problem($this->postJson(self::ROOT.'login', $data, self::HEADERS), 401, 'invalid_credentials');
        $this->travel(61)->seconds();
        $this->problem($this->postJson(self::ROOT.'register', $data, self::HEADERS), 422, 'weak_password');
    }
}
