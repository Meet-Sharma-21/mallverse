<?php

namespace Tests\Feature;

use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Illuminate\Testing\TestResponse;
use PDOException;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionProperty;
use RuntimeException;
use Symfony\Component\Process\Process;
use Tests\Support\CustomerTestCase;

final class AuthLimiterTest extends CustomerTestCase
{
    private const REPORTER_ORIGIN = 'https://shop.example.com';

    private function writeState(int $clockMs, array $scopes = []): void
    {
        if (! is_dir($this->directory)) {
            mkdir($this->directory, 0700, true);
        }
        $payload = [
            'version' => AuthLimiter::VERSION,
            'clock_ms' => $clockMs,
            'scopes' => [
                'address' => (object) ($scopes['address'] ?? []),
                'register' => (object) ($scopes['register'] ?? []),
                'login' => (object) ($scopes['login'] ?? []),
            ],
        ];
        $this->writePrivateState(json_encode($payload, JSON_THROW_ON_ERROR));
    }

    private function writePrivateState(string $contents): void
    {
        $file = $this->directory.'/buckets.json';
        $this->assertSame(strlen($contents), file_put_contents($file, $contents));
        $this->assertTrue(chmod($file, 0600));
    }

    private function rejectStorage(callable $attempt, string $message = 'Authentication limiter unavailable.'): void
    {
        try {
            $attempt();
        } catch (RuntimeException $exception) {
            $this->assertSame(RuntimeException::class, $exception::class);
            $this->assertSame($message, $exception->getMessage());

            return;
        }

        $this->fail('Expected a limiter storage exception.');
    }

    private function worker(string $action, string ...$arguments): Process
    {
        return new Process([PHP_BINARY, base_path('tests/Support/limiter_worker.php'), basename($this->directory), $action, ...$arguments],
            env: ['APP_ENV' => 'testing'], timeout: 12);
    }

    private function waitForReady(Process $worker, string $name): void
    {
        $path = $this->directory.'/'.$name.'.ready';
        $deadline = hrtime(true) + 5_000_000_000;
        do {
            if (! $worker->isRunning()) {
                $this->fail('Fixture process exited before release.');
            }
            clearstatcache(true, $path);
            if (is_file($path)) {
                return;
            }
            usleep(10_000);
        } while (hrtime(true) < $deadline);

        $this->fail('Fixture readiness timed out.');
    }

    private function readState(): array
    {
        return json_decode(file_get_contents($this->directory.'/buckets.json'), true, 6, JSON_THROW_ON_ERROR);
    }

    private function bucketKey(string $scope, string $value): string
    {
        return hash_hmac('sha256', $scope.':'.$value, (string) config('app.key'));
    }

    public function test_two_php_workers_share_counters_and_argon_slots(): void
    {
        $workers = [];
        try {
            foreach (['first', 'second'] as $name) {
                $workers[$name] = $this->worker($name);
                $workers[$name]->start();
            }
            foreach ($workers as $name => $worker) {
                $this->waitForReady($worker, $name);
            }
            $slots = [$this->directory.'/argon-0.lock', $this->directory.'/argon-1.lock'];
            $slotInodes = array_map('fileinode', $slots);
            $this->assertNotContains(false, $slotInodes);
            $denied = $this->postJson(self::ROOT.'register', $this->data(), self::HEADERS);
            $this->problem($denied, 429, 'rate_limited');
            $denied->assertHeader('Retry-After', '2');
            $this->assertTrue(touch($this->directory.'/release'));
            $totals = ['address_allowed' => 0, 'address_quota' => 0, 'identity_allowed' => 0, 'identity_quota' => 0];
            foreach ($workers as $worker) {
                $this->assertSame(0, $worker->wait());
                $outcomes = json_decode($worker->getOutput(), true, flags: JSON_THROW_ON_ERROR);
                $this->assertSame(array_keys($totals), array_keys($outcomes));
                $this->assertSame(16, $outcomes['address_allowed'] + $outcomes['address_quota']);
                $this->assertSame(3, $outcomes['identity_allowed'] + $outcomes['identity_quota']);
                foreach ($totals as $outcome => $count) {
                    $totals[$outcome] = $count + $outcomes[$outcome];
                }
            }
            $this->assertSame(['address_allowed' => 30, 'address_quota' => 2, 'identity_allowed' => 5, 'identity_quota' => 1], $totals);
            app(AuthLimiter::class)->hashing(static fn () => null);
            clearstatcache();
            $this->assertSame($slotInodes, array_map('fileinode', $slots));
            $raw = file_get_contents($this->directory.'/buckets.json');
            $this->assertFalse(str_contains($raw, 'example.com'));
            $state = json_decode($raw, true, 6, JSON_THROW_ON_ERROR);
            $this->assertSame(AuthLimiter::VERSION, $state['version']);
            $loginKey = $this->bucketKey('login', 'concurrent@example.com');
            $this->assertSame(5, $state['scopes']['login'][$loginKey][1]);
            $this->assertSame(30, $state['scopes']['address'][$this->bucketKey('address', '192.0.2.75')][1]);
            // Check the persisted denial using the workers' recorded clock, independent of scheduling.
            $response = $this->travelTo(Carbon::createFromTimestampMs($state['clock_ms']), fn () => $this->postJson(
                self::ROOT.'login', ['email' => 'CONCURRENT@example.com', 'password' => 'synthetic'], self::HEADERS
            ));
            $this->problem($response, 429, 'rate_limited');
        } finally {
            foreach ($workers as $worker) {
                if ($worker->isRunning()) {
                    $worker->stop(1);
                }
            }
        }
    }

