<?php

namespace App\Customer;

use Closure;
use RuntimeException;
use SensitiveParameter;

final class AuthLimiter
{
    private const CAPACITY = 4096;

    private readonly string $directory;

    public function __construct(?string $directory = null)
    {
        $this->directory = $directory ?? storage_path('app/private/auth-'.app()->environment());
    }

    public function address(string $address): void
    {
        $this->consume('address', $address, 30);
    }

    public function identity(string $operation, string $email): void
    {
        $this->consume($operation, $email, 5);
    }

    private function consume(string $scope, #[SensitiveParameter] string $value, int $maximum): void
    {
        $secret = config('app.key');
        if (! is_string($secret) || $secret === '') {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
        $key = hash_hmac('sha256', $scope.':'.$value, $secret);
        // Lock a separate inode so replacing the state file never releases the lock early.
        $lock = $this->lock('buckets');
        try {
            $file = $this->directory.'/buckets.json';
            $now = now()->getTimestampMs();
            $buckets = $this->read($file, $now);
            [$expires, $count] = $buckets[$key] ?? [$now + 60000, 0];
            if ($count >= $maximum || ($count === 0 && count($buckets) >= self::CAPACITY)) {
                throw AuthProblem::limited(60);
            }

            $buckets[$key] = [$expires, $count + 1];
            $json = json_encode($buckets, JSON_THROW_ON_ERROR);
            if (file_put_contents($file.'.next', $json) !== strlen($json) || ! rename($file.'.next', $file)) {
                throw new RuntimeException('Authentication limiter unavailable.');
            }
        } finally {
            fclose($lock);
        }
    }

    private function read(string $file, int $now): array
    {
        if (! file_exists($file)) {
            return [];
        }
        $raw = file_get_contents($file, false, null, 0, 524288);
        if ($raw === false || strlen($raw) >= 524288) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
        $entries = json_decode($raw, true, 4, JSON_THROW_ON_ERROR);
        if (! is_array($entries) || count($entries) > self::CAPACITY) {
            throw new RuntimeException('Invalid authentication counters.');
        }
        foreach ($entries as $key => $entry) {
            if (! preg_match('/^[a-f0-9]{64}$/D', $key) || ! is_array($entry)
                || ! is_int($entry[0] ?? null) || ! is_int($entry[1] ?? null) || $entry[1] < 1) {
                throw new RuntimeException('Invalid authentication counters.');
            }
            if ($entry[0] <= $now) {
                unset($entries[$key]);
            }
        }

        return $entries;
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

        throw AuthProblem::limited(2);
    }

    /** @return resource|null */
    private function lock(string $name, bool $nonblocking = false)
    {
        if (! is_dir($this->directory) && ! @mkdir($this->directory, 0700, true) && ! is_dir($this->directory)) {
            throw new RuntimeException('Authentication limiter unavailable.');
        }
        $handle = fopen($this->directory.'/'.$name.'.lock', 'c+b');
        if ($handle !== false && flock($handle, LOCK_EX | ($nonblocking ? LOCK_NB : 0), $busy)) {
            return $handle;
        }
        if ($handle !== false) {
            fclose($handle);
            if ($nonblocking && $busy) {
                return null;
            }
        }

        throw new RuntimeException('Authentication limiter unavailable.');
    }
}
