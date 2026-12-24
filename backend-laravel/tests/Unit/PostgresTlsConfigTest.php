<?php

namespace Tests\Unit;

use Illuminate\Container\Container;
use Illuminate\Database\Connectors\PostgresConnector;
use Illuminate\Foundation\Application;
use PHPUnit\Framework\TestCase;
use ReflectionMethod;
use RuntimeException;

final class PostgresTlsConfigTest extends TestCase
{
    private const ENV_KEYS = [
        'APP_ENV', 'DB_URL', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME',
        'DB_CHARSET', 'DB_SSLMODE', 'DB_SSLROOTCERT', 'DB_SSLCERT', 'DB_SSLKEY',
        'DB_CONNECT_TIMEOUT',
    ];

    /** @param array<string, string|null> $overrides */
    private function loadPgsqlConfig(array $overrides): array
    {
        $previousContainer = Container::getInstance();
        Container::setInstance(new Application(dirname(__DIR__, 2)));
        $saved = [];
        foreach (self::ENV_KEYS as $key) {
            $saved[$key] = [$_SERVER[$key] ?? null, $_ENV[$key] ?? null, getenv($key)];
            unset($_SERVER[$key], $_ENV[$key]);
            putenv($key);
        }

        try {
            foreach ($overrides as $key => $value) {
                if ($value !== null) {
                    $_SERVER[$key] = $_ENV[$key] = $value;
                    putenv($key.'='.$value);
                }
            }

            return (require dirname(__DIR__, 2).'/config/database.php')['connections']['pgsql'];
        } finally {
            Container::setInstance($previousContainer);
            foreach (self::ENV_KEYS as $key) {
                unset($_SERVER[$key], $_ENV[$key]);
                putenv($key);
                if ($saved[$key][0] !== null) {
                    $_SERVER[$key] = $saved[$key][0];
                }
                if ($saved[$key][1] !== null) {
                    $_ENV[$key] = $saved[$key][1];
                }
                if ($saved[$key][2] !== false) {
                    putenv($key.'='.$saved[$key][2]);
                }
            }
        }
    }

    public function test_local_and_testing_preserve_prefer_default(): void
    {
        foreach (['local', 'testing'] as $env) {
            $cfg = $this->loadPgsqlConfig(['APP_ENV' => $env, 'DB_HOST' => '127.0.0.1']);
            $this->assertSame('prefer', $cfg['sslmode']);
            $this->assertArrayNotHasKey('sslrootcert', $cfg);
            $this->assertArrayNotHasKey('sslcert', $cfg);
            $this->assertArrayNotHasKey('sslkey', $cfg);
        }
    }

    public function test_non_local_defaults_to_verify_full_without_custom_ca(): void
    {
        foreach (['production', 'staging', null, ''] as $env) {
            $cfg = $this->loadPgsqlConfig(['APP_ENV' => $env, 'DB_HOST' => 'db.example.com']);
            $this->assertSame('verify-full', $cfg['sslmode']);
            $this->assertNull($cfg['url']);
            $this->assertArrayNotHasKey('sslrootcert', $cfg);
        }
    }

