<?php

use App\Customer\Otp\LocalOtpSpool;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Artisan::command('otp:spool-read {challenge}', function () {
    if (! stream_isatty(STDIN) || ! stream_isatty(STDOUT)) {
        $this->error('Use a private interactive terminal.');

        return 1;
    }
    try {
        $code = LocalOtpSpool::configured()->take((string) $this->argument('challenge'));
        if ($code !== null) {
            $this->line($code);

            return 0;
        }
    } catch (Throwable) {
        // Never render filesystem exception details from the private spool.
    }
    $this->error('No retrievable verification message.');

    return 1;
})->purpose('Retrieve and remove a local OTP message by exact challenge ID');

Artisan::command('otp:spool-purge', function () {
    try {
        LocalOtpSpool::configured()->purgeExpired();

        return 0;
    } catch (Throwable) {
        $this->error('The local verification spool could not be checked.');

        return 1;
    }
})->purpose('Remove expired messages from the private local OTP spool');

Schedule::command('otp:spool-purge')->everyMinute()
    ->when(static fn (): bool => app()->environment('local') && config('otp.delivery') === 'spool');
