<?php

namespace App\Customer\Otp;

use App\Customer\AuthProblem;
use SensitiveParameter;

final readonly class OtpKeys
{
    private function __construct(
        private string $identity,
        private string $digest,
        public int $version,
        private ?string $previous,
        private ?int $previousVersion,
        private ?int $previousUntil,
    ) {}

    public static function configured(): self
    {
        $identity = self::decode(config('otp.identity_key'));
        $digest = self::decode(config('otp.digest_key'));
        $version = filter_var(config('otp.key_version'), FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]);
        $app = config('app.key');
        $appKey = is_string($app) && str_starts_with($app, 'base64:') ? base64_decode(substr($app, 7), true) : $app;
        if ($version === false || ! is_string($appKey) || $appKey === '' || $identity === $digest || in_array($appKey, [$identity, $digest], true)) {
            throw AuthProblem::unavailable();
        }

        $previous = config('otp.previous_digest_key');
        $prevVersion = config('otp.previous_key_version');
        $prevUntil = config('otp.previous_key_until');
        if ($previous === null && $prevVersion === null && $prevUntil === null) {
            return new self($identity, $digest, $version, null, null, null);
        }
        $previous = self::decode($previous);
        $prevVersion = filter_var($prevVersion, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 2147483647]]);
        $prevUntil = filter_var($prevUntil, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if ($prevVersion === false || $prevVersion === $version || $prevUntil === false || $prevUntil > time() + 300
            || in_array($previous, [$appKey, $identity, $digest], true)) {
            throw AuthProblem::unavailable();
        }

        return new self($identity, $digest, $version, $previous, $prevVersion, $prevUntil);
    }

    private static function decode(#[SensitiveParameter] mixed $value): string
    {
        $decoded = is_string($value) ? base64_decode($value, true) : false;
        if ($decoded === false || strlen($decoded) !== 32 || base64_encode($decoded) !== $value) {
            throw AuthProblem::unavailable();
        }

        return $decoded;
    }

    public function identity(#[SensitiveParameter] OtpInput $input): string
    {
        return $this->mac($this->identity, ['identity', $input->channel, $input->identity]);
    }

    public function address(#[SensitiveParameter] string $ip): string
    {
        return $this->mac($this->identity, ['address', $ip]);
    }

    public function digest(string $channel, string $key, string $id, #[SensitiveParameter] string $code): string
    {
        return $this->mac($this->digest, ['digest', 'authenticate', $channel, $key, $id, $code]);
    }

    public function check(string $channel, string $key, string $id, #[SensitiveParameter] string $code, int $version, string $stored): bool
    {
        $secret = match (true) {
            $version === $this->version => $this->digest,
            $version === $this->previousVersion && time() < $this->previousUntil => $this->previous,
            default => null,
        };

        return $secret !== null && hash_equals($stored, $this->mac($secret, ['digest', 'authenticate', $channel, $key, $id, $code]));
    }

    private function mac(#[SensitiveParameter] string $secret, #[SensitiveParameter] array $fields): string
    {
        return hash_hmac('sha256', json_encode(['mallverse-otp-v1', ...$fields], JSON_THROW_ON_ERROR), $secret);
    }
}
