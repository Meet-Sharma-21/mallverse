<?php

namespace App\Customer;

use Closure;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use SensitiveParameter;
use stdClass;
use Throwable;

final class AuthLimiter
{
    public const VERSION = 2;

    public const WINDOW_MS = 60_000;

    public const WINDOW_SECONDS = 60;

    public const CAPACITIES = [
        'address' => 2048,
        'register' => 1024,
        'login' => 1024,
    ];

    public const TOTAL_CAPACITY = 4096;

    public const THRESHOLDS = [
        'address' => 30,
        'register' => 5,
        'login' => 5,
    ];

    private readonly array $thresholds;

    private const MAX_FILE_BYTES = 524_288;

    private const LOCK_TIMEOUT_NS = 250_000_000;

    private const LOCK_BACKOFF_MIN_US = 5_000;

    private const LOCK_BACKOFF_MAX_US = 20_000;

    private const CONTENTION_RETRY_AFTER = 2;

    private const CLOCK_TOLERANCE_MS = 5_000;

    private const DIAGNOSTIC_INTERVAL_NS = 60_000_000_000;

    private const SCOPES = ['address', 'register', 'login'];

    /** @var array<string, int> Monotonic timestamps throttling non-fatal diagnostics within one request or long-lived PHP process (request-local under PHP-FPM). */
    private static array $lastDiagnostics = [];

    private readonly string $directory;

    public function __construct(?string $directory = null, ?array $thresholds = null)
    {
        $this->directory = $directory ?? storage_path('app/private/auth-'.app()->environment());
        $this->thresholds = $thresholds ?? self::THRESHOLDS;
    }

