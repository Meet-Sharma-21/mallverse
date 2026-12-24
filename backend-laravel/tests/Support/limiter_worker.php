<?php

namespace App\Customer {
    // These shims exist only in a disposable test process and target its named fixture.
    function lstat(string $path): array|false
    {
        if ($path === ($GLOBALS['limiterFixturePath'] ?? null) && $GLOBALS['limiterFixtureMode'] === 'lookup-failure') {
            return false;
        }
        $stat = \lstat($path);
        if ($stat !== false && $path === ($GLOBALS['limiterFixturePath'] ?? null) && $GLOBALS['limiterFixtureMode'] === 'foreign-owner') {
            $stat['uid'] = $stat['uid'] + 1;
        }

        return $stat;
    }

    function fopen(string $path, string $mode)
    {
        if ($path === ($GLOBALS['limiterFixturePath'] ?? null) && $GLOBALS['limiterFixtureMode'] !== 'rename-failure') {
            throw new \LogicException('Rejected fixture reached the file-open step.');
        }

        return \fopen($path, $mode);
    }

    function rename(string $from, string $to): bool
    {
        if (($GLOBALS['limiterFixtureMode'] ?? null) === 'rename-failure' && $to === ($GLOBALS['limiterFixturePath'] ?? null)) {
            $GLOBALS['limiterTempWasWritten'] = is_file($from) && filesize($from) > 0 && (fileperms($from) & 0777) === 0600;

            return false;
        }

        return \rename($from, $to);
    }
}

namespace {
    use App\Customer\AuthLimiter;
    use App\Customer\AuthProblem;
    use Illuminate\Contracts\Console\Kernel;

    require dirname(__DIR__, 2).'/vendor/autoload.php';

    $app = require dirname(__DIR__, 2).'/bootstrap/app.php';
    $app->make(Kernel::class)->bootstrap();
    $action = $argv[2] ?? '';
    if (! $app->environment('testing') || $app->configurationIsCached()
        || ! preg_match('/^customer-[a-f0-9]{24}$/D', $argv[1] ?? '')
        || ! in_array($action, ['first', 'second', 'lock-holder', 'reject'], true)) {
        exit(10);
    }

    $directory = storage_path('framework/testing/'.$argv[1]);
    $limiter = new AuthLimiter($directory);

    function signalAndWait(string $directory, string $ready, string $release): void
    {
        if (! touch($directory.'/'.$ready)) {
            throw new RuntimeException('Fixture readiness signal failed.');
        }
        $deadline = hrtime(true) + 8_000_000_000;
        do {
            clearstatcache(true, $directory.'/'.$release);
            if (is_file($directory.'/'.$release)) {
                return;
            }
            usleep(10_000);
        } while (hrtime(true) < $deadline);

        throw new RuntimeException('Fixture release was not received.');
    }

    if ($action === 'reject') {
        $file = $argv[3] ?? '';
        $mode = $argv[4] ?? '';
        if (! in_array($file, ['buckets.json', 'buckets.lock', 'argon-0.lock', 'argon-1.lock'], true)
            || ! in_array($mode, ['before-open', 'lookup-failure', 'foreign-owner', 'rename-failure'], true)) {
            exit(11);
        }
        $GLOBALS['limiterFixtureMode'] = $mode;
        $GLOBALS['limiterFixturePath'] = $directory.'/'.$file;
        try {
            if (str_starts_with($file, 'argon-')) {
                if ($file === 'argon-1.lock') {
                    // Occupy slot zero with an independent descriptor in this subprocess.
                    $slot = fopen($directory.'/argon-0.lock', 'rb');
                    if ($slot === false || ! flock($slot, LOCK_EX | LOCK_NB)) {
                        exit(12);
                    }
                }
                $limiter->hashing(static fn () => null);
            } else {
                $limiter->address('192.0.2.61');
            }
        } catch (RuntimeException $exception) {
            if ($exception::class !== RuntimeException::class
                || $exception->getMessage() !== 'Authentication limiter unavailable.'
                || ($mode === 'rename-failure' && empty($GLOBALS['limiterTempWasWritten']))) {
                exit(13);
            }
            echo 'storage_rejected';
            exit(0);
        }
        exit(14);
    }

    if ($action === 'lock-holder') {
        $handle = fopen($directory.'/buckets.lock', 'rb');
        if ($handle === false || ! flock($handle, LOCK_EX | LOCK_NB)) {
            exit(15);
        }
        try {
            signalAndWait($directory, 'lock-holder.ready', 'lock-release');
        } finally {
            fclose($handle);
        }
        echo 'released';
        exit(0);
    }

    $limiter->hashing(fn () => signalAndWait($directory, $action.'.ready', 'release'));

    $outcomes = ['address_allowed' => 0, 'address_quota' => 0, 'identity_allowed' => 0, 'identity_quota' => 0];
    foreach ([
        ['address', 16, fn () => $limiter->address('192.0.2.75')],
        ['identity', 3, fn () => $limiter->identity('login', 'concurrent@example.com')],
    ] as [$scope, $attempts, $attempt]) {
        for ($i = 0; $i < $attempts; $i++) {
            try {
                $attempt();
                $outcomes[$scope.'_allowed']++;
            } catch (AuthProblem $problem) {
                // These fresh, single-entry windows cannot be at capacity or expire within two seconds.
                $retry = (int) $problem->render(request())->headers->get('Retry-After');
                if ($problem->getCode() !== 429 || $retry <= 2 || $retry > 60) {
                    exit(16);
                }
                $outcomes[$scope.'_quota']++;
            }
        }
    }
    echo json_encode($outcomes, JSON_THROW_ON_ERROR);
}
