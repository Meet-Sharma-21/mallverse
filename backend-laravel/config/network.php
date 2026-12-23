<?php

return [
    // The canonical HTTPS origin (including any nonstandard port) comes from app.url.
    'proxies' => env('TRUSTED_PROXIES', ''),
    'hsts_seconds' => env('HSTS_MAX_AGE', '300'),
];
