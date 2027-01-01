<?php

namespace App\Customer;

use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Str;
use LogicException;
use SensitiveParameter;

final class CustomerSessions
{
    public function __construct(
        private readonly Connection $db,
        private readonly AuthLimiter $limiter,
    ) {}

    public function register(#[SensitiveParameter] Credentials $credentials): void
    {
        $this->limiter->identity('register', $credentials->email);
        $credentials->checkStrength();
        $hash = $this->limiter->hashing($credentials->hash(...));
        $this->db->insert(
            'INSERT INTO mallverse.customers (id, email, password_hash) VALUES (?, ?, ?)
             ON CONFLICT (email) DO NOTHING',
            [(string) Str::uuid(), $credentials->email, $hash],
        );
    }

    public function login(
        #[SensitiveParameter] Credentials $credentials,
        #[SensitiveParameter] ?string $presented,
        int $seconds,
    ): array {
        $this->limiter->identity('login', $credentials->email);
        $account = $this->db->table('mallverse.customers as c')
            ->where('c.email', $credentials->email)->first(['c.id', 'c.password_hash']);

        // Do not hold a PostgreSQL connection during the memory-hard operation.
        if ($this->db->transactionLevel() === 0) {
            $this->db->disconnect();
        }
        $valid = $this->limiter->hashing(fn () => $credentials->verify($account?->password_hash));
        if (! $valid || $account === null) {
            throw AuthProblem::credentials();
        }

        $token = $this->db->transaction(function () use ($account, $credentials, $presented, $seconds): string {
            $active = $this->db->table('mallverse.customers as c')
                ->where('c.id', $account->id)->where('c.email', $credentials->email)
                ->where('c.password_hash', $account->password_hash)->where('c.disabled', false)->exists();
            if (! $active) {
                throw AuthProblem::credentials();
            }

            return $this->start($account->id, $presented, $seconds);
        });

        return [['id' => $account->id, 'email' => $credentials->email], $token];
    }

    public function start(string $id, #[SensitiveParameter] ?string $presented, int $seconds): string
    {
        if ($this->db->transactionLevel() === 0) {
            throw new LogicException('Session rotation requires a transaction.');
        }
        $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $this->revoke($presented);
        $this->db->insert(
            "INSERT INTO mallverse.customer_sessions (id, customer_id, token_digest, expires_at)
             VALUES (?, ?, decode(?, 'hex'), now() + make_interval(secs => ?))",
            [(string) Str::uuid(), $id, hash('sha256', $token), $seconds],
        );

        return $token;
    }

    public static function identity(string $id, ?string $email, #[SensitiveParameter] ?string $phone): array
    {
        $identity = ['id' => $id, 'email' => $email];
        if ($phone !== null) {
            $identity['masked_phone'] = '+91 ••••• ••'.substr($phone, -3);
        }

        return $identity;
    }

    private function digest(#[SensitiveParameter] ?string $token): ?string
    {
        return $token !== null && preg_match('/^[A-Za-z0-9_-]{43}$/D', $token) ? hash('sha256', $token) : null;
    }

    public function revoke(#[SensitiveParameter] ?string $token): void
    {
        $digest = $this->digest($token);
        if ($digest !== null) {
            $this->db->update(
                "UPDATE mallverse.customer_sessions SET revoked_at = clock_timestamp()
                 WHERE token_digest = decode(?, 'hex') AND revoked_at IS NULL",
                [$digest],
            );
        }
    }

    public function current(#[SensitiveParameter] ?string $token): array
    {
        $account = $this->activeCustomer($token)
            ->select('c.id', 'c.email')
            // The historical test and reference schema can still restore password sessions.
            ->selectRaw("to_jsonb(c)->>'phone_e164' AS phone_e164")->first();
        if ($account === null) {
            throw new AuthProblem(401, 'authentication_required');
        }

        return self::identity($account->id, $account->email, $account->phone_e164);
    }

    public static function cookieName(): string
    {
        return config('customer.secure') ? '__Host-mallverse_session' : 'mallverse_session';
    }

    public static function presented(#[SensitiveParameter] array $cookies): ?string
    {
        $value = $cookies[self::cookieName()] ?? null;

        return is_string($value) ? $value : null;
    }

    public function activeCustomer(#[SensitiveParameter] ?string $token): Builder
    {
        $digest = $this->digest($token);
        if ($digest === null) {
            throw new AuthProblem(401, 'authentication_required');
        }

        return $this->db->table('mallverse.customers as c')
            ->join('mallverse.customer_sessions as s', 'c.id', 's.customer_id')
            ->whereRaw("s.token_digest = decode(?, 'hex')", [$digest])
            ->whereNull('s.revoked_at')->whereRaw('s.expires_at > clock_timestamp()')
            ->where('c.disabled', false);
    }
}
