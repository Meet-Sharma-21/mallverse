<?php

namespace App\Customer\Otp;

use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\CustomerSessions;
use Closure;
use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use SensitiveParameter;
use Throwable;

final readonly class OtpAuthentication
{
    private const SLOT_LIMIT = 1000;

    public function __construct(
        private Connection $db,
        private CustomerSessions $sessions,
        private OtpQuota $quota,
    ) {}

    public function issue(#[SensitiveParameter] OtpInput $input, #[SensitiveParameter] ?string $ip): string
    {
        $publication = null;
        try {
            $result = $this->operation($input, $ip, function (OtpKeys $keys, string $key, string $address, OtpDelivery $delivery) use ($input, &$publication): ?string {
                return $this->issueInTransaction($input, $keys, $key, $address, $delivery, $publication);
            });
        } catch (Throwable $error) {
            if ($publication !== null) {
                $this->discard($publication['delivery'], $publication['id']);
            }
            throw $error;
        }
        if ($publication !== null && $publication['previous'] !== null) {
            // The previous ID is superseded only once the transaction succeeds.
            $this->discard($publication['delivery'], $publication['previous']);
        }

        return $result ?? throw AuthProblem::unavailable();
    }

    private function issueInTransaction(#[SensitiveParameter] OtpInput $input, OtpKeys $keys, string $key,
        string $address, OtpDelivery $delivery, ?array &$publication): ?string
    {
        $slot = $this->slot($input->channel, $key);
        if ($input->challengeId !== null && $input->challengeId !== $slot?->challenge_id) {
            throw AuthProblem::otp();
        }
        if ($slot !== null) {
            $wait = $input->challengeId === null && $slot->active ? $slot->expiry_wait : $slot->resend_wait;
            if ($wait > 0) {
                throw AuthProblem::limited($wait);
            }
        } elseif ($this->db->table('mallverse.otp_challenges')->count() >= self::SLOT_LIMIT) {
            throw AuthProblem::unavailable();
        }

        $this->quota->send($key, $address);
        $id = (string) Str::uuid();
        $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        $digest = $keys->digest($input->channel, $key, $id, $code);
        $expires = $this->db->scalar(<<<'SQL'
                INSERT INTO mallverse.otp_challenges
                    (channel, identity_key, purpose, challenge_id, code_digest, key_version,
                     issued_at, expires_at, resend_after, remaining_attempts)
                VALUES (?, decode(?, 'hex'), 'authenticate', ?, decode(?, 'hex'), ?, statement_timestamp(),
                        statement_timestamp() + interval '5 minutes', statement_timestamp() + interval '30 seconds', 5)
                ON CONFLICT (channel, identity_key, purpose) DO UPDATE SET
                    challenge_id = EXCLUDED.challenge_id, code_digest = EXCLUDED.code_digest,
                    key_version = EXCLUDED.key_version, issued_at = EXCLUDED.issued_at,
                    expires_at = EXCLUDED.expires_at, resend_after = EXCLUDED.resend_after,
                    remaining_attempts = 5, consumed_at = NULL, invalidated_at = NULL
                RETURNING floor(extract(epoch FROM expires_at))::bigint
                SQL, [$input->channel, $key, $id, $digest, $keys->version], false);
        $publication = ['delivery' => $delivery, 'id' => $id, 'previous' => $slot?->challenge_id];
        try {
            $delivery->deliver($id, $input->channel, $input->identity, $code, (int) $expires);
        } catch (Throwable) {
            $this->discard($delivery, $id);
            $this->db->update('UPDATE mallverse.otp_challenges SET invalidated_at = clock_timestamp()
                    WHERE challenge_id = ? AND consumed_at IS NULL AND invalidated_at IS NULL', [$id]);

            return null;
        }

        return $id;
    }

    private function discard(OtpDelivery $delivery, string $id): void
    {
        try {
            $delivery->discard($id);
        } catch (Throwable) {
            // Cleanup failure cannot change a committed result. The spool still expires the message.
        }
    }

    public function verify(#[SensitiveParameter] OtpInput $input, #[SensitiveParameter] ?string $ip,
        #[SensitiveParameter] ?string $presented, int $seconds): array
    {
        $result = $this->operation($input, $ip, function (OtpKeys $keys, string $key) use ($input, $presented, $seconds): ?array {
            $this->quota->checkFailures($key);
            $slot = $this->slot($input->channel, $key);
            $account = null;
            if ($slot !== null && $slot->active && $slot->challenge_id === $input->challengeId) {
                if ($keys->check($input->channel, $key, $slot->challenge_id, $input->code, $slot->key_version, $slot->digest)) {
                    if ($this->consume($slot->challenge_id)) {
                        $account = $this->eligible($input);
                    }
                } else {
                    $this->db->update(<<<'SQL'
                        UPDATE mallverse.otp_challenges
                        SET remaining_attempts = remaining_attempts - 1,
                            invalidated_at = CASE WHEN remaining_attempts = 1 THEN statement_timestamp() END
                        WHERE challenge_id = ? AND expires_at > statement_timestamp()
                        SQL, [$slot->challenge_id]);
                }
            }

            if ($account === null) {
                $this->quota->fail($key);

                return null; // Commit the attempt or consumption before reporting the generic failure.
            }

            $identity = CustomerSessions::identity($account->id, $account->email, $account->phone_e164);

            return [$identity + ['masked_phone' => null], $this->sessions->start($account->id, $presented, $seconds)];
        }, chargeSubmission: true);

        return $result ?? throw AuthProblem::otp();
    }

    private function operation(#[SensitiveParameter] OtpInput $input, #[SensitiveParameter] ?string $ip, Closure $work,
        bool $chargeSubmission = false): mixed
    {
        try {
            $delivery = match (config('otp.delivery')) {
                'spool' => LocalOtpSpool::configured(),
                'fake' => app()->environment('testing') ? app(OtpDelivery::class) : throw AuthProblem::unavailable(),
                default => throw AuthProblem::unavailable(),
            };
            $keys = OtpKeys::configured();
            $address = AuthLimiter::canonicalAddress($ip);
            if ($address === 'invalid') {
                throw AuthProblem::unavailable();
            }
            $key = $keys->identity($input);
            $address = $keys->address($address);
            if ($chargeSubmission) {
                $this->quota->submit($address);
            }

            return $this->db->transaction(function () use ($work, $keys, $key, $address, $delivery): mixed {
                // Serialize admission and verification against the same database, including new slots with no row to lock.
                if (! $this->db->scalar('SELECT pg_try_advisory_xact_lock(130403, 804)')) {
                    throw AuthProblem::limited(1);
                }
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");

                return $work($keys, $key, $address, $delivery);
            });
        } catch (AuthProblem $problem) {
            throw $problem;
        } catch (Throwable) {
            throw AuthProblem::unavailable();
        }
    }

    private function slot(string $channel, string $key): ?object
    {
        return $this->db->selectOne(<<<'SQL'
            SELECT challenge_id, encode(code_digest, 'hex') AS digest, key_version,
                   remaining_attempts > 0 AND consumed_at IS NULL AND invalidated_at IS NULL
                       AND expires_at > statement_timestamp() AS active,
                   greatest(0, ceil(extract(epoch FROM (expires_at - statement_timestamp()))))::int AS expiry_wait,
                   greatest(0, ceil(extract(epoch FROM (resend_after - statement_timestamp()))))::int AS resend_wait
            FROM mallverse.otp_challenges
            WHERE channel = ? AND identity_key = decode(?, 'hex') AND purpose = 'authenticate'
            FOR UPDATE
            SQL, [$channel, $key], false);
    }

    private function consume(string $id): bool
    {
        return $this->db->update(<<<'SQL'
            UPDATE mallverse.otp_challenges SET consumed_at = statement_timestamp()
            WHERE challenge_id = ? AND consumed_at IS NULL AND invalidated_at IS NULL
                AND remaining_attempts > 0 AND expires_at > statement_timestamp()
            SQL, [$id]) === 1;
    }

    private function eligible(#[SensitiveParameter] OtpInput $input): ?object
    {
        $email = $input->channel === 'email';
        $column = $email ? 'email' : 'phone_e164';
        $verified = $email ? 'email_verified_at' : 'phone_verified_at';
        $account = $this->db->table('mallverse.customers')->useWritePdo()
            ->where($column, $input->identity)->first(['id', 'email', 'phone_e164', 'disabled', $verified]);
        if ($account !== null) {
            return ! $account->disabled && $account->{$verified} !== null ? $account : null;
        }

        // The unique constraint settles a racing password registration without elevating the winner's account.
        return $this->db->selectOne(
            "INSERT INTO mallverse.customers (id, $column, $verified)
             VALUES (?, ?, statement_timestamp()) ON CONFLICT ($column) DO NOTHING RETURNING id, email, phone_e164",
            [(string) Str::uuid(), $input->identity], false,
        );
    }
}
