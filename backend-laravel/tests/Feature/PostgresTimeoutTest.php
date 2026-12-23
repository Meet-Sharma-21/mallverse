<?php

namespace Tests\Feature;

use Illuminate\Database\Connectors\PostgresConnector;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use PDO;
use PDOException;
use Tests\TestCase;

final class PostgresTimeoutTest extends TestCase
{
    private function postgresOptions(?string $value): array
    {
        $key = 'DB_CONNECT_TIMEOUT';
        $original = [$_SERVER[$key] ?? null, $_ENV[$key] ?? null, getenv($key)];
        try {
            unset($_SERVER[$key], $_ENV[$key]);
            putenv($key);
            if ($value !== null) {
                $_SERVER[$key] = $_ENV[$key] = $value;
            }

            return (require config_path('database.php'))['connections']['pgsql']['options'];
        } finally {
            unset($_SERVER[$key], $_ENV[$key]);
            if ($original[0] !== null) {
                $_SERVER[$key] = $original[0];
            }
            if ($original[1] !== null) {
                $_ENV[$key] = $original[1];
            }
            if ($original[2] !== false) {
                putenv($key.'='.$original[2]);
            }
        }
    }

    public function test_only_bounded_integer_seconds_reach_the_connector(): void
    {
        $connector = new PostgresConnector;
        foreach ([null, '', 'invalid', '1', '-2', '0', '11', '99999999999999999999', '2.5', '2e0', 'true'] as $value) {
            $this->assertSame(3, $this->postgresOptions($value)[PDO::ATTR_TIMEOUT]);
        }
        foreach ([2, 4, 10] as $seconds) {
            $options = $connector->getOptions(['options' => $this->postgresOptions((string) $seconds)]);
            $this->assertSame($connector->getDefaultOptions() + [PDO::ATTR_TIMEOUT => $seconds], $options);
        }
    }

    public function test_timeout_survives_laravel_config_cache_export(): void
    {
        // Exercise the config:cache PHP export format with only non-secret options.
        $cache = tmpfile();
        try {
            fwrite($cache, '<?php return '.var_export(['options' => $this->postgresOptions('5')], true).';');
            fflush($cache);
            $compiled = require stream_get_meta_data($cache)['uri'];
            $this->assertSame(5, (new PostgresConnector)->getOptions($compiled)[PDO::ATTR_TIMEOUT]);
        } finally {
            fclose($cache);
        }
    }

    public function test_stalled_handshakes_preserve_api_contracts_and_recovery(): void
    {
        // The kernel accepts TCP into the backlog. Nothing replies to the startup message.
        $listener = stream_socket_server('tcp://127.0.0.1:0');
        $original = config('database.connections.pgsql');
        try {
            $port = explode(':', stream_socket_get_name($listener, false))[1];
            config(['database.connections.pgsql' => array_replace($original, [
                'host' => '127.0.0.1', 'url' => null, 'port' => $port, 'password' => bin2hex(random_bytes(16)), 'options' => $this->postgresOptions('2'),
            ])]);
            DB::purge('pgsql');
            $this->get('/api/v1/health/live')->assertOk()->assertExactJson(['status' => 'live']);
            $this->assertFalse(@stream_socket_accept($listener, 0));

            Log::shouldReceive('error')->twice()->with('request_failed', \Mockery::on(
                fn (array $context) => array_keys($context) === ['request_id', 'error_type']
                    && $context['request_id'] === request()->attributes->get('request_id')
                    && is_a($context['error_type'], PDOException::class, true)
            ));
            foreach (['health/ready', 'malls', 'auth/me'] as $path) {
                $start = hrtime(true);
                $response = $this->call('GET', '/api/v1/'.$path, cookies: ['mallverse_session' => str_repeat('a', 43)]);
                $elapsed = (hrtime(true) - $start) / 1e9;
                $id = $response->headers->get('X-Request-ID');
                $this->assertMatchesRegularExpression('/^[a-f0-9]{32}$/D', $id);
                $response->assertStatus(503)->assertHeader('Content-Type', 'application/problem+json')
                    ->assertExactJson([
                        'type' => 'urn:mallverse:problem:service_not_ready',
                        'title' => 'Catalogue service is not ready.',
                        'status' => 503, 'code' => 'service_not_ready', 'request_id' => $id,
                    ]);
                if ($path === 'auth/me') {
                    $response->assertHeader('Cache-Control', 'no-store')->assertHeaderMissing('Set-Cookie');
                }
                $this->assertGreaterThanOrEqual(1.8, $elapsed);
                $this->assertLessThan(5, $elapsed);
                $accepted = stream_socket_accept($listener, 0);
                $this->assertIsResource($accepted);
                fclose($accepted);
                $this->assertFalse(@stream_socket_accept($listener, 0), 'Unexpected connection retry');
            }
        } finally {
            fclose($listener);
            config(['database.connections.pgsql' => $original]);
            DB::purge('pgsql');
        }
        $this->get('/api/v1/health/ready')->assertOk()->assertExactJson(['status' => 'ready']);
    }
}
