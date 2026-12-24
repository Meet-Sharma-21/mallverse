<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\Route;
use Symfony\Component\Process\Process;
use Tests\TestCase;

final class PrivateResourcesTest extends TestCase
{
    public function test_local_disk_http_serving_is_disabled_and_routes_absent(): void
    {
        $this->assertFalse(config('filesystems.disks.local.serve'));
        $this->assertFileDoesNotExist(public_path('storage'));

        $routes = collect(Route::getRoutes()->getRoutes());
        $this->assertNull($routes->first(fn ($route) => str_starts_with((string) $route->getName(), 'storage.')));
        $this->assertNull($routes->first(fn ($route) => str_starts_with($route->uri(), 'storage/')));
        $this->assertNull($routes->first(fn ($route) => $route->uri() === '/'));
        $this->assertNull($routes->first(fn ($route) => $route->uri() === 'up'));

        $this->get('/storage/test')->assertNotFound();
        $this->put('/storage/test', ['x' => 'y'])->assertNotFound();
        $this->get('/storage/app/private/auth-testing/buckets.json')->assertNotFound();
    }

    public function test_api_health_and_unknown_api_contracts_are_preserved(): void
    {
        $this->get('/api/v1/health/live')
            ->assertOk()
            ->assertExactJson(['status' => 'live']);

        $this->get('/api/v1/health/ready')
            ->assertOk()
            ->assertExactJson(['status' => 'ready']);

        $response = $this->get('/api/v1/unknown-route');
        $id = $response->headers->get('X-Request-ID');
        $this->assertMatchesRegularExpression('/^[a-f0-9]{32}$/D', (string) $id);
        $response->assertNotFound()
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertExactJson([
                'type' => 'urn:mallverse:problem:http_404',
                'title' => 'Not Found',
                'status' => 404,
                'code' => 'http_404',
                'request_id' => $id,
            ]);
    }

    public function test_laravel_storage_path_env_is_honored(): void
    {
        $tmp = $this->makeTempDir();
        $original = [$_ENV['LARAVEL_STORAGE_PATH'] ?? null, $_SERVER['LARAVEL_STORAGE_PATH'] ?? null];
        try {
            $_ENV['LARAVEL_STORAGE_PATH'] = $_SERVER['LARAVEL_STORAGE_PATH'] = $tmp;
            $this->assertSame($tmp.'/framework/maintenance.php', app()->storagePath('framework/maintenance.php'));
        } finally {
            $this->restoreEnv('LARAVEL_STORAGE_PATH', $original);
            $this->removeDir($tmp);
        }
    }

    public function test_public_index_maintenance_resolution_and_negative_cases(): void
    {
        $base = $this->makeTempDir();
        try {
            $realStorage = $base.'/storage-real';
            mkdir($realStorage.'/framework', 0700, true);
            $symlinkStorage = $base.'/storage-link';
            symlink($realStorage, $symlinkStorage);
            $symlinkAncestor = $base.'/ancestor-link';
            symlink($realStorage, $symlinkAncestor);

            $fwSymlinkStorage = $base.'/storage-fw-link';
            mkdir($fwSymlinkStorage, 0700, true);
            symlink($realStorage.'/framework', $fwSymlinkStorage.'/framework');

            $maintSymlinkStorage = $base.'/storage-maint-link';
            mkdir($maintSymlinkStorage.'/framework', 0700, true);
            $maintTarget = $base.'/maint-target.php';
            file_put_contents($maintTarget, "<?php echo 'MAINT_OK'; exit(0);\n");
            symlink($maintTarget, $maintSymlinkStorage.'/framework/maintenance.php');

            // Invalid/symlinked LARAVEL_STORAGE_PATH values must fail closed with HTTP 500 and zero path disclosure.
            foreach ([
                '',
                'relative/storage',
                $base.'/../escape',
                $base.'/does-not-exist',
                $symlinkStorage,
                $symlinkAncestor.'/framework',
            ] as $badPath) {
                $result = $this->runEntryProbe($badPath);
                $this->assertSame(1, $result['exit'], 'Expected failure for bad path: '.$badPath);
                $this->assertSame('Internal Server Error', trim($result['stdout']));
                $this->assertStringNotContainsString($base, $result['stdout']);
                $this->assertStringNotContainsString($badPath === '' ? 'NONEMPTY_SKIP' : $badPath, $result['stdout']);
            }

            // Valid configured storage with maintenance.php present executes it cleanly.
            file_put_contents($realStorage.'/framework/maintenance.php', "<?php echo 'MAINT_OK'; exit(0);\n");
            $maint = $this->runEntryProbe($realStorage);
            $this->assertSame(0, $maint['exit']);
            $this->assertSame('MAINT_OK', $maint['stdout']);

            // Valid configured storage with maintenance.php absent proceeds past maintenance check.
            unlink($realStorage.'/framework/maintenance.php');
            $absent = $this->runEntryProbe($realStorage);
            $this->assertSame(0, $absent['exit']);
            $this->assertSame('REACHED_AUTOLOAD', $absent['stdout']);

            // Symlinked framework directory or maintenance.php is ignored safely (never required).
            $fwLink = $this->runEntryProbe($fwSymlinkStorage);
            $this->assertSame(0, $fwLink['exit']);
            $this->assertSame('REACHED_AUTOLOAD', $fwLink['stdout']);

            $maintLink = $this->runEntryProbe($maintSymlinkStorage);
            $this->assertSame(0, $maintLink['exit']);
            $this->assertSame('REACHED_AUTOLOAD', $maintLink['stdout']);

            // Unset LARAVEL_STORAGE_PATH falls back cleanly to local storage path.
            $default = $this->runEntryProbe(null);
            $this->assertSame(0, $default['exit']);
            $this->assertSame('REACHED_AUTOLOAD', $default['stdout']);
        } finally {
            $this->removeDir($base);
        }
    }

