<?php

namespace App\Commerce\Payments;

final readonly class PaymentInitiationRequest
{
    public function __construct(
        public string $orderId,
        public string $orderNumber,
        public string $initiationKey,
        public string $paymentMethod,
        public string $amountMinor,
        public string $currency,
    ) {}
}
