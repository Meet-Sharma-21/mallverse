<?php

namespace App\Providers;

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
