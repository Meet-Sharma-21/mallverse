<?php

namespace App\Commerce\Payments;

use App\Customer\AuthProblem;

final class CodPaymentProvider implements PaymentProvider
{
    public function code(): string
    {
        return 'cod';
    }

    public function supportsMethod(string $paymentMethod): bool
    {
        return $paymentMethod === 'cod';
    }

    public function isAvailable(): bool
    {
        return true;
    }

    public function initiate(PaymentInitiationRequest $request): PaymentInitiationResult
    {
        if ($request->paymentMethod !== 'cod') {
            throw new AuthProblem(422, 'payment_method_unavailable', 'Selected payment method is not supported by Cash on Delivery.');
        }

        return new PaymentInitiationResult('cod', 'due_on_delivery');
    }

    public function reconcile(PaymentReconciliationRequest $request): PaymentOutcome
    {
        return new PaymentOutcome('due_on_delivery');
    }
}
