<?php

namespace App\Customer\Otp;

use SensitiveParameter;

final class MemoryOtpDelivery implements OtpDelivery
{
    private array $messages = [];

    public function deliver(string $id, string $channel, #[SensitiveParameter] string $destination, #[SensitiveParameter] string $code, int $expires): void
    {
        $this->messages[$id] = [$code, $expires];
    }

    public function discard(string $id): void
    {
        unset($this->messages[$id]);
    }

    public function code(string $id): ?string
    {
        $entry = $this->messages[$id] ?? null;

        return $entry !== null && $entry[1] > time() ? $entry[0] : null;
    }
}
