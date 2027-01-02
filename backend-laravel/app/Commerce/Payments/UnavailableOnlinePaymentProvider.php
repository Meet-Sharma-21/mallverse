<?php

namespace App\Commerce\Payments;

use App\Customer\AuthProblem;

final class UnavailableOnlinePaymentProvider implements PaymentProvider
{
    public function __construct(private readonly string $providerCode = 'simulator') {}

    public function code(): string
    {
        return $this->providerCode;
    }

    public function supportsMethod(string $paymentMethod): bool
    {
        return $paymentMethod === 'online_simulated';
    }

    public function isAvailable(): bool
    {
        return false;
    }

    public function initiate(PaymentInitiationRequest $request): PaymentInitiationResult
    {
        throw new AuthProblem(422, 'payment_method_unavailable', 'Online payments are not currently available.');
    }

    public function reconcile(PaymentReconciliationRequest $request): PaymentOutcome
    {
        return new PaymentOutcome('unavailable', failureCode: 'provider_unavailable', requiresReconciliation: true);
    }
}
