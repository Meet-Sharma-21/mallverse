<?php

namespace App\Customer\Otp;

use App\Customer\AuthProblem;
use Illuminate\Database\Connection;

final class OtpSlotMaintenance
{
    /** For a separately authorized schema-owner maintenance runner. Never called by HTTP or scheduling. */
    public static function prune(Connection $connection, int $limit): int
    {
        if ($limit < 1 || $limit > 100) {
            throw AuthProblem::invalid();
        }

        return $connection->transaction(function () use ($connection, $limit): int {
            if (! $connection->scalar(<<<'SQL'
                SELECT session_user = current_user AND nspowner = current_user::regrole
                FROM pg_namespace WHERE nspname = 'mallverse'
                SQL) || ! $connection->scalar('SELECT pg_try_advisory_xact_lock(130403, 804)')) {
                throw AuthProblem::unavailable();
            }

            return $connection->delete(<<<'SQL'
                WITH expired AS (
                    SELECT challenge_id FROM mallverse.otp_challenges
                    WHERE expires_at <= statement_timestamp()
                    ORDER BY expires_at, challenge_id LIMIT ? FOR UPDATE SKIP LOCKED
                )
                DELETE FROM mallverse.otp_challenges AS slot USING expired
                WHERE slot.challenge_id = expired.challenge_id
                SQL, [$limit]);
        });
    }
}
