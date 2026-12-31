<?php

namespace App\Customer;

use JsonException;
use Normalizer;
use SensitiveParameter;

final readonly class Credentials
{
    private function __construct(public string $email, private string $password) {}

    public static function fromJson(#[SensitiveParameter] string $body): self
    {
        try {
            $fields = json_decode($body, false, 8, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw AuthProblem::invalid();
        }
        if (! is_object($fields) || count((array) $fields) !== 2
            || ! is_string($fields->email ?? null) || ! is_string($fields->password ?? null)
            || mb_strlen($fields->email) > 320 || mb_strlen($fields->password) > 128) {
            throw AuthProblem::invalid();
        }

        $password = Normalizer::normalize($fields->password, Normalizer::FORM_C);
        if ($password === false || $password === '' || mb_strlen($password) > 128) {
            throw AuthProblem::invalid();
        }

        return new self(self::identity($fields->email), $password);
    }

    private static function strip(string $value): string
    {
        return preg_replace('/^[\s\x1c-\x1f]+|[\s\x1c-\x1f]+$/u', '', $value);
    }

    public static function identity(#[SensitiveParameter] string $address): string
    {
        $address = self::strip($address);
        if (strlen($address) > 254 || substr_count($address, '@') !== 1) {
            throw AuthProblem::invalid();
        }

        [$local, $domain] = explode('@', $address);
        // Unquoted ASCII dot-atom. The reference uses email-validator with strict=False.
        if ($local === '' || str_starts_with($local, '.') || str_ends_with($local, '.') || str_contains($local, '..')
            || preg_match('/[^a-zA-Z0-9.!#$%&\'*+\/=?^_\x60{|}~-]/', $local)
            || $domain === '' || preg_match('/[\p{C}\p{Z}]/u', $domain)) {
            throw AuthProblem::invalid();
        }

        $checks = IDNA_USE_STD3_RULES | IDNA_CHECK_BIDI | IDNA_CHECK_CONTEXTJ;
        $ascii = idn_to_ascii($domain, $checks | IDNA_NONTRANSITIONAL_TO_ASCII, INTL_IDNA_VARIANT_UTS46);
        if ($ascii === false || ! str_contains($ascii, '.') || ! preg_match('/[a-z]$/D', $ascii)
            || preg_match('/\.(arpa|invalid|local|localhost|onion|test)$/D', $ascii)) {
            throw AuthProblem::invalid();
        }
        $unicode = idn_to_utf8($ascii, $checks | IDNA_NONTRANSITIONAL_TO_UNICODE, INTL_IDNA_VARIANT_UTS46);
        if ($unicode === false || preg_match('/\p{S}/u', $unicode)
            || strlen($local.'@'.$unicode) > 254 || strlen($local.'@'.$ascii) > 254) {
            throw AuthProblem::invalid();
        }

        return strtolower($local.'@'.$ascii);
    }

    public function checkStrength(): void
    {
        $value = $this->password;
        if (mb_strlen($value) < 8 || ! preg_match('/\p{Lu}/u', $value) || ! preg_match('/\p{Ll}/u', $value)
            || ! preg_match('/\p{Nd}/u', $value) || ! preg_match('/[\p{P}\p{S}]/u', $value)) {
            throw new AuthProblem(422, 'weak_password',
                'Use 8–128 characters with uppercase and lowercase letters, a digit and a symbol.');
        }

        $folded = mb_convert_case($value, MB_CASE_FOLD, 'UTF-8');
        $compact = preg_replace('/[^\p{L}\p{N}]/u', '', $folded);
        $local = explode('@', $this->email)[0];
        if (count(array_unique(mb_str_split(self::strip($value)))) < 4
            || preg_match('/^(.{1,16})\1+$/uD', self::strip($folded))
            || str_contains($folded, $this->email) || (strlen($local) >= 5 && str_contains($folded, $local))
            || preg_match('/^(?:password|letmein|mallverse|qwerty|welcome|admin|iloveyou|1234567890?)+[0-9]*$/D', $compact)
            || in_array($compact, ['abcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjkl', 'correcthorsebatterystaple'], true)) {
            throw new AuthProblem(422, 'weak_password', 'Avoid common patterns, repeated sequences and your email address.');
        }
    }

    public function hash(): string
    {
        return password_hash($this->password, PASSWORD_ARGON2ID, [
            'memory_cost' => 65536, 'time_cost' => 3, 'threads' => 1,
        ]);
    }

    public function verify(#[SensitiveParameter] ?string $hash): bool
    {
        if ($hash === null) {
            // A well-formed dummy PHC record costs one verification for an unknown address.
            $hash = '$argon2id$v=19$m=65536,t=3,p=1$'.rtrim(base64_encode(random_bytes(16)), '=')
                .'$'.rtrim(base64_encode(random_bytes(32)), '=');
        }

        return password_verify($this->password, $hash);
    }
}
