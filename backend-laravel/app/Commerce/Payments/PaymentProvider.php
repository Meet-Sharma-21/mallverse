<?php

namespace App\Commerce\Payments;

interface PaymentProvider
{
    public function code(): string;

    public function supportsMethod(string $paymentMethod): bool;

    public function isAvailable(): bool;

    public function initiate(PaymentInitiationRequest $request): PaymentInitiationResult;

    public function reconcile(PaymentReconciliationRequest $request): PaymentOutcome;
}