    public function test_non_local_rejects_downgrades_loopback_tcp_and_db_url(): void
    {
        foreach (['disable', 'allow', 'prefer', 'require', 'verify-ca', 'invalid'] as $mode) {
            foreach (['db.example.com', '127.0.0.1', '::1', 'localhost'] as $host) {
                $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => $host, 'DB_SSLMODE' => $mode]);
            }
        }

        $this->expectGenericFailure([
            'APP_ENV' => 'production',
            'DB_HOST' => 'db.example.com',
            'DB_URL' => 'postgres://user:secret@db.example.com:5432/app?sslmode=disable',
        ]);
        $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => '']);
        $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com;sslmode=disable']);
        $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db1.example.com,db2.example.com']);
        $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => '/var/run/../tmp']);
        $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com\\evil']);

        // Valid IPv4, IPv6, and hostname remain accepted with verify-full.
        foreach (['127.0.0.1', '::1', 'db.example.com'] as $validHost) {
            $cfg = $this->loadPgsqlConfig(['APP_ENV' => 'production', 'DB_HOST' => $validHost]);
            $this->assertSame('verify-full', $cfg['sslmode']);
            $this->assertSame($validHost, $cfg['host']);
        }
    }

    public function test_non_local_validates_dsn_parameters_port_database_and_charset(): void
    {
        foreach (['0', '65536', '-1', '05432', '', '5432;sslmode=disable', 'abc'] as $badPort) {
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_PORT' => $badPort]);
        }
        foreach (['1', '5432', '55432', '65535'] as $okPort) {
            $cfg = $this->loadPgsqlConfig(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_PORT' => $okPort]);
            $this->assertSame($okPort, $cfg['port']);
        }

        foreach (["app' sslmode=disable", 'app;foo', 'app\\foo', '', '-bad', str_repeat('a', 64)] as $badDb) {
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_DATABASE' => $badDb]);
        }
        foreach (['laravel', 'mallverse_prod', 'db-1.main'] as $okDb) {
            $cfg = $this->loadPgsqlConfig(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_DATABASE' => $okDb]);
            $this->assertSame($okDb, $cfg['database']);
        }

        foreach (["utf8';sslmode=disable", 'utf8\\foo', 'utf8 foo', ''] as $badCharset) {
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_CHARSET' => $badCharset]);
        }
        foreach (['utf8', 'UTF8', 'utf-8'] as $okCharset) {
            $cfg = $this->loadPgsqlConfig(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_CHARSET' => $okCharset]);
            $this->assertSame($okCharset, $cfg['charset']);
        }
    }

    public function test_unix_socket_allows_explicit_disable_without_certs(): void
    {
        $cfg = $this->loadPgsqlConfig([
            'APP_ENV' => 'production',
            'DB_HOST' => '/var/run/postgresql',
            'DB_SSLMODE' => 'disable',
        ]);
        $this->assertSame('disable', $cfg['sslmode']);
        $this->assertSame('/var/run/postgresql', $cfg['host']);

        $this->expectGenericFailure([
            'APP_ENV' => 'production',
            'DB_HOST' => '/var/run/postgresql',
            'DB_SSLMODE' => 'prefer',
        ]);
        $this->expectGenericFailure([
            'APP_ENV' => 'production',
            'DB_HOST' => '/var/run/postgresql',
            'DB_SSLMODE' => 'disable',
            'DB_SSLROOTCERT' => 'system',
        ]);
    }

    public function test_system_and_custom_ca_and_paired_client_certificates(): void
    {
        $dir = '/private/tmp/mallverse-pgcfg-'.bin2hex(random_bytes(8));
        mkdir($dir, 0700, true);
        try {
            $ca = $dir.'/ca.pem';
            $cert = $dir.'/client.pem';
            $key = $dir.'/client.key';
            $weakKey = $dir.'/weak.key';
            file_put_contents($ca, "ca-fixture\n");
            file_put_contents($cert, "cert-fixture\n");
            file_put_contents($key, "key-fixture\n");
            file_put_contents($weakKey, "weak-key-fixture\n");
            chmod($ca, 0644);
            chmod($cert, 0644);
            chmod($key, 0600);
            chmod($weakKey, 0644);

            $sys = $this->loadPgsqlConfig([
                'APP_ENV' => 'production',
                'DB_HOST' => 'db.example.com',
                'DB_SSLROOTCERT' => 'system',
            ]);
            $this->assertSame('system', $sys['sslrootcert']);

            $paired = $this->loadPgsqlConfig([
                'APP_ENV' => 'production',
                'DB_HOST' => 'db.example.com',
                'DB_SSLROOTCERT' => $ca,
                'DB_SSLCERT' => $cert,
                'DB_SSLKEY' => $key,
            ]);
            $this->assertSame('verify-full', $paired['sslmode']);
            $this->assertSame($ca, $paired['sslrootcert']);
            $this->assertSame($cert, $paired['sslcert']);
            $this->assertSame($key, $paired['sslkey']);

            // Config cache export preserves TLS options cleanly.
            $cache = tmpfile();
            try {
                fwrite($cache, '<?php return '.var_export($paired, true).';');
                fflush($cache);
                $reloaded = require stream_get_meta_data($cache)['uri'];
                $dsnMethod = new ReflectionMethod(PostgresConnector::class, 'getDsn');
                $dsn = $dsnMethod->invoke(new PostgresConnector, $reloaded);
                $this->assertStringContainsString(';sslmode=verify-full', $dsn);
                $this->assertStringContainsString(";sslrootcert={$ca}", $dsn);
                $this->assertStringContainsString(";sslcert={$cert}", $dsn);
                $this->assertStringContainsString(";sslkey={$key}", $dsn);
            } finally {
                fclose($cache);
            }

            // Runtime-owned 0400 client key is accepted; runtime-owned 0640 and 0700 are rejected per libpq rules.
            // (Root-owned 0640/0440 requires root ownership and cannot be synthesized without sudo.)
            chmod($key, 0400);
            $this->assertSame($key, $this->loadPgsqlConfig([
                'APP_ENV' => 'production',
                'DB_HOST' => 'db.example.com',
                'DB_SSLCERT' => $cert,
                'DB_SSLKEY' => $key,
            ])['sslkey']);
            foreach ([0640, 0700, 0660] as $badMode) {
                chmod($key, $badMode);
                $this->expectGenericFailure([
                    'APP_ENV' => 'production',
                    'DB_HOST' => 'db.example.com',
                    'DB_SSLCERT' => $cert,
                    'DB_SSLKEY' => $key,
                ]);
            }
            chmod($key, 0600);

            // Reject incomplete pairs, missing/invalid/injected/backslash paths, directory, and world-readable key.
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLCERT' => $cert]);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLKEY' => $key]);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLROOTCERT' => $dir.'/missing.pem']);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLROOTCERT' => $dir]);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLROOTCERT' => 'relative/ca.pem']);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLROOTCERT' => $ca.';sslmode=disable']);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLROOTCERT' => $dir.'\\ca.pem']);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLROOTCERT' => $dir.'/../ca.pem']);
            $this->expectGenericFailure(['APP_ENV' => 'production', 'DB_HOST' => 'db.example.com', 'DB_SSLCERT' => $cert, 'DB_SSLKEY' => $weakKey]);
            $this->expectGenericFailure([
                'APP_ENV' => 'production',
                'DB_HOST' => '/var/run/postgresql',
                'DB_SSLMODE' => 'disable',
                'DB_SSLCERT' => $cert,
                'DB_SSLKEY' => $key,
            ]);
        } finally {
            foreach (glob($dir.'/*') ?: [] as $file) {
                @unlink($file);
            }
            @rmdir($dir);
        }
    }

    /** @param array<string, string|null> $overrides */
    private function expectGenericFailure(array $overrides): void
    {
        try {
            $this->loadPgsqlConfig($overrides);
            $this->fail('Expected RuntimeException for invalid PostgreSQL TLS configuration.');
        } catch (RuntimeException $e) {
            $this->assertSame('Invalid PostgreSQL TLS configuration.', $e->getMessage());
        }
    }
}
