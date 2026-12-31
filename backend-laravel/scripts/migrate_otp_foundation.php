<?php

use Illuminate\Database\PostgresConnection;

if (PHP_SAPI !== 'cli' || $argv !== [$argv[0], '--apply-otp-foundation'] || ! stream_isatty(STDIN)) {
    fwrite(STDERR, "Use an interactive maintenance terminal and --apply-otp-foundation.\n");
    exit(1);
}

fwrite(STDOUT, "After a verified post-adoption recovery rehearsal, type MIGRATE OTP FOUNDATION mallverse_laravel_dev 16859:\n");
if (rtrim((string) fgets(STDIN, 160), "\r\n") !== 'MIGRATE OTP FOUNDATION mallverse_laravel_dev 16859') {
    exit(1);
}

require __DIR__.'/../vendor/autoload.php';

try {
    $passwordFile = getenv('PGPASSFILE');
    $metadata = is_string($passwordFile) && realpath($passwordFile) === $passwordFile ? @lstat($passwordFile) : false;
    $user = posix_getpwuid(posix_geteuid())['name'] ?? null;
    $socket = '/Users/meetsharma/mallverse/backend/.pgsocket';
    if ($metadata === false || ($metadata['mode'] & 0177777) !== 0100600 || $metadata['uid'] !== posix_geteuid()
        || $user === null || realpath($socket) !== $socket) {
        throw new RuntimeException('Private migrator credentials or the owner socket could not be verified.');
    }

    $options = [PDO::ATTR_TIMEOUT => 3, PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_STRINGIFY_FETCHES => false];
    // This peer connection only attests the cluster and migrator backend. It never runs DDL.
    $admin = new PDO("pgsql:host={$socket};port=55432;dbname=mallverse_laravel_dev", $user, null, $options);
    $admin->exec('SET default_transaction_read_only = on');
    $admin->exec("SET statement_timeout = '5s'");
    if ($admin->query(<<<'SQL'
        SELECT system_identifier::text = '7720525215699676141'
            AND current_setting('server_version_num')::int / 10000 = 17
            AND current_setting('port') = '55432' AND inet_server_addr() IS NULL
            AND (SELECT oid = 16859 FROM pg_database WHERE datname = current_database())
        FROM pg_catalog.pg_control_system()
        SQL)->fetchColumn() !== true) {
        throw new RuntimeException('Unexpected development cluster.');
    }

    $pdo = new PDO('pgsql:host=127.0.0.1;port=55432;dbname=mallverse_laravel_dev', 'mallverse_laravel_migrator', null, $options);
    $db = new PostgresConnection($pdo, 'mallverse_laravel_dev', '', ['name' => 'otp']);
    $label = 'mallverse_otp_'.bin2hex(random_bytes(12));
    $db->scalar("SELECT set_config('application_name', ?, false)", [$label]);
    $match = $admin->prepare(<<<'SQL'
        SELECT count(*) FROM pg_catalog.pg_stat_activity
        WHERE pid = ? AND application_name = ? AND datid = 16859
            AND usename = 'mallverse_laravel_migrator' AND client_addr = '127.0.0.1'
        SQL);
    $match->execute([$db->scalar('SELECT pg_backend_pid()'), $label]);
    if ($match->fetchColumn() !== 1) {
        throw new RuntimeException('Unverified migrator backend.');
    }
    $match = null;
    $admin = null;

    $run = require __DIR__.'/../database/forward/run_otp_foundation.php';
    echo $run($db) ? "OTP foundation applied in Laravel batch 2.\n" : "OTP foundation already recorded. No migration replayed.\n";
} catch (Throwable) {
    fwrite(STDERR, "OTP foundation did not report success. Check the qualified ledger read-only before considering a retry.\n");
    exit(1);
}
