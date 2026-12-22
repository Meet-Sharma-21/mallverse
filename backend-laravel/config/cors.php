<?php

$local = in_array(env('APP_ENV'), ['local', 'testing'], true);
$defaults = $local ? 'http://localhost:5173,http://127.0.0.1:5173' : '';
$origins = array_map('trim', explode(',', (string) env('AUTH_ORIGINS', $defaults)));

return [
    'allowed_origins' => array_values(array_filter($origins, static function (string $origin) use ($local): bool {
        $pattern = $local
            ? '~^https?://(?:localhost|127\.0\.0\.1)(?::[1-9][0-9]{0,4})?$~D'
            : '~^https://(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}(?::[1-9][0-9]{0,4})?$~D';

        return preg_match($pattern, $origin) && parse_url($origin) !== false;
    })),
    'allowed_methods' => ['GET', 'POST'],
    'allowed_headers' => ['Accept', 'Accept-Language', 'Content-Language', 'Content-Type', 'X-MallVerse-CSRF'],
    'max_age' => 600,
];
