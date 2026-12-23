<?php

namespace Tests\Feature;

use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\TestCase;

final class NetworkBoundaryTest extends TestCase
{
    private const ORIGIN = 'https://shop.example.com';

    private const EDGE = '192.0.2.20';

    private const CLIENT = '198.51.100.24';

    private const HOP = ['X-Forwarded-Proto' => 'https', 'X-Forwarded-For' => self::CLIENT];

    protected function setUp(): void
    {
        parent::setUp();
        // Override this guarded application's policy only. Keep database identity and drivers unchanged.
        config([
            'app.env' => 'production', 'app.url' => self::ORIGIN, 'app.debug' => false,
            'network.proxies' => '', 'network.hsts_seconds' => '300',
            'customer.secure' => true, 'cors.allowed_origins' => [self::ORIGIN],
        ]);
        Route::get('/api/network-test', fn (Request $request) => response()->json([
            'ip' => $request->ip(), 'origin' => $request->getSchemeAndHttpHost(),
            'url' => url('/api/v1/malls'),
        ], headers: ['Server' => 'test', 'X-Powered-By' => 'test']));
    }

    private function security(TestResponse $response, bool $accepted = true): void
    {
        $response->assertHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
            ->assertHeader('Referrer-Policy', 'no-referrer')
            ->assertHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
            ->assertHeader('X-Content-Type-Options', 'nosniff')->assertHeader('X-Frame-Options', 'DENY')
            ->assertHeaderMissing('Server')->assertHeaderMissing('X-Powered-By');
        if ($accepted) {
            $response->assertHeader('Strict-Transport-Security', 'max-age=300');
        } else {
            $response->assertHeaderMissing('Strict-Transport-Security');
        }
    }

    private function errorResponse(TestResponse $response, int $status, string $code, bool $accepted = false): void
    {
        $this->security($response, $accepted);
        $id = $response->headers->get('X-Request-ID');
        $this->assertMatchesRegularExpression('/^[a-f0-9]{32}$/D', $id);
        $response->assertStatus($status)->assertHeaderMissing('Location')->assertHeaderMissing('Set-Cookie')
            ->assertHeader('Content-Type', 'application/problem+json')->assertJsonPath('code', $code)
            ->assertJsonPath('request_id', $id)->assertJsonPath('status', $status);
    }

    public function test_no_insecure_api_or_probe_exception_and_no_post_redirect(): void
    {
        foreach (['health/live', 'health/ready', 'malls', 'auth/me'] as $path) {
            $this->errorResponse($this->get('http://shop.example.com/api/v1/'.$path, self::HOP), 403, 'https_required');
        }
        foreach (['register', 'login', 'logout'] as $path) {
            $response = $this->postJson('http://shop.example.com/api/v1/auth/'.$path, [], self::HOP + [
                'Origin' => self::ORIGIN, 'X-MallVerse-CSRF' => '1',
            ]);
            $this->errorResponse($response, 403, 'https_required');
            $response->assertHeader('Cache-Control', 'no-store')->assertHeader('Vary', 'Origin');
        }
        $this->errorResponse($this->options('http://shop.example.com/api/v1/auth/login', [], [
            'Origin' => self::ORIGIN, 'Access-Control-Request-Method' => 'POST',
        ])->assertHeaderMissing('Access-Control-Allow-Origin'), 403, 'https_required');
    }

    public function test_untrusted_forwarding_cannot_change_client_or_generated_urls(): void
    {
        $this->withServerVariables(['REMOTE_ADDR' => self::CLIENT]);
        $response = $this->get(self::ORIGIN.'/api/network-test', [
            'X-Forwarded-Proto' => 'http', 'X-Forwarded-For' => self::EDGE,
            'X-Forwarded-Host' => 'other.example.com', 'X-Forwarded-Port' => '81',
            'X-Forwarded-Prefix' => '/hidden', 'Forwarded' => 'for=192.0.2.99;proto=http',
        ]);
        $response->assertOk()->assertExactJson(['ip' => self::CLIENT, 'origin' => self::ORIGIN, 'url' => self::ORIGIN.'/api/v1/malls']);
        $this->security($response);
    }