    public function test_full_front_controller_returns_problem_json_for_api_early_storage_failure(): void
    {
        $base = $this->makeTempDir();
        mkdir($base.'/public', 0700, true);
        mkdir($base.'/vendor', 0700, true);
        mkdir($base.'/bootstrap', 0700, true);
        mkdir($base.'/storage/framework', 0700, true);
        $validStorage = $base.'/storage';
        $badStorage = $base.'/missing-storage';

        // Copy the FULL unmodified public/index.php into the isolated fixture.
        copy(public_path('index.php'), $base.'/public/index.php');
        file_put_contents(
            $base.'/vendor/autoload.php',
            "<?php namespace Illuminate\\Http; class Request { public static function capture(): self { return new self; } }\n"
        );
        file_put_contents(
            $base.'/bootstrap/app.php',
            "<?php return new class { public function handleRequest(\$req) { echo 'REACHED_FULL_BOOTSTRAP'; } };\n"
        );

        $sock = @stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
        $this->assertNotFalse($sock, $errstr);
        $addr = stream_socket_get_name($sock, false);
        fclose($sock);

        $server = new Process([PHP_BINARY, '-d', 'variables_order=EGPCS', '-S', $addr, $base.'/public/index.php'], $base, ['LARAVEL_STORAGE_PATH' => $badStorage]);
        $server->start();
        try {
            $this->waitForPort($addr);
            foreach (['/api/v1/health/live', '/api', '/API/v1/test'] as $apiPath) {
                $resp = $this->rawHttpGet($addr, $apiPath, ['X-Request-ID: forged-client-id']);
                $this->assertSame(500, $resp['status'], $apiPath);
                $this->assertSame('application/problem+json', $resp['headers']['content-type'] ?? null);
                $this->assertSame('no-store', $resp['headers']['cache-control'] ?? null);
                $this->assertSame('nosniff', $resp['headers']['x-content-type-options'] ?? null);
                $this->assertSame(
                    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
                    $resp['headers']['content-security-policy'] ?? null
                );
                $this->assertStringNotContainsString($base, $resp['body']);
                $this->assertStringNotContainsString('forged-client-id', $resp['body']);
                $this->assertSame([
                    'type' => 'urn:mallverse:problem:internal_error',
                    'title' => 'Internal Server Error',
                    'status' => 500,
                    'code' => 'internal_error',
                    'request_id' => null,
                ], json_decode($resp['body'], true));
            }

            // Non-API path (including /apricot prefix) keeps sanitized text/plain 500.
            foreach (['/', '/apricot'] as $htmlPath) {
                $resp = $this->rawHttpGet($addr, $htmlPath);
                $this->assertSame(500, $resp['status'], $htmlPath);
                $this->assertSame('text/plain; charset=utf-8', $resp['headers']['content-type'] ?? null);
                $this->assertSame('no-store', $resp['headers']['cache-control'] ?? null);
                $this->assertSame('nosniff', $resp['headers']['x-content-type-options'] ?? null);
                $this->assertSame("Internal Server Error\n", $resp['body']);
            }
        } finally {
            $server->stop(2);
        }

        // Valid storage path flows all the way through the full unmodified front controller.
        $okServer = new Process([PHP_BINARY, '-d', 'variables_order=EGPCS', '-S', $addr, $base.'/public/index.php'], $base, ['LARAVEL_STORAGE_PATH' => $validStorage]);
        $okServer->start();
        try {
            $this->waitForPort($addr);
            $resp = $this->rawHttpGet($addr, '/');
            $this->assertSame(200, $resp['status']);
            $this->assertSame('REACHED_FULL_BOOTSTRAP', $resp['body']);
        } finally {
            $okServer->stop(2);
            $this->removeDir($base);
        }
    }