    public static function canonicalAddress(#[SensitiveParameter] ?string $ip): string
    {
        if ($ip === null || $ip === '') {
            return 'invalid';
        }
        $packed = @inet_pton($ip);
        if ($packed === false) {
            return 'invalid';
        }
        if (strlen($packed) === 16) {
            // Unwrap IPv4-mapped IPv6 addresses so ::ffff:a.b.c.d shares the IPv4 bucket.
            if (substr($packed, 0, 12) === "\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xff") {
                $packed = substr($packed, 12, 4);
            } elseif ($packed === str_repeat("\x00", 16)) {
                return 'invalid';
            }
        }
        if (strlen($packed) === 4 && $packed === "\x00\x00\x00\x00") {
            return 'invalid';
        }

        $canonical = inet_ntop($packed);

        return $canonical === false ? 'invalid' : $canonical;
    }

    public function address(#[SensitiveParameter] ?string $address): void
    {
        $this->consume('address', self::canonicalAddress($address));
    }

    public function identity(string $operation, #[SensitiveParameter] string $email): void
    {
        if (! in_array($operation, ['register', 'login'], true)) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }

        $this->consume($operation, $email);
    }

    public static function accountMutation(string $customer): void
    {
        // Reuse the 30-per-minute counter protocol in a separate ledger keyed by authenticated customer.
        (new self(storage_path('app/private/account-'.app()->environment())))->consume('address', $customer);
    }

    public static function shoppingMutation(string $customer): void
    {
        // Dedicated 60/min customer bucket so shopping browsing never exhausts profile/address quota.
        (new self(
            storage_path('app/private/shopping-'.app()->environment()),
            ['address' => 60, 'register' => 5, 'login' => 5],
        ))->consume('address', $customer);
    }

    public static function shoppingMerge(string $customer): void
    {
        // Dedicated 10/min customer bucket for batch guest-to-account merge requests.
        (new self(
            storage_path('app/private/shopping-merge-'.app()->environment()),
            ['address' => 10, 'register' => 5, 'login' => 5],
        ))->consume('address', $customer);
    }

    public static function checkoutPreview(string $customer, #[SensitiveParameter] ?string $ip = null): void
    {
        // Combined 15/min/customer and 30/min/IP limit for delivery options and checkout preview.
        if ($ip !== null) {
            (new self(
                storage_path('app/private/checkout-preview-ip-'.app()->environment()),
                ['address' => 30, 'register' => 5, 'login' => 5],
            ))->consume('address', self::canonicalAddress($ip));
        }
        (new self(
            storage_path('app/private/checkout-preview-'.app()->environment()),
            ['address' => 15, 'register' => 5, 'login' => 5],
        ))->consume('address', $customer);
    }

    public static function checkoutPlace(string $customer, #[SensitiveParameter] ?string $ip = null): void
    {
        // Combined 5/min/customer and 20/min/IP limit for order placement.
        if ($ip !== null) {
            (new self(
                storage_path('app/private/checkout-place-ip-'.app()->environment()),
                ['address' => 20, 'register' => 5, 'login' => 5],
            ))->consume('address', self::canonicalAddress($ip));
        }
        (new self(
            storage_path('app/private/checkout-place-'.app()->environment()),
            ['address' => 5, 'register' => 5, 'login' => 5],
        ))->consume('address', $customer);
    }

    public static function checkoutCancel(string $customer, #[SensitiveParameter] ?string $ip = null): void
    {
        // Combined 5/min/customer and 20/min/IP limit for customer cancellations.
        if ($ip !== null) {
            (new self(
                storage_path('app/private/checkout-cancel-ip-'.app()->environment()),
                ['address' => 20, 'register' => 5, 'login' => 5],
            ))->consume('address', self::canonicalAddress($ip));
        }
        (new self(
            storage_path('app/private/checkout-cancel-'.app()->environment()),
            ['address' => 5, 'register' => 5, 'login' => 5],
        ))->consume('address', $customer);
    }

    public static function orderRead(string $customer, #[SensitiveParameter] ?string $ip = null): void
    {
        // Combined 60/min/customer and 120/min/IP limit for order list, detail and tracking reads.
        if ($ip !== null) {
            (new self(
                storage_path('app/private/orders-read-ip-'.app()->environment()),
                ['address' => 120, 'register' => 5, 'login' => 5],
            ))->consume('address', self::canonicalAddress($ip));
        }
        (new self(
            storage_path('app/private/orders-read-'.app()->environment()),
            ['address' => 60, 'register' => 5, 'login' => 5],
        ))->consume('address', $customer);
    }

    private function consume(string $scope, #[SensitiveParameter] string $value): void
    {
        $secret = config('app.key');
        if (! is_string($secret) || $secret === '') {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
        $key = hash_hmac('sha256', $scope.':'.$value, $secret);
        $maximum = $this->thresholds[$scope];
        $capacity = self::CAPACITIES[$scope];

        // Lock a separate stable inode so atomic file replacement never releases the lock early.
        $lock = $this->lock('buckets');
        $rebased = false;
        $saturated = false;
        try {
            $file = $this->directory.'/buckets.json';
            $now = now()->getTimestampMs();
            $existing = $this->entry($file);
            $state = $this->read($file, $existing, $now, $rebased);
            $buckets = $state['scopes'][$scope];
            [$expires, $count] = $buckets[$key] ?? [$now + self::WINDOW_MS, 0];

            if ($count >= $maximum) {
                if ($rebased) {
                    $this->write($file, $existing, $state);
                }
                throw AuthProblem::limited($this->retryAfterSeconds($expires, $now));
            }
            if ($count === 0 && count($buckets) >= $capacity) {
                if ($rebased) {
                    $this->write($file, $existing, $state);
                }
                $saturated = true;
                $soonest = min(array_column($buckets, 0));
                throw AuthProblem::limited($this->retryAfterSeconds($soonest, $now));
            }

            $state['scopes'][$scope][$key] = [$expires, $count + 1];
            $this->write($file, $existing, $state);
        } finally {
            fclose($lock);
            if ($rebased) {
                $this->warn('clock_backward_jump');
            }
            if ($saturated) {
                $this->warn('capacity_saturated', ['scope' => $scope]);
            }
        }
    }

    /**
     * @return array{clock_ms: int, scopes: array<string, array<string, array{0: int, 1: int}>>}
     */
    private function read(string $file, ?array $existing, int $now, bool &$rebased): array
    {
        $rebased = false;
        $empty = [
            'clock_ms' => $now,
            'scopes' => ['address' => [], 'register' => [], 'login' => []],
        ];
        if ($existing === null) {
            return $empty;
        }

        $handle = @fopen($file, 'rneb');
        if ($handle === false) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
        try {
            $stat = $this->verifyOpenFile($file, $handle, $existing);
            if ($stat['size'] >= self::MAX_FILE_BYTES) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
            $raw = stream_get_contents($handle, self::MAX_FILE_BYTES);
            if ($raw === false || strlen($raw) >= self::MAX_FILE_BYTES) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
        } finally {
            fclose($handle);
        }

        $decoded = json_decode($raw, false, 6, JSON_THROW_ON_ERROR);
        if (! $decoded instanceof stdClass) {
            throw new RuntimeException('Invalid authentication counters.');
        }

        if (! property_exists($decoded, 'version')) {
            return $this->readLegacy($decoded, $now, $empty);
        }

        $topKeys = array_keys(get_object_vars($decoded));
        sort($topKeys);
        if ($topKeys !== ['clock_ms', 'scopes', 'version']
            || $decoded->version !== self::VERSION
            || ! is_int($decoded->clock_ms) || $decoded->clock_ms < 0
            || ! $decoded->scopes instanceof stdClass) {
            throw new RuntimeException('Invalid authentication counters.');
        }

        $scopeKeys = array_keys(get_object_vars($decoded->scopes));
        sort($scopeKeys);
        if ($scopeKeys !== ['address', 'login', 'register']) {
            throw new RuntimeException('Invalid authentication counters.');
        }

        $lastClock = $decoded->clock_ms;
        $backwardJump = $lastClock - $now > self::CLOCK_TOLERANCE_MS;
        $rebased = $backwardJump;
        $effectiveClock = $now;
        if (! $backwardJump && $now < $lastClock) {
            // Keep the watermark and stored expiries. Expiry checks still use the current wall clock.
            $effectiveClock = $lastClock;
        }

        $scopes = [];
        foreach (self::SCOPES as $scope) {
            $node = $decoded->scopes->{$scope};
            if (! $node instanceof stdClass) {
                throw new RuntimeException('Invalid authentication counters.');
            }
            $entries = get_object_vars($node);
            if (count($entries) > self::CAPACITIES[$scope]) {
                throw new RuntimeException('Invalid authentication counters.');
            }
            $scopes[$scope] = [];
            foreach ($entries as $key => $entry) {
                $hexKey = (string) $key;
                if (! preg_match('/^[a-f0-9]{64}$/D', $hexKey)
                    || ! is_array($entry) || ! array_is_list($entry) || count($entry) !== 2
                    || ! is_int($entry[0]) || ! is_int($entry[1])
                    || $entry[0] < 0 || $entry[0] > $lastClock + self::WINDOW_MS + self::CLOCK_TOLERANCE_MS
                    || $entry[1] < 1 || $entry[1] > $this->thresholds[$scope]) {
                    throw new RuntimeException('Invalid authentication counters.');
                }
                if ($backwardJump) {
                    // Rebase active entries onto the new clock, preserving remaining duration bounded by WINDOW_MS.
                    $remaining = min(self::WINDOW_MS, $entry[0] - $lastClock);
                    if ($remaining > 0) {
                        $scopes[$scope][$hexKey] = [$now + $remaining, $entry[1]];
                    }
                } elseif ($entry[0] > $now) {
                    $scopes[$scope][$hexKey] = [$entry[0], $entry[1]];
                }
            }
        }

        return ['clock_ms' => $effectiveClock, 'scopes' => $scopes];
    }

    /**
     * Legacy v1 files omit scope metadata, so active entries cannot be safely reassigned.
     * Permit automatic upgrade only when every entry has already expired.
     *
     * @param  array{clock_ms: int, scopes: array<string, array<string, array{0: int, 1: int}>>}  $empty
     * @return array{clock_ms: int, scopes: array<string, array<string, array{0: int, 1: int}>>}
     */
    private function readLegacy(stdClass $decoded, int $now, array $empty): array
    {
        $entries = get_object_vars($decoded);
        if (count($entries) > self::TOTAL_CAPACITY) {
            throw new RuntimeException('Invalid authentication counters.');
        }
        $hasActive = false;
        foreach ($entries as $key => $entry) {
            $hexKey = (string) $key;
            if (! preg_match('/^[a-f0-9]{64}$/D', $hexKey)
                || ! is_array($entry) || ! array_is_list($entry) || count($entry) !== 2
                || ! is_int($entry[0]) || ! is_int($entry[1])
                || $entry[0] < 0 || $entry[1] < 1) {
                throw new RuntimeException('Invalid authentication counters.');
            }
            if ($entry[0] > $now) {
                $hasActive = true;
            }
        }
        if ($hasActive) {
            throw new RuntimeException('Unsupported authentication limiter state.');
        }

        return $empty;
    }

    /**
     * @param  array{clock_ms: int, scopes: array<string, array<string, array{0: int, 1: int}>>}  $state
     */
    private function write(string $file, ?array $existing, array $state): void
    {
        $payload = [
            'version' => self::VERSION,
            'clock_ms' => $state['clock_ms'],
            'scopes' => [
                'address' => (object) $state['scopes']['address'],
                'register' => (object) $state['scopes']['register'],
                'login' => (object) $state['scopes']['login'],
            ],
        ];
        $json = json_encode($payload, JSON_THROW_ON_ERROR);
        $this->writeJson($file, $existing, $json);
    }

    /** Update the separate OTP ledger under the same stable-inode and atomic-write protocol. */
    public function updateOtpCounters(Closure $update): void
    {
        $lock = $this->lock('otp');
        try {
            $file = $this->directory.'/otp.json';
            $existing = $this->entry($file);
            $state = null;
            if ($existing !== null) {
                $handle = @fopen($file, 'rneb');
                if ($handle === false) {
                    throw AuthProblem::unavailable();
                }
                try {
                    $this->verifyOpenFile($file, $handle, $existing);
                    $raw = stream_get_contents($handle, self::MAX_FILE_BYTES);
                    if ($raw === false || strlen($raw) >= self::MAX_FILE_BYTES) {
                        throw AuthProblem::unavailable();
                    }
                    $state = json_decode($raw, true, 8, JSON_THROW_ON_ERROR);
                    if (! is_array($state)) {
                        throw AuthProblem::unavailable();
                    }
                } finally {
                    fclose($handle);
                }
            }
            $updated = $update($state);
            if ($updated !== null) {
                $this->writeJson($file, $existing, json_encode($updated, JSON_THROW_ON_ERROR));
            }
        } finally {
            fclose($lock);
        }
    }

    private function writeJson(string $file, ?array $existing, string $json): void
    {
        if (strlen($json) >= self::MAX_FILE_BYTES) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
        $temp = substr($file, 0, -5).'.'.bin2hex(random_bytes(8)).'.tmp';
        $handle = $this->createPrivateFile($temp);
        if ($handle === false) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }

        $renamed = false;
        try {
            $opened = $this->verifyOpenFile($temp, $handle);
            $length = strlen($json);
            $written = 0;
            while ($written < $length) {
                $chunk = @fwrite($handle, substr($json, $written));
                if ($chunk === false || $chunk === 0) {
                    throw new RuntimeException('Authentication limiter unavailable.');
                }
                $written += $chunk;
            }
            if (! @fflush($handle) || (function_exists('fsync') && ! @fsync($handle))) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
            if (! @fclose($handle)) {
                $handle = null;
                throw new RuntimeException('Authentication limiter unavailable.');
            }
            $handle = null;
            if (! $this->sameFile($opened, $this->entry($temp))
                || ! $this->sameFile($existing, $this->entry($file))
                || ! @rename($temp, $file)) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
            $renamed = true;
        } finally {
            if (is_resource($handle)) {
                fclose($handle);
            }
            if (! $renamed) {
                @unlink($temp);
            }
        }
    }

    private function retryAfterSeconds(int $expiresMs, int $nowMs): int
    {
        $remainingMs = max(1, min(self::WINDOW_MS, $expiresMs - $nowMs));

        return (int) ceil($remainingMs / 1000);
    }

    public function hashing(Closure $work): mixed
    {
        for ($slot = 0; $slot < 2; $slot++) {
            $lock = $this->lock('argon-'.$slot, true);
            if ($lock !== null) {
                try {
                    return $work();
                } finally {
                    fclose($lock);
                }
            }
        }

        throw AuthProblem::limited(self::CONTENTION_RETRY_AFTER);
    }

    /** @return resource|null */
    private function lock(string $name, bool $nonblocking = false)
    {
        $this->ensurePrivateDirectory();
        $path = $this->directory.'/'.$name.'.lock';
        $existing = $this->entry($path);
        $handle = false;
        if ($existing === null) {
            $handle = $this->createPrivateFile($path);
            if ($handle === false) {
                // A cooperating worker may have won the exclusive create.
                $existing = $this->entry($path);
            }
        }
        if ($existing !== null) {
            $handle = @fopen($path, 'r+neb');
        }
        if ($handle === false) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }

        $acquired = false;
        try {
            $opened = $this->verifyOpenFile($path, $handle, $existing);
            $deadline = hrtime(true) + self::LOCK_TIMEOUT_NS;
            do {
                if (@flock($handle, LOCK_EX | LOCK_NB, $busy)) {
                    $this->verifyOpenFile($path, $handle, $opened);
                    $acquired = true;

                    return $handle;
                }
                if (! $busy) {
                    throw new RuntimeException('Authentication limiter unavailable.');
                }
                if ($nonblocking) {
                    return null;
                }
                $remainingNs = $deadline - hrtime(true);
                if ($remainingNs <= 0) {
                    break;
                }
                $sleepUs = min((int) max(1, intdiv($remainingNs, 1000)), random_int(self::LOCK_BACKOFF_MIN_US, self::LOCK_BACKOFF_MAX_US));
                usleep($sleepUs);
            } while (hrtime(true) < $deadline);
        } finally {
            if (! $acquired) {
                fclose($handle);
            }
        }

        $this->warn('lock_contention', ['lock' => $name]);
        throw AuthProblem::limited(self::CONTENTION_RETRY_AFTER);
    }

    private function ensurePrivateDirectory(): void
    {
        if (! function_exists('posix_geteuid') || $this->directory === '/'
            || ! preg_match('~\A/(?:[^/\x00]+/)*[^/\x00]+\z~', $this->directory)
            || preg_match('~/(?:\.|\.\.)(?:/|$)~D', $this->directory)) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }

        $uid = posix_geteuid();
        $parents = [];
        for ($parent = dirname($this->directory); ; $parent = dirname($parent)) {
            $parents[] = $parent;
            if ($parent === '/') {
                break;
            }
        }
        foreach (array_reverse($parents) as $parent) {
            $stat = $this->pathStat($parent);
            if ($stat === false || ($stat['mode'] & 0170022) !== 0040000
                || ($stat['uid'] !== 0 && $stat['uid'] !== $uid)) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
        }

        $stat = $this->pathStat($this->directory);
        if ($stat === false) {
            @mkdir($this->directory, 0700); // Another worker may create it first.
            $stat = $this->pathStat($this->directory);
        }
        if ($stat === false || ($stat['mode'] & 0177777) !== 0040700 || $stat['uid'] !== $uid) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
    }

    private function pathStat(string $path): array|false
    {
        clearstatcache(true, $path);

        return @lstat($path);
    }

    /** Existing entries must be private regular files. Null means the directory listing also showed no entry. */
    private function entry(string $path): ?array
    {
        $stat = $this->pathStat($path);
        if ($stat === false) {
            // lstat() alone does not distinguish ENOENT from a failed metadata lookup.
            $entries = @scandir($this->directory, SCANDIR_SORT_NONE);
            if ($entries === false) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
            $stat = $this->pathStat($path);
            if ($stat === false && ! in_array(basename($path), $entries, true)) {
                return null;
            }
        }

        return $this->verifyPrivateFile($stat);
    }

    private function verifyPrivateFile(array|false $stat): array
    {
        if ($stat === false || ($stat['mode'] & 0177777) !== 0100600
            || $stat['uid'] !== posix_geteuid() || $stat['nlink'] !== 1) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }

        return $stat;
    }

    private function sameFile(?array $a, ?array $b): bool
    {
        return $a === null || $b === null
            ? $a === $b
            : $a['dev'] === $b['dev'] && $a['ino'] === $b['ino'];
    }

    /** @param resource $handle */
    private function verifyOpenFile(string $path, $handle, ?array $expected = null): array
    {
        $opened = $this->verifyPrivateFile(@fstat($handle));
        if (($expected !== null && ! $this->sameFile($expected, $opened))
            || ! $this->sameFile($opened, $this->verifyPrivateFile($this->pathStat($path)))) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }

        return $opened;
    }

    /** @return resource|false */
    private function createPrivateFile(string $path)
    {
        // PHP stream creation uses the process umask. Supported workers execute one request at a time.
        $previous = umask(0077);
        try {
            return @fopen($path, 'x+eb');
        } finally {
            umask($previous);
        }
    }

    /** @param array<string, string|int> $context */
    private function warn(string $event, array $context = []): void
    {
        $nowNs = hrtime(true);
        $lastNs = self::$lastDiagnostics[$event] ?? null;
        if ($lastNs !== null && ($nowNs - $lastNs) < self::DIAGNOSTIC_INTERVAL_NS) {
            return;
        }
        self::$lastDiagnostics[$event] = $nowNs;
        try {
            Log::warning('auth_limiter_event', ['event' => $event] + $context);
        } catch (Throwable) {
            // A diagnostic sink failure must never change the authentication outcome.
        }
    }
}