    public function test_single_trusted_edge_ip_or_cidr_and_no_trust_leakage(): void
    {
        foreach ([[self::EDGE, self::EDGE], ['192.0.2.0/24', self::EDGE], ['2001:db8:1::/64', '2001:db8:1::1']] as [$trust,$peer]) {
            config(['network.proxies' => $trust]);
            $this->withServerVariables(['REMOTE_ADDR' => $peer]);
            $response = $this->get('http://shop.example.com/api/network-test', self::HOP);
            $response->assertOk()->assertJsonPath('ip', self::CLIENT)->assertJsonPath('url', self::ORIGIN.'/api/v1/malls');
            $this->security($response);
            $this->assertSame([], Request::getTrustedProxies());
            $this->assertSame([], Request::getTrustedHosts());
        }
        $this->withServerVariables(['REMOTE_ADDR' => self::CLIENT]);
        $this->errorResponse($this->get('http://shop.example.com/api/network-test', self::HOP), 403, 'https_required');
    }

    public function test_trusted_edge_must_supply_one_consistent_pair(): void
    {
        config(['network.proxies' => self::EDGE]);
        $this->withServerVariables(['REMOTE_ADDR' => self::EDGE]);
        $path = self::ORIGIN.'/api/network-test';
        foreach ([
            [], ['X-Forwarded-Proto' => 'https'], ['X-Forwarded-For' => self::CLIENT],
            ['Forwarded' => 'proto=https'] + self::HOP, ['X-Forwarded-Host' => 'other.example.com'] + self::HOP,
            ['X-Forwarded-Port' => '443'] + self::HOP, ['X-Forwarded-Prefix' => '/other'] + self::HOP,
            ['X-Forwarded-For' => 'invalid'] + self::HOP, ['X-Forwarded-For' => self::EDGE] + self::HOP,
            ['X-Forwarded-For' => '::ffff:192.0.2.20'] + self::HOP, ['X-Forwarded-For' => '::'] + self::HOP,
            ['X-Forwarded-For' => '192.0.2.1, 192.0.2.2'] + self::HOP,
            ['X-Forwarded-Proto' => 'https, http'] + self::HOP, ['X-Forwarded-Proto' => 'ssl'] + self::HOP,
        ] as $headers) {
            $this->errorResponse($this->get($path, $headers), 400, 'invalid_forwarding');
        }
        $this->errorResponse($this->get($path, ['X-Forwarded-Proto' => 'http'] + self::HOP), 403, 'https_required');
    }

    public function test_authority_is_exact_even_before_framework_normalization(): void
    {
        foreach ([null, 'other.example.com', 'shop.example.com.evil', 'sub.shop.example.com', 'shop.example.com.',
            'shop.example.com:80', 'shop.example.com:0443', 'shop.example.com:99999', 'shop.example.com ',
            'shop.example.com@evil', 'shop.example.com,other.example.com', ['shop.example.com', 'shop.example.com']] as $host) {
            $request = Request::create(self::ORIGIN.'/api/v1/health/live');
            if ($host === null) {
                $request->headers->remove('host');
            } else {
                $request->headers->set('host', $host);
            }
            $response = $this->app->make(Kernel::class)->handle($request);
            $this->errorResponse(TestResponse::fromBaseResponse($response), 400, 'host_denied');
        }
        $this->get('https://SHOP.EXAMPLE.COM:443/api/v1/health/live')->assertOk();
        config(['app.url' => self::ORIGIN.':8443']);
        $this->get(self::ORIGIN.':8443/api/v1/health/live')->assertOk();
        $this->errorResponse($this->get(self::ORIGIN.'/api/v1/health/live'), 400, 'host_denied');
    }

