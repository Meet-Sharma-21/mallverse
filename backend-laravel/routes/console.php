<?php

use App\Customer\Checkout\CheckoutReservationExpiry;
use App\Customer\Otp\LocalOtpSpool;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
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

// Manual bounded expiry command for future authorized owner/worker execution.
// Intentionally NOT scheduled in this phase.
Artisan::command('checkout:expire-reservations {--limit=25}', function () {
    $rawLimit = $this->option('limit');
    if (! is_string($rawLimit) && ! is_int($rawLimit)) {
        $this->error('Limit must be an integer between 1 and 100.');

        return 1;
    }
    $text = (string) $rawLimit;
    if (preg_match('/\A[1-9][0-9]{0,2}\z/', $text) !== 1 || (int) $text > CheckoutReservationExpiry::MAX_BATCH_SIZE) {
        $this->error('Limit must be an integer between 1 and 100.');

        return 1;
    }
    try {
        $summary = (new CheckoutReservationExpiry)->expireDue(DB::connection(), (int) $text);
        $this->line(json_encode($summary, JSON_THROW_ON_ERROR));

        return 0;
    } catch (Throwable) {
        $this->error('Reservation expiry could not execute with the current database role or schema.');

        return 1;
    }
})->purpose('Expire due awaiting-payment checkout reservations in bounded per-order transactions (unscheduled)');

Artisan::command('checkout:prune-quotes', function () {
    try {
        $deleted = (new CheckoutReservationExpiry)->pruneExpiredQuotes(DB::connection());
        $this->line("Expired quotes removed: {$deleted}");

        return 0;
    } catch (Throwable) {
        $this->error('Expired quotes could not be pruned with the current database role or schema.');

        return 1;
    }
})->purpose('Prune up to 100 expired checkout quotes using the migrator connection (unscheduled)');
