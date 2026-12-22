<?php

return [
    'secure' => ! in_array(env('APP_ENV'), ['local', 'testing'], true),
    'session_seconds' => env('SESSION_SECONDS', 43200),
];