    public static function invalidConfiguration(): iterable
    {
        foreach ([null, '', '*', 'http://shop.example.com', 'https://*.example.com', 'https://user@shop.example.com', 'https://bad-.example.com', 'https://shop.example.com/path', 'https://shop.example.com:65536'] as $url) {
            yield ['app.url', $url];
        }
        foreach (['*', '**', 'REMOTE_ADDR', 'private_ranges', '192.0.2.2,', 'bad', '0.0.0.0/0', '::/0',
            '0:0:0:0:0:0:0:0/64', '::ffff:0:0/96', '10.0.0.0/8', '2001:db8::/32',
            '192.0.2.3/24', '192.0.2.1/33', '192.0.2.1/32/1'] as $trust) {
            yield ['network.proxies', $trust];
        }
        yield ['customer.secure', false];
        yield ['network.hsts_seconds', '300; preload'];
    }

    #[DataProvider('invalidConfiguration')]
    public function test_configuration_fails_closed(string $key, mixed $value): void
    {
        config([$key => $value]);
        $this->errorResponse($this->get(self::ORIGIN.'/api/v1/health/live'), 503, 'service_not_ready');
    }

    public function test_headers_preserve_caches_and_protect_auth_errors_and_preflight(): void
    {
        $path = self::ORIGIN.'/api/v1/';
        $catalogue = $this->get($path.'malls')->assertOk()->assertHeaderMissing('Cache-Control')
            ->assertHeader('Vary', '*')->assertHeader('Expires', 'Thu, 01 Jan 1970 00:00:00 GMT');
        $this->security($catalogue);
        $this->errorResponse($this->get($path.'missing'), 404, 'http_404', true);
        $this->errorResponse($this->get($path.'auth/me')->assertHeader('Cache-Control', 'no-store'), 401, 'authentication_required', true);
        $this->errorResponse($this->post($path.'auth/logout', [], ['Origin' => self::ORIGIN]), 403, 'csrf_failed', true);
        $this->errorResponse($this->post($path.'auth/logout', [], ['Origin' => self::ORIGIN.'.evil', 'X-MallVerse-CSRF' => '1']), 403, 'origin_denied', true);
        foreach ([self::ORIGIN => 200, 'https://other.example.com' => 400] as $origin => $status) {
            $preflight = $this->options($path.'auth/login', [], ['Origin' => $origin, 'Access-Control-Request-Method' => 'POST'])
                ->assertStatus($status)->assertHeaderMissing('X-Request-ID');
            $this->security($preflight);
        }
        config(['network.hsts_seconds' => '0']);
        $this->get($path.'health/live')->assertHeader('Strict-Transport-Security', 'max-age=0');
    }

    public function test_sanitized_failure_keeps_security_headers(): void
    {
        Log::spy();
        Route::get('/api/v1/auth/failure', fn () => throw new RuntimeException('synthetic detail'));
        $response = $this->get(self::ORIGIN.'/api/v1/auth/failure');
        $this->errorResponse($response, 500, 'internal_error', true);
        $response->assertHeader('Cache-Control', 'no-store')->assertDontSee('synthetic detail');
        Log::shouldHaveReceived('error')->once()->with('request_failed', [
            'request_id' => $response->headers->get('X-Request-ID'), 'error_type' => RuntimeException::class,
        ]);
    }

    public function test_local_http_and_backend_address_preserved(): void
    {
        config(['app.env' => 'local', 'customer.secure' => false, 'network.proxies' => self::EDGE]);
        $this->withServerVariables(['REMOTE_ADDR' => self::EDGE]);
        $this->get('http://localhost:5173/api/network-test', self::HOP)->assertOk()
            ->assertHeaderMissing('Strict-Transport-Security')->assertHeaderMissing('Content-Security-Policy')
            ->assertJsonPath('ip', self::EDGE)->assertJsonPath('origin', 'http://localhost:5173');
        $this->get('http://127.0.0.1:8001/api/v1/health/live')->assertOk();
    }
}
