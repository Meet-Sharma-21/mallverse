<?php

return [
    'delivery' => env('OTP_DELIVERY', 'disabled'),
    'spool_directory' => env('OTP_SPOOL_DIRECTORY'),
    'identity_key' => env('OTP_IDENTITY_KEY'),
    'digest_key' => env('OTP_DIGEST_KEY'),
    'key_version' => env('OTP_KEY_VERSION', 1),
    'previous_digest_key' => env('OTP_PREVIOUS_DIGEST_KEY'),
    'previous_key_version' => env('OTP_PREVIOUS_KEY_VERSION'),
    'previous_key_until' => env('OTP_PREVIOUS_KEY_UNTIL'),
];