    private function waitForPort(string $addr): void
    {
        $deadline = microtime(true) + 3.0;
        while (microtime(true) < $deadline) {
            $conn = @stream_socket_client('tcp://'.$addr, $errno, $errstr, 0.2);
            if ($conn !== false) {
                fclose($conn);

                return;
            }
            usleep(50_000);
        }
        $this->fail('Isolated PHP server failed to bind '.$addr);
    }

    /**
     * @param  list<string>  $extraHeaders
     * @return array{status: int, headers: array<string, string>, body: string}
     */
    private function rawHttpGet(string $addr, string $path, array $extraHeaders = []): array
    {
        $conn = stream_socket_client('tcp://'.$addr, $errno, $errstr, 2.0);
        $this->assertNotFalse($conn, $errstr);
        stream_set_timeout($conn, 2);
        $headers = array_merge(["GET {$path} HTTP/1.1", "Host: {$addr}", 'Connection: close'], $extraHeaders);
        fwrite($conn, implode("\r\n", $headers)."\r\n\r\n");
        $raw = stream_get_contents($conn);
        fclose($conn);
        [$head, $body] = explode("\r\n\r\n", (string) $raw, 2);
        $lines = explode("\r\n", $head);
        preg_match('/\AHTTP\/\d+\.\d+\s+(\d+)/', $lines[0], $m);
        $parsedHeaders = [];
        foreach (array_slice($lines, 1) as $line) {
            if (str_contains($line, ':')) {
                [$k, $v] = explode(':', $line, 2);
                $parsedHeaders[strtolower(trim($k))] = trim($v);
            }
        }

        return ['status' => (int) ($m[1] ?? 0), 'headers' => $parsedHeaders, 'body' => $body];
    }

    /** @return array{exit: int, stdout: string, stderr: string} */
    private function runEntryProbe(?string $storagePath): array
    {
        // Execute the exact leading section of public/index.php up to autoload in an isolated temp harness.
        $source = file_get_contents(public_path('index.php'));
        $marker = '// Register the Composer autoloader...';
        $pos = strpos($source, $marker);
        $this->assertNotFalse($pos);
        $snippet = substr($source, 0, $pos)."echo 'REACHED_AUTOLOAD';\n";

        $probeDir = $this->makeTempDir();
        mkdir($probeDir.'/public', 0700, true);
        mkdir($probeDir.'/storage/framework', 0700, true);
        $probeFile = $probeDir.'/public/index.php';
        file_put_contents($probeFile, $snippet);

        try {
            $prefix = $storagePath === null
                ? 'unset($_ENV["LARAVEL_STORAGE_PATH"], $_SERVER["LARAVEL_STORAGE_PATH"]);'
                : '$_ENV["LARAVEL_STORAGE_PATH"] = $_SERVER["LARAVEL_STORAGE_PATH"] = '.var_export($storagePath, true).';';
            $process = new Process([PHP_BINARY, '-r', $prefix.' require '.var_export($probeFile, true).';']);
            $process->setTimeout(5);
            $process->run();

            return [
                'exit' => $process->getExitCode() ?? -1,
                'stdout' => $process->getOutput(),
                'stderr' => $process->getErrorOutput(),
            ];
        } finally {
            $this->removeDir($probeDir);
        }
    }

    private function makeTempDir(): string
    {
        $path = '/private/tmp/mallverse-priv-'.bin2hex(random_bytes(8));
        mkdir($path, 0700, true);

        return $path;
    }

    /** @param array{0: mixed, 1: mixed} $original */
    private function restoreEnv(string $key, array $original): void
    {
        unset($_ENV[$key], $_SERVER[$key]);
        if ($original[0] !== null) {
            $_ENV[$key] = $original[0];
        }
        if ($original[1] !== null) {
            $_SERVER[$key] = $original[1];
        }
    }

    private function removeDir(string $dir): void
    {
        if (! is_dir($dir)) {
            return;
        }
        foreach (scandir($dir) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $full = $dir.'/'.$entry;
            if (is_link($full) || is_file($full)) {
                @unlink($full);
            } elseif (is_dir($full)) {
                $this->removeDir($full);
            }
        }
        @rmdir($dir);
    }
}
