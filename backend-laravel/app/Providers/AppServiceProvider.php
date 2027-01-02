<?php

namespace App\Providers;

use App\Commerce\Payments\PaymentProviderRegistry;
use App\Customer\Otp\MemoryOtpDelivery;
use App\Customer\Otp\OtpDelivery;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        $this->app->singleton(
            PaymentProviderRegistry::class,
            static fn (): PaymentProviderRegistry => PaymentProviderRegistry::defaults(),
        );

        if ($this->app->environment('testing')) {
            $this->app->singleton(OtpDelivery::class, MemoryOtpDelivery::class);
        }
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        //
    }
}
