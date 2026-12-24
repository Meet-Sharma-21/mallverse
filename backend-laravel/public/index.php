<?php

use Illuminate\Foundation\Application;
use Illuminate\Http\Request;

define('LARAVEL_START', microtime(true));

// Resolve storage root consistently with Illuminate\Foundation\Application::storagePath().
$storagePath = $_ENV['LARAVEL_STORAGE_PATH'] ?? $_SERVER['LARAVEL_STORAGE_PATH'] ?? null;
if ($storagePath !== null) {
    $validStorage = is_string($storagePath)
        && $storagePath !== '/'
        && preg_match('~\A/(?:[^/\x00]+/)*[^/\x00]+\z~D', $storagePath) === 1
        && preg_match('~/(?:\.|\.\.)(?:/|$)~D', $storagePath) === 0;
    if ($validStorage) {
        for ($part = $storagePath; ; $part = dirname($part)) {
            clearstatcache(true, $part);
            $stat = @lstat($part);
            if ($stat === false || ($stat['mode'] & 0170000) !== 0040000) {
                $validStorage = false;
                break;
            }
            if ($part === '/') {
                break;
            }
        }
    }
    if (! $validStorage) {
        $rawUri = (string) ($_SERVER['REQUEST_URI'] ?? '');
        $requestPath = parse_url($rawUri, PHP_URL_PATH);
        if (! is_string($requestPath)) {
            $qpos = strpos($rawUri, '?');
            $requestPath = $qpos === false ? $rawUri : substr($rawUri, 0, $qpos);
        }
        $isApi = preg_match('~\A/api(?:/|$)~i', $requestPath) === 1;
        http_response_code(500);
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        header('Referrer-Policy: no-referrer');
        header('X-Frame-Options: DENY');
        header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
        header("Content-Security-Policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
        if ($isApi) {
            header('Content-Type: application/problem+json');
            echo json_encode([
                'type' => 'urn:mallverse:problem:internal_error',
                'title' => 'Internal Server Error',
                'status' => 500,
                'code' => 'internal_error',
                'request_id' => null,
            ], JSON_UNESCAPED_SLASHES)."\n";
        } else {
            header('Content-Type: text/plain; charset=utf-8');
            echo "Internal Server Error\n";
        }
        exit(1);
    }
} else {
    $storagePath = __DIR__.'/../storage';
}

// Determine if the application is in maintenance mode...
$frameworkDir = $storagePath.'/framework';
$maintenance = $frameworkDir.'/maintenance.php';
if (! is_link($frameworkDir) && is_dir($frameworkDir) && ! is_link($maintenance) && is_file($maintenance)) {
    require $maintenance;
}

// Register the Composer autoloader...
require __DIR__.'/../vendor/autoload.php';

// Bootstrap Laravel and handle the request...
/** @var Application $app */
$app = require_once __DIR__.'/../bootstrap/app.php';

$app->handleRequest(Request::capture());
