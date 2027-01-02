<?php

namespace App\Commerce\Payments;

final readonly class PaymentInitiationResult
{
    public function __construct(
        public string $providerCode,
        public string $status,
        public ?string $opaqueReference = null,
        public ?string $failureCode = null,
    ) {}
}
