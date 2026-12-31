<?php

namespace App\Customer\Otp;

use SensitiveParameter;

interface OtpDelivery
{
    public function deliver(string $id, string $channel, #[SensitiveParameter] string $destination, #[SensitiveParameter] string $code, int $expires): void;

    public function discard(string $id): void;
}
