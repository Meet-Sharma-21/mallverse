<?php

namespace App\Customer;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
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

        $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $digest = hash('sha256', $token);
        $this->db->transaction(function () use ($account, $credentials, $presented, $digest, $seconds): void {
            $active = $this->db->table('mallverse.customers as c')
                ->where('c.id', $account->id)->where('c.email', $credentials->email)
                ->where('c.password_hash', $account->password_hash)->where('c.disabled', false)->exists();
            if (! $active) {
                throw AuthProblem::credentials();
            }

            $this->revoke($presented);
            $this->db->insert(
                "INSERT INTO mallverse.customer_sessions (id, customer_id, token_digest, expires_at)
                 VALUES (?, ?, decode(?, 'hex'), now() + make_interval(secs => ?))",
                [(string) Str::uuid(), $account->id, $digest, $seconds],
            );
        });

        return [['id' => $account->id, 'email' => $credentials->email], $token];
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
        $digest = $this->digest($token);
        if ($digest !== null) {
            $account = $this->db->table('mallverse.customers as c')
                ->join('mallverse.customer_sessions as s', 'c.id', 's.customer_id')
                ->whereRaw("s.token_digest = decode(?, 'hex')", [$digest])
                ->whereNull('s.revoked_at')->whereRaw('s.expires_at > clock_timestamp()')
                ->where('c.disabled', false)->first(['c.id', 'c.email']);
            if ($account !== null) {
                return ['id' => $account->id, 'email' => $account->email];
            }
        }

        throw new AuthProblem(401, 'authentication_required');
    }
}
