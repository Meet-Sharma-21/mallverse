<?php

use App\Database\PostgresBaseline;
use Illuminate\Database\PostgresConnection;

require __DIR__.'/../vendor/autoload.php';

if (PHP_SAPI !== 'cli' || $argv !== [$argv[0], '--adopt-development'] || ! stream_isatty(STDIN)) {
    fwrite(STDERR, "Adoption requires an interactive maintenance session and --adopt-development.\n");
    exit(1);
}

fwrite(STDOUT, "Type ADOPT mallverse_laravel_dev 16859 7720525215699676141 0002_customer_auth to confirm owner authorization:\n");
$confirmation = rtrim((string) fgets(STDIN, 256), "\r\n");

try {
    PostgresBaseline::verifyDevelopmentAuthorization($confirmation);
    $socket = '/Users/meetsharma/mallverse/backend/.pgsocket';
    $database = 'mallverse_laravel_dev';
    $osUser = posix_getpwuid(posix_geteuid())['name'] ?? null;
    if ($osUser === null || realpath($socket) !== $socket) {
        throw new RuntimeException('Local owner or PostgreSQL socket could not be verified.');
    }

    $pdo = new PDO("pgsql:host={$socket};port=55432;dbname={$database};connect_timeout=3", $osUser, null, [
        PDO::ATTR_TIMEOUT => 3,
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_STRINGIFY_FETCHES => false,
    ]);
    $db = new PostgresConnection($pdo, $database, '', ['host' => $socket]);
    PostgresBaseline::adoptAuthorizedDevelopment($db, $confirmation);
} catch (Throwable) {
    fwrite(STDERR, "Adoption did not report success. Verify the ledger read-only before retrying.\n");
    exit(1);
}

fwrite(STDOUT, 'Adopted '.PostgresBaseline::ADOPTION." in batch 1. Application data verified unchanged.\n");
