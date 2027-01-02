<?php

namespace App\Customer\Checkout;

use App\Customer\AuthProblem;
use App\Customer\Shopping\ShoppingInput;
use DateTimeImmutable;
use JsonException;

final class OrderCursor
{
    public static function encode(string $placedAtIsoMicro, string $orderId): string
    {
        $payload = [
            'k' => [$placedAtIsoMicro, strtolower($orderId)],
            'v' => 1,
        ];
        $json = json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);

        return rtrim(strtr(base64_encode($json), '+/', '-_'), '=');
    }

    /** @return array{0: string, 1: string} */
    public static function decode(string $token): array
    {
        $bytes = base64_decode(strtr($token, '-_', '+/'), true);
        if ($bytes === false || rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=') !== $token) {
            throw AuthProblem::invalid();
        }
        try {
            $payload = json_decode($bytes, false, 4, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw AuthProblem::invalid();
        }
        if (! is_object($payload)) {
            throw AuthProblem::invalid();
        }
        $vars = get_object_vars($payload);
        $keys = array_keys($vars);
        sort($keys);
        if ($keys !== ['k', 'v'] || $vars['v'] !== 1 || ! is_array($vars['k']) || count($vars['k']) !== 2) {
            throw AuthProblem::invalid();
        }
        [$placedAt, $orderId] = $vars['k'];
        if (! is_string($placedAt)
            || preg_match('/\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\z/', $placedAt) !== 1
            || ! is_string($orderId)
            || ShoppingInput::uuid($orderId) === null) {
            throw AuthProblem::invalid();
        }

        $format = 'Y-m-d\TH:i:s.u\Z';
        $date = DateTimeImmutable::createFromFormat('!'.$format, $placedAt);
        if ($date === false || $date->format($format) !== $placedAt || substr($placedAt, 0, 4) === '0000') {
            throw AuthProblem::invalid();
        }

        return [$placedAt, strtolower($orderId)];
    }
}
