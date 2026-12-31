<?php

namespace App\Customer\Otp;

use App\Customer\AuthProblem;
use App\Customer\Credentials;
use JsonException;
use SensitiveParameter;

final readonly class OtpInput
{
    private function __construct(
        public string $channel,
        public string $identity,
        public ?string $challengeId,
        public ?string $code,
    ) {}

    public static function parse(#[SensitiveParameter] string $body, bool $verify): self
    {
        try {
            $data = json_decode($body, false, 5, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw AuthProblem::invalid();
        }
        $allowed = $verify ? ['channel', 'identity', 'challenge_id', 'code'] : ['channel', 'identity', 'challenge_id'];
        if (! is_object($data) || array_diff(array_keys(get_object_vars($data)), $allowed)
            || ! in_array($data->channel ?? null, ['email', 'mobile'], true)
            || ! is_string($data->identity ?? null) || strlen($data->identity) > 1024) {
            throw AuthProblem::invalid();
        }
        $id = $data->challenge_id ?? null;
        $code = $data->code ?? null;
        if (($verify || property_exists($data, 'challenge_id')) && ! self::validId($id)) {
            throw AuthProblem::invalid();
        }
        if ($verify && (! is_string($code) || ! preg_match('/\A[0-9]{6}\z/', $code))) {
            throw AuthProblem::invalid();
        }
        $identity = $data->identity;
        if ($data->channel === 'email') {
            $identity = Credentials::identity($identity);
        } elseif (! preg_match('/\A\+91[6-9][0-9]{9}\z/', $identity)) {
            throw AuthProblem::invalid();
        }

        return new self($data->channel, $identity, $id === null ? null : strtolower($id), $code);
    }

    public static function validId(mixed $id): bool
    {
        return is_string($id) && preg_match('/\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/i', $id) === 1;
    }
}
