<?php

namespace App\Customer\Checkout;

use Illuminate\Database\Connection;
use InvalidArgumentException;
use RuntimeException;

/**
 * Bounded expiry processor for future authorized owner/worker execution.
 * Each order expires in its own transaction so worker interruption leaves zero partial state.
 */
final class CheckoutReservationExpiry
{
    public const MAX_BATCH_SIZE = 100;

    /** @return array{scanned: int, expired: int, skipped: int} */
    public function expireDue(Connection $privilegedDb, int $limit = 25): array
    {
        if ($limit < 1 || $limit > self::MAX_BATCH_SIZE) {
            throw new InvalidArgumentException('Expiry batch limit must be between 1 and 100.');
        }

        $allowed = (bool) $privilegedDb->scalar(
            "SELECT has_function_privilege(current_user, 'mallverse.checkout_expire_pending_order(uuid)', 'EXECUTE')"
        );
        if (! $allowed) {
            throw new RuntimeException('Current database role is not authorized to expire payment reservations.');
        }

        $candidates = $privilegedDb->select(<<<'SQL'
            SELECT id
            FROM mallverse.orders
            WHERE order_status = 'awaiting_payment'
                AND payment_due_at IS NOT NULL
                AND payment_due_at <= statement_timestamp()
            ORDER BY payment_due_at ASC, id ASC
            LIMIT ?
            SQL, [$limit]);

        $expired = 0;
        $skipped = 0;
        foreach ($candidates as $row) {
            $result = $privilegedDb->transaction(static function () use ($privilegedDb, $row): array {
                $privilegedDb->statement("SET LOCAL lock_timeout = '2s'");
                $privilegedDb->statement("SET LOCAL statement_timeout = '10s'");
                $raw = $privilegedDb->scalar(
                    'SELECT mallverse.checkout_expire_pending_order(?)::text',
                    [$row->id],
                );

                return json_decode((string) $raw, true, 16, JSON_THROW_ON_ERROR);
            });
            if (($result['expired'] ?? false) === true) {
                $expired++;
            } else {
                $skipped++;
            }
        }

        return [
            'scanned' => count($candidates),
            'expired' => $expired,
            'skipped' => $skipped,
        ];
    }

    public function pruneExpiredQuotes(Connection $privilegedDb): int
    {
        return $privilegedDb->affectingStatement(<<<'SQL'
            WITH expired AS (
                SELECT id FROM mallverse.checkout_quotes
                WHERE expires_at <= statement_timestamp()
                ORDER BY expires_at, id
                LIMIT 100
                FOR UPDATE SKIP LOCKED
            )
            DELETE FROM mallverse.checkout_quotes AS q
            USING expired
            WHERE q.id = expired.id
            SQL);
    }
}