    public function test_scope_capacities_are_isolated_and_preserve_active_entries(): void
    {
        $now = now()->getTimestampMs();
        $registerFull = [];
        for ($i = 0; $i < AuthLimiter::CAPACITIES['register']; $i++) {
            $registerFull[hash('sha256', 'reg-'.$i)] = [$now + 25_000, 1];
        }
        $addressFull = [];
        for ($i = 0; $i < AuthLimiter::CAPACITIES['address']; $i++) {
            $addressFull[hash('sha256', 'addr-'.$i)] = [$now + 40_000, 1];
        }
        $this->writeState($now, ['register' => $registerFull, 'address' => $addressFull]);

        // Full register pool blocks a new register identity with remaining Retry-After, without evicting live entries.
        try {
            app(AuthLimiter::class)->identity('register', 'newcomer@example.com');
            $this->fail('Expected register capacity rejection.');
        } catch (AuthProblem $problem) {
            $this->assertSame(429, $problem->getCode());
            $response = $problem->render(request());
            $retry = (int) $response->headers->get('Retry-After');
            $this->assertGreaterThanOrEqual(24, $retry);
            $this->assertLessThanOrEqual(26, $retry);
        }

        // The login identity pool alone still has room. HTTP also passes through the address gate.
        app(AuthLimiter::class)->identity('login', 'still-open@example.com');
        $state = $this->readState();
        $this->assertCount(AuthLimiter::CAPACITIES['register'], $state['scopes']['register']);
        $this->assertCount(AuthLimiter::CAPACITIES['address'], $state['scopes']['address']);
        $this->assertCount(1, $state['scopes']['login']);

        // After 26s, register entries expire and reclaim while address entries remain active.
        $this->travel(26)->seconds();
        app(AuthLimiter::class)->identity('register', 'newcomer@example.com');
        $after = $this->readState();
        $this->assertCount(1, $after['scopes']['register']);
        $this->assertCount(AuthLimiter::CAPACITIES['address'], $after['scopes']['address']);

        // After 61s total, initial address and login entries expire while register (added at +26s) remains active until +86s.
        $this->travel(35)->seconds();
        app(AuthLimiter::class)->address('192.0.2.50');
        $cleared = $this->readState();
        $this->assertCount(1, $cleared['scopes']['address']);
        $this->assertCount(1, $cleared['scopes']['register']);
        $this->assertCount(0, $cleared['scopes']['login']);

        // After 87s total, the +26s register entry expires cleanly.
        $this->travel(26)->seconds();
        app(AuthLimiter::class)->address('192.0.2.50');
        $final = $this->readState();
        $this->assertCount(1, $final['scopes']['address']);
        $this->assertCount(0, $final['scopes']['register']);
        $this->assertCount(0, $final['scopes']['login']);
    }

    public function test_backward_clock_jump_rebases_without_unbounded_lockout_or_reset(): void
    {
        $start = now()->getTimestampMs();
        app(AuthLimiter::class)->identity('login', 'clock@example.com');
        for ($i = 0; $i < 4; $i++) {
            app(AuthLimiter::class)->identity('login', 'clock@example.com');
        }
        $key = $this->bucketKey('login', 'clock@example.com');

        // Simulate a 5-minute backward NTP step. Active restriction must remain, bounded to <= 60s.
        $this->travel(-300)->seconds();
        try {
            app(AuthLimiter::class)->identity('login', 'clock@example.com');
            $this->fail('Expected active restriction to remain enforced after backward clock jump.');
        } catch (AuthProblem $problem) {
            $this->assertSame(429, $problem->getCode());
            $retry = (int) $problem->render(request())->headers->get('Retry-After');
            $this->assertGreaterThanOrEqual(58, $retry);
            $this->assertLessThanOrEqual(60, $retry);
        }

        // Advance past the rebased 60s window (still ~4 minutes before the pre-jump wall clock).
        $this->travel(61)->seconds();
        app(AuthLimiter::class)->identity('login', 'clock@example.com');
        $state = $this->readState();
        $this->assertSame(1, $state['scopes']['login'][$key][1]);
        $this->assertLessThan($start, $state['clock_ms']);
    }

