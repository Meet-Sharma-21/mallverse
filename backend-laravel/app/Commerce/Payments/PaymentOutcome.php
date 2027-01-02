<?php

namespace App\Commerce\Payments;

final readonly class PaymentOutcome
{
    public function __construct(
        public string $status,
        public ?string $opaqueReference = null,
        public ?string $failureCode = null,
        public bool $requiresReconciliation = false,
    ) {}
}
