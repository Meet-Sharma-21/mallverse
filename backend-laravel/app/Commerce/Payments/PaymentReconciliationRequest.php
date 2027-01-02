<?php

namespace App\Commerce\Payments;

final readonly class PaymentReconciliationRequest
{
    public function __construct(
        public string $orderId,
        public string $attemptId,
        public string $paymentMethod,
        public string $amountMinor,
        public string $currency,
        public ?string $opaqueProviderReference,
    ) {}
}