    public function test_unwritable_directory_preserves_prior_state(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            $this->markTestSkipped('Directory permissions cannot block writes as root.');
        }
        $limiter = app(AuthLimiter::class);
        $limiter->address('192.0.2.40');
        $file = $this->directory.'/buckets.json';
        $before = file_get_contents($file);

        $this->assertTrue(chmod($this->directory, 0500));
        try {
            $this->rejectStorage(fn () => $limiter->address('192.0.2.41'));
            $this->assertSame($before, file_get_contents($file));
            $this->assertSame([], glob($this->directory.'/buckets.*.tmp'));
        } finally {
            chmod($this->directory, 0700);
        }
    }

    public function test_retry_after_reflects_remaining_window_seconds(): void
    {
        $this->freezeTime();
        $limiter = app(AuthLimiter::class);
        for ($i = 0; $i < 5; $i++) {
            $limiter->identity('login', 'timer@example.com');
        }
        $this->travel(35)->seconds();
        try {
            $limiter->identity('login', 'timer@example.com');
            $this->fail('Expected rate limit.');
        } catch (AuthProblem $problem) {
            $this->assertSame(429, $problem->getCode());
            $this->assertSame('25', $problem->render(request())->headers->get('Retry-After'));
        }
    }

    public function test_legacy_v1_transition_rejects_active_and_upgrades_expired_files(): void
    {
        mkdir($this->directory, 0700, true);
        $file = $this->directory.'/buckets.json';
        $activeKey = hash('sha256', 'legacy-active');
        $activeJson = json_encode([$activeKey => [now()->getTimestampMs() + 30_000, 2]], JSON_THROW_ON_ERROR);
        $this->writePrivateState($activeJson);

        $this->rejectStorage(fn () => app(AuthLimiter::class)->address('192.0.2.9'), 'Unsupported authentication limiter state.');
        $this->assertSame($activeJson, file_get_contents($file));
        $inode = fileinode($this->directory.'/buckets.lock');

        // Expired-only legacy v1 file transitions cleanly to v2 without losing active restrictions.
        $this->writePrivateState(json_encode([$activeKey => [now()->getTimestampMs() - 1000, 2]], JSON_THROW_ON_ERROR));
        app(AuthLimiter::class)->address('192.0.2.9');
        $upgraded = $this->readState();
        $this->assertSame(AuthLimiter::VERSION, $upgraded['version']);
        $this->assertCount(1, $upgraded['scopes']['address']);
        clearstatcache();
        $this->assertSame($inode, fileinode($this->directory.'/buckets.lock'));
    }

    public function test_strict_state_format_size_and_creation_permissions(): void
    {
        $limiter = app(AuthLimiter::class);
        $limiter->address('192.0.2.1');
        $this->assertSame(0700, fileperms($this->directory) & 0777);
        $this->assertSame(0600, fileperms($this->directory.'/buckets.json') & 0777);
        $this->assertSame(0600, fileperms($this->directory.'/buckets.lock') & 0777);
        $this->assertSame([], glob($this->directory.'/buckets.*.tmp'));

        // Unknown version, extra field, oversized payload, array root, and future-tampered timestamp all fail closed.
        $now = now()->getTimestampMs();
        $badPayloads = [
            '[]',
            json_encode(['version' => 99, 'clock_ms' => $now, 'scopes' => ['address' => new \stdClass, 'register' => new \stdClass, 'login' => new \stdClass]]),
            json_encode(['version' => 2, 'clock_ms' => $now, 'extra' => 1, 'scopes' => ['address' => new \stdClass, 'register' => new \stdClass, 'login' => new \stdClass]]),
            json_encode(['version' => 2, 'clock_ms' => $now, 'scopes' => ['address' => [hash('sha256', 'x') => [$now + 90_000, 1]], 'register' => new \stdClass, 'login' => new \stdClass]]),
            str_repeat(' ', 524_288),
        ];
        $file = $this->directory.'/buckets.json';
        foreach ($badPayloads as $bad) {
            $this->writePrivateState($bad);
            $message = strlen($bad) >= 524_288 ? 'Authentication limiter unavailable.' : 'Invalid authentication counters.';
            $this->rejectStorage(fn () => $limiter->address('192.0.2.2'), $message);
            $this->assertSame($bad, file_get_contents($file));
            $this->assertSame([], glob($this->directory.'/buckets.*.tmp'));
        }
    }

    public function test_negative_assertion_fails_when_no_storage_exception_is_thrown(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('Expected a limiter storage exception.');
        $this->rejectStorage(static fn () => null);
    }

    public function test_unsafe_directory_and_parents_are_rejected_without_permission_changes(): void
    {
        mkdir($this->directory, 0700);
        $parent = $this->directory.'/parent';
        mkdir($parent, 0700);
        $this->assertTrue(chmod($parent, 0770));
        $this->rejectStorage(fn () => (new AuthLimiter($parent.'/limiter'))->address('192.0.2.62'));
        $this->assertDirectoryDoesNotExist($parent.'/limiter');
        $this->assertSame(0770, fileperms($parent) & 0777);
        $this->assertTrue(chmod($parent, 0700));
        symlink($parent, $this->directory.'/alias');
        $this->rejectStorage(fn () => (new AuthLimiter($this->directory.'/alias/limiter'))->address('192.0.2.62'));
        $this->rejectStorage(fn () => (new AuthLimiter($this->directory.'/alias'))->address('192.0.2.62'));
        $this->assertDirectoryDoesNotExist($parent.'/limiter');

        $this->assertTrue(chmod($this->directory, 0755));
        try {
            $this->rejectStorage(fn () => app(AuthLimiter::class)->hashing(static fn () => null));
            $this->assertFileDoesNotExist($this->directory.'/argon-0.lock');
            $this->assertSame(0755, fileperms($this->directory) & 0777);
        } finally {
            chmod($this->directory, 0700);
        }
    }

    public static function unsafeEntries(): iterable
    {
        foreach (['buckets.json', 'buckets.lock', 'argon-0.lock', 'argon-1.lock'] as $entry) {
            foreach (['symlink', 'hardlink', 'fifo', 'directory', 'mode', 'owner'] as $type) {
                yield $entry.' '.$type => [$entry, $type];
            }
        }
    }

    #[DataProvider('unsafeEntries')]
    public function test_unsafe_state_and_lock_entries_are_rejected_before_open(string $entry, string $type): void
    {
        if ($type === 'fifo' && ! function_exists('posix_mkfifo')) {
            $this->markTestSkipped('POSIX FIFO creation is required for this case.');
        }
        $limiter = app(AuthLimiter::class);
        $limiter->address('192.0.2.60');
        $limiter->hashing(static fn () => null);
        $state = $this->directory.'/buckets.json';
        $path = $this->directory.'/'.$entry;
        if ($entry !== 'buckets.json' && is_file($path)) {
            $this->assertTrue(unlink($path));
        }
        if ($entry === 'buckets.json' && ! in_array($type, ['owner', 'mode'], true)) {
            $this->assertTrue(unlink($state));
        }

        $target = $this->directory.'/fixture-target';
        $this->assertSame(7, file_put_contents($target, 'fixture'));
        $this->assertTrue(chmod($target, 0600));
        match ($type) {
            'symlink' => $this->assertTrue(symlink($target, $path)),
            'hardlink' => $this->assertTrue(link($target, $path)),
            'fifo' => $this->assertTrue(posix_mkfifo($path, 0600)),
            'directory' => $this->assertTrue(mkdir($path, 0700)),
            default => $this->assertTrue((is_file($path) || touch($path)) && chmod($path, $type === 'mode' ? 0644 : 0600)),
        };
        $savedState = $entry === 'buckets.json' ? null : file_get_contents($state);
        $prior = lstat($path);
        $mode = $type === 'owner' ? 'foreign-owner' : 'before-open';
        $worker = $this->worker('reject', $entry, $mode);
        try {
            $this->assertSame(0, $worker->run());
            $this->assertSame('storage_rejected', $worker->getOutput());
            clearstatcache(true, $path);
            $this->assertSame($prior, lstat($path));
            $this->assertSame('fixture', file_get_contents($target));
            if ($savedState !== null) {
                $this->assertSame($savedState, file_get_contents($state));
            }
        } finally {
            if ($worker->isRunning()) {
                $worker->stop(1);
            }
            $type === 'directory' ? rmdir($path) : unlink($path);
        }
    }

    public static function storageFaults(): iterable
    {
        yield 'metadata cannot establish absence' => ['lookup-failure'];
        yield 'rename fails after temp file is written' => ['rename-failure'];
        yield 'fresh path metadata disagrees with the open descriptor' => ['descriptor-mismatch'];
        yield 'directory scan cannot establish absence' => ['listing-failure'];
    }

    private function metadataFaultWorker(string $mode, int $clockMs): Process
    {
        // Keep the filesystem function shims in a disposable process without booting Laravel.
        $script = <<<'PHP'
            namespace App\Customer;

            require $argv[1].'/vendor/autoload.php';
            $directory = $argv[2];
            $mode = $argv[3];
            $clockMs = (int) $argv[4];
            $state = $directory.'/buckets.json';
            $stateDescriptorSeen = false;
            $faultInjected = false;

            function config(string $key): string
            {
                return 'synthetic-limiter-key';
            }

            function now(): \Illuminate\Support\Carbon
            {
                return \Illuminate\Support\Carbon::createFromTimestampMs($GLOBALS['clockMs']);
            }

            function lstat(string $path): array|false
            {
                if ($path === $GLOBALS['state'] && $GLOBALS['mode'] === 'listing-failure') {
                    return false;
                }
                $stat = \lstat($path);
                if ($stat !== false && $path === $GLOBALS['state'] && $GLOBALS['stateDescriptorSeen']) {
                    $stat['ino'] ^= 1;
                    $GLOBALS['faultInjected'] = true;
                }

                return $stat;
            }

            function fstat($handle): array|false
            {
                $stat = \fstat($handle);
                if (stream_get_meta_data($handle)['uri'] === $GLOBALS['state']) {
                    $GLOBALS['stateDescriptorSeen'] = true;
                }

                return $stat;
            }

            function scandir(string $path, int $sorting): array|false
            {
                if ($path === $GLOBALS['directory'] && $GLOBALS['mode'] === 'listing-failure') {
                    $GLOBALS['faultInjected'] = true;

                    return false;
                }

                return \scandir($path, $sorting);
            }

            try {
                (new AuthLimiter($directory))->address('192.0.2.61');
            } catch (\RuntimeException $error) {
                if ($faultInjected && $error::class === \RuntimeException::class
                    && $error->getMessage() === 'Authentication limiter unavailable.') {
                    echo 'storage_rejected';
                    exit(0);
                }
            }
            exit(1);
            PHP;

        return new Process([PHP_BINARY, '-r', $script, base_path(), $this->directory, $mode, (string) $clockMs], timeout: 12);
    }

    #[DataProvider('storageFaults')]
    public function test_storage_fault_does_not_replace_existing_state(string $mode): void
    {
        $limiter = app(AuthLimiter::class);
        $limiter->address('192.0.2.60');
        $file = $this->directory.'/buckets.json';
        $lock = $this->directory.'/buckets.lock';
        $before = file_get_contents($file);
        $lockInode = fileinode($lock);
        $stateInode = fileinode($file);
        $worker = match ($mode) {
            'descriptor-mismatch', 'listing-failure' => $this->metadataFaultWorker($mode, $this->readState()['clock_ms']),
            default => $this->worker('reject', 'buckets.json', $mode),
        };
        try {
            $this->assertSame(0, $worker->run());
            $this->assertSame('storage_rejected', $worker->getOutput());
        } finally {
            if ($worker->isRunning()) {
                $worker->stop(1);
            }
        }
        clearstatcache();
        $this->assertSame($before, file_get_contents($file));
        $this->assertSame($stateInode, fileinode($file));
        $this->assertSame($lockInode, fileinode($lock));
        $this->assertSame([], glob($this->directory.'/buckets.*.tmp'));

        $limiter->address('192.0.2.60');
        clearstatcache();
        $this->assertSame($lockInode, fileinode($lock));
        $this->assertNotSame($stateInode, fileinode($file));
        $this->assertSame(2, $this->readState()['scopes']['address'][$this->bucketKey('address', '192.0.2.60')][1]);
    }

    public function test_full_address_pool_blocks_new_login_addresses_but_keeps_eligible_buckets(): void
    {
        $this->freezeTime();
        $now = now()->getTimestampMs();
        $eligible = $this->bucketKey('address', '192.0.2.81');
        $addresses = [$eligible => [$now + 30_000, 1]];
        for ($i = 1; $i < AuthLimiter::CAPACITIES['address']; $i++) {
            $addresses[hash('sha256', 'synthetic-address-'.$i)] = [$now + 30_000, 1];
        }
        $this->writeState($now, ['address' => $addresses]);
        $before = file_get_contents($this->directory.'/buckets.json');
        $data = $this->data();
        $this->withServerVariables(['REMOTE_ADDR' => '192.0.2.82']);
        $blocked = $this->postJson(self::ROOT.'login', $data, self::HEADERS);
        $this->problem($blocked, 429, 'rate_limited');
        $blocked->assertHeader('Retry-After', '30')->assertHeaderMissing('Set-Cookie');
        $this->assertSame($before, file_get_contents($this->directory.'/buckets.json'));

        $this->withServerVariables(['REMOTE_ADDR' => '192.0.2.81']);
        $accepted = $this->postJson(self::ROOT.'login', $data, self::HEADERS);
        $this->problem($accepted, 401, 'invalid_credentials');
        $state = $this->readState()['scopes'];
        $this->assertCount(AuthLimiter::CAPACITIES['address'], $state['address']);
        $this->assertSame(2, $state['address'][$eligible][1]);
        $this->assertCount(1, $state['login']);
    }

    public function test_clock_rebases_repeatedly_and_forward_step_expires_the_window(): void
    {
        $this->freezeTime();
        $limiter = app(AuthLimiter::class);
        $value = 'clock@example.com';
        $key = $this->bucketKey('login', $value);
        for ($i = 0; $i < AuthLimiter::THRESHOLDS['login']; $i++) {
            $limiter->identity('login', $value);
        }
        foreach ([120, 240] as $seconds) {
            $this->travel(-$seconds)->seconds();
            try {
                $limiter->identity('login', $value);
                $this->fail('Expected the active window to survive each backward jump.');
            } catch (AuthProblem $exception) {
                $this->assertSame(429, $exception->getCode());
                $this->assertSame('60', $exception->render(request())->headers->get('Retry-After'));
            }
            $state = $this->readState();
            $this->assertSame(now()->getTimestampMs(), $state['clock_ms']);
            $this->assertSame([$state['clock_ms'] + 60_000, 5], $state['scopes']['login'][$key]);
        }
        $this->travel(360)->seconds();
        $limiter->identity('login', $value);
        $this->assertSame(1, $this->readState()['scopes']['login'][$key][1]);
    }

    public static function rollbackBoundary(): iterable
    {
        yield 'one millisecond below tolerance' => [4_999, false, '30'];
        yield 'exactly five seconds' => [5_000, false, '30'];
        yield 'one millisecond above tolerance' => [5_001, true, '25'];
    }

    #[DataProvider('rollbackBoundary')]
    public function test_minor_clock_rollback_boundary(int $rollbackMs, bool $rebases, string $retryAfter): void
    {
        $watermark = 1_800_000_000_000;
        $expiry = $watermark + 25_000;
        $email = 'clock-boundary@example.com';
        $key = $this->bucketKey('login', $email);
        $this->writeState($watermark, ['login' => [$key => [$expiry, 5]]]);
        $limiter = app(AuthLimiter::class);
        $now = $watermark - $rollbackMs;
        $this->travelTo(Carbon::createFromTimestampMs($now));

        try {
            $limiter->identity('login', $email);
            $this->fail('Expected the existing quota to survive the clock rollback.');
        } catch (AuthProblem $problem) {
            $this->assertSame(429, $problem->getCode());
            $this->assertSame($retryAfter, $problem->render(request())->headers->get('Retry-After'));
        }

        $expectedClock = $rebases ? $now : $watermark;
        $expectedEntry = [$rebases ? $now + 25_000 : $expiry, 5];
        // A denial writes only when rebasing. A subsequent admission exercises both persistence paths.
        $deniedState = $this->readState();
        $this->assertSame($expectedClock, $deniedState['clock_ms']);
        $this->assertSame($expectedEntry, $deniedState['scopes']['login'][$key]);
        $limiter->identity('register', $email);
        $written = $this->readState();
        $this->assertSame($expectedClock, $written['clock_ms']);
        $this->assertSame($expectedEntry, $written['scopes']['login'][$key]);
    }

    public function test_throwing_logger_preserves_429_and_persists_clock_rebase_after_unlocking(): void
    {
        $this->freezeTime();
        $diagnostics = new ReflectionProperty(AuthLimiter::class, 'lastDiagnostics');
        $previous = $diagnostics->getValue();
        $diagnostics->setValue(null, []);
        $now = now()->getTimestampMs();
        $key = $this->bucketKey('address', '127.0.0.1');
        $address = [$key => [$now + 45_000, 30]];
        for ($i = 1; $i < AuthLimiter::CAPACITIES['address']; $i++) {
            $address[hash('sha256', 'fixture-address-'.$i)] = [$now + 45_000, 1];
        }
        $this->writeState($now, ['address' => $address]);
        $this->travel(-120)->seconds();
        $released = [];
        Log::shouldReceive('warning')->twice()->andReturnUsing(function (string $message, array $context) use (&$released): never {
            $handle = fopen($this->directory.'/buckets.lock', 'rb');
            $released[] = [$message, $context, flock($handle, LOCK_EX | LOCK_NB)];
            fclose($handle);
            throw new RuntimeException('Synthetic log sink failure.');
        });
        try {
            $this->withServerVariables(['REMOTE_ADDR' => '127.0.0.1']);
            $response = $this->postJson(self::ROOT.'login', [], self::HEADERS);
            $this->problem($response, 429, 'rate_limited');
            $response->assertHeader('Retry-After', '45')->assertDontSee('Synthetic log sink failure');
            $state = $this->readState();
            $this->assertSame(now()->getTimestampMs(), $state['clock_ms']);
            $this->assertSame([$state['clock_ms'] + 45_000, 30], $state['scopes']['address'][$key]);

            $this->withServerVariables(['REMOTE_ADDR' => '192.0.2.82']);
            $response = $this->postJson(self::ROOT.'login', [], self::HEADERS);
            $this->problem($response, 429, 'rate_limited');
            $response->assertHeader('Retry-After', '45');
            $this->assertSame($state, $this->readState());
            $this->assertSame([
                ['auth_limiter_event', ['event' => 'clock_backward_jump'], true],
                ['auth_limiter_event', ['event' => 'capacity_saturated', 'scope' => 'address'], true],
            ], $released);
        } finally {
            $diagnostics->setValue(null, $previous);
        }
    }

    public function test_bounded_lock_acquisition_times_out_with_throwing_diagnostic(): void
    {
        app(AuthLimiter::class)->address('192.0.2.77');
        $holder = $this->worker('lock-holder');
        $diagnostics = new ReflectionProperty(AuthLimiter::class, 'lastDiagnostics');
        $previous = $diagnostics->getValue();
        $diagnostics->setValue(null, []);
        Log::shouldReceive('warning')->once()->with('auth_limiter_event', ['event' => 'lock_contention', 'lock' => 'buckets'])
            ->andThrow(new RuntimeException('Synthetic log sink failure.'));
        try {
            $holder->start();
            $this->waitForReady($holder, 'lock-holder');
            $start = hrtime(true);
            try {
                app(AuthLimiter::class)->address('192.0.2.88');
                $this->fail('Expected bounded lock contention rejection.');
            } catch (AuthProblem $problem) {
                $elapsedMs = (hrtime(true) - $start) / 1e6;
                $this->assertSame(429, $problem->getCode());
                $this->assertSame('2', $problem->render(request())->headers->get('Retry-After'));
                $this->assertGreaterThanOrEqual(220, $elapsedMs);
                $this->assertLessThan(1500, $elapsedMs);
            }
            $this->assertTrue(touch($this->directory.'/lock-release'));
            $this->assertSame(0, $holder->wait());
            $this->assertSame('released', $holder->getOutput());
        } finally {
            if ($holder->isRunning()) {
                $holder->stop(1);
            }
            $diagnostics->setValue(null, $previous);
        }
    }

    public function test_canonical_address_handles_ipv6_mapped_and_invalid_inputs(): void
    {
        $this->assertSame('2001:db8::1', AuthLimiter::canonicalAddress('2001:0db8:0000:0000:0000:0000:0000:0001'));
        $this->assertSame('192.0.2.10', AuthLimiter::canonicalAddress('::ffff:192.0.2.10'));
        $this->assertSame('192.0.2.10', AuthLimiter::canonicalAddress('192.0.2.10'));
        foreach ([null, '', 'not-an-ip', '0.0.0.0', '::'] as $invalid) {
            $this->assertSame('invalid', AuthLimiter::canonicalAddress($invalid));
        }

        // Expanded IPv6 and compressed IPv6 share one address bucket via direct REMOTE_ADDR.
        $limiter = app(AuthLimiter::class);
        for ($i = 0; $i < 29; $i++) {
            $limiter->address('2001:db8::1');
        }
        $limiter->address('2001:0db8:0:0:0:0:0:1');
        $this->expectException(AuthProblem::class);
        $limiter->address('2001:0db8::0001');
    }

    private function useProductionNetworkPolicy(): void
    {
        // The test runtime and verified database connection remain isolated.
        config([
            'app.env' => 'production', 'app.url' => self::REPORTER_ORIGIN, 'app.debug' => false,
            'network.proxies' => '', 'network.hsts_seconds' => '300',
            'customer.secure' => true, 'cors.allowed_origins' => [self::REPORTER_ORIGIN],
        ]);
    }

    private function assertReporterProblem(TestResponse $response, int $status, string $code, string $title): void
    {
        $this->problem($response, $status, $code);
        $response->assertExactJson([
            'type' => 'urn:mallverse:problem:'.$code,
            'title' => $title,
            'status' => $status,
            'code' => $code,
            'request_id' => $response->headers->get('X-Request-ID'),
        ])->assertHeader('Vary', 'Origin')
            ->assertHeader('Access-Control-Allow-Origin', self::REPORTER_ORIGIN)
            ->assertHeader('Access-Control-Allow-Credentials', 'true')
            ->assertHeader('Strict-Transport-Security', 'max-age=300')
            ->assertHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
            ->assertHeader('X-Content-Type-Options', 'nosniff')
            ->assertHeader('Referrer-Policy', 'no-referrer')
            ->assertHeader('X-Frame-Options', 'DENY')
            ->assertHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
            ->assertHeaderMissing('Set-Cookie');
    }

    public static function exceptionReporterCases(): iterable
    {
        foreach ([false, true] as $sinkThrows) {
            $sink = $sinkThrows ? 'throwing' : 'healthy';
            foreach (['limiter', 'application', 'database'] as $failure) {
                yield "$sink logger $failure" => [$failure, $sinkThrows];
            }
        }
    }

    #[DataProvider('exceptionReporterCases')]
    public function test_api_exception_reporter_preserves_problem_response(string $failure, bool $sinkThrows): void
    {
        $this->useProductionNetworkPolicy();
        $reports = [];
        Log::shouldReceive('error')->andReturnUsing(static function (string $message, array $context) use (&$reports, $sinkThrows): void {
            $reports[] = [$message, $context];
            if ($sinkThrows) {
                throw new RuntimeException('Synthetic reporter sink failure.');
            }
        });

        $headers = ['Origin' => self::REPORTER_ORIGIN] + self::HEADERS;
        if ($failure === 'limiter') {
            app(AuthLimiter::class)->address('192.0.2.1');
            $this->writePrivateState('{');
            $response = $this->postJson(self::REPORTER_ORIGIN.self::ROOT.'register', [], $headers);
            $exceptionClass = \JsonException::class;
            $this->assertSame('{', file_get_contents($this->directory.'/buckets.json'));
        } else {
            $error = $failure === 'database'
                ? new PDOException('SQLSTATE[08006] Synthetic database detail.')
                : new RuntimeException('Synthetic application detail.');
            $exceptionClass = $error::class;
            Route::get(self::ROOT.'reporter-probe', static fn () => throw $error);
            $response = $this->get(self::REPORTER_ORIGIN.self::ROOT.'reporter-probe', $headers);
        }

        if ($failure === 'database') {
            $this->assertReporterProblem($response, 503, 'service_not_ready', 'Catalogue service is not ready.');
        } else {
            $this->assertReporterProblem($response, 500, 'internal_error', 'Internal Server Error');
        }
        $response->assertHeaderMissing('Retry-After');
        $this->assertSame([['request_failed', [
            'request_id' => $response->headers->get('X-Request-ID'), 'error_type' => $exceptionClass,
        ]]], $reports);
        $this->get(self::REPORTER_ORIGIN.'/api/v1/health/live')->assertOk();
    }

    public function test_expected_auth_problems_skip_the_throwing_reporter(): void
    {
        $this->useProductionNetworkPolicy();
        Log::shouldReceive('error')->never()->andThrow(new RuntimeException('Synthetic reporter sink failure.'));
        $base = self::REPORTER_ORIGIN.self::ROOT;
        $origin = ['Origin' => self::REPORTER_ORIGIN];
        $this->assertReporterProblem($this->get($base.'me', $origin), 401, 'authentication_required', 'Unauthorized');
        $this->assertReporterProblem($this->postJson($base.'logout', [], $origin), 403, 'csrf_failed', 'Forbidden');

        $this->freezeTime();
        $now = now()->getTimestampMs();
        $address = '192.0.2.40';
        $this->writeState($now, ['address' => [$this->bucketKey('address', $address) => [$now + 45_000, 30]]]);
        $this->withServerVariables(['REMOTE_ADDR' => $address]);
        $limited = $this->postJson($base.'login', [], $origin + self::HEADERS);
        $this->assertReporterProblem($limited, 429, 'rate_limited', 'Too Many Requests');
        $limited->assertHeader('Retry-After', '45');
    }

    public function test_non_api_error_still_uses_default_laravel_reporting(): void
    {
        $this->useProductionNetworkPolicy();
        $error = new RuntimeException('Synthetic non-API detail.');
        Route::get('/reporter-probe', static fn () => throw $error);
        Log::shouldReceive('error')->once()->with($error->getMessage(), \Mockery::on(
            static fn (array $context) => ($context['exception'] ?? null) === $error
        ));

        $this->get(self::REPORTER_ORIGIN.'/reporter-probe')
            ->assertInternalServerError()->assertDontSee($error->getMessage());
    }
}
