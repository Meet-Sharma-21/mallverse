<?php

namespace App\Commerce\Payments;

use App\Customer\AuthProblem;

final class PaymentProviderRegistry
{
    /** @var array<string, PaymentProvider> */
    private array $providers = [];

    /** @param list<PaymentProvider> $providers */
    public function __construct(array $providers = [])
    {
        foreach ($providers as $provider) {
            $this->register($provider);
        }
    }

    public static function defaults(): self
    {
        return new self([
            new CodPaymentProvider,
            new UnavailableOnlinePaymentProvider('simulator'),
        ]);
    }

    public function register(PaymentProvider $provider): void
    {
        $this->providers[$provider->code()] = $provider;
    }

    public function forMethod(string $paymentMethod): PaymentProvider
    {
        foreach ($this->providers as $provider) {
            if ($provider->supportsMethod($paymentMethod)) {
                return $provider;
            }
        }

        throw new AuthProblem(422, 'payment_method_unavailable', 'Selected payment method is not currently available.');
    }

    public function isMethodAvailable(string $paymentMethod): bool
    {
        foreach ($this->providers as $provider) {
            if ($provider->supportsMethod($paymentMethod)) {
                return $provider->isAvailable();
            }
        }

        return false;
    }
}
