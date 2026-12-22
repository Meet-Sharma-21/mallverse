<?php

use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use Illuminate\Contracts\Console\Kernel;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$app = require dirname(__DIR__, 2).'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();
if (! $app->environment('testing') || ! preg_match('/^customer-[a-f0-9]{24}$/D', $argv[1] ?? '')
    || ! in_array($argv[2] ?? '', ['first', 'second'], true)) {
    exit(10);
}

$directory = storage_path('framework/testing/'.$argv[1]);
$limiter = new AuthLimiter($directory);
$limiter->hashing(function () use ($directory, $argv): void {
    touch($directory.'/'.$argv[2].'.ready');
    $deadline = microtime(true) + 8;
    while (! file_exists($directory.'/release')) {
        if (microtime(true) > $deadline) {
            exit(11);
        }
        usleep(10000);
    }
});

$accepted = 0;
for ($i = 0; $i < 3; $i++) {
    try {
        $limiter->identity('login', 'concurrent@example.com');
        $accepted++;
    } catch (AuthProblem $problem) {
        if ($problem->getCode() !== 429) {
            exit(12);
        }
    }
}
echo $accepted;
