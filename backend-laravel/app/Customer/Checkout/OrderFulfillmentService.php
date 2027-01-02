<?php

namespace App\Customer\Checkout;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use InvalidArgumentException;
use RuntimeException;

/**
 * Restricted internal service for future authorized Admin Panel fulfillment workflows.
 * No customer-facing HTTP route may expose these transitions.
 */
final class OrderFulfillmentService
{
    public function transitionFulfillment(
        Connection $privilegedDb,
        string $orderId,
        string $targetFulfillment,
        string $reasonCode = 'admin_update',
    ): array {
        if (! Str::isUuid($orderId) || ! in_array($targetFulfillment, ['processing', 'shipped', 'delivered'], true)
            || preg_match('/\A[a-z0-9_]{2,64}\z/', $reasonCode) !== 1) {
            throw new InvalidArgumentException('Invalid fulfillment transition request.');
        }

        return $privilegedDb->transaction(static function () use ($privilegedDb, $orderId, $targetFulfillment, $reasonCode): array {
            $privilegedDb->statement("SET LOCAL lock_timeout = '3s'");
            $privilegedDb->statement("SET LOCAL statement_timeout = '10s'");
            self::assertRoutinePrivilege($privilegedDb, 'mallverse.checkout_transition_fulfillment(uuid, text, text)');
            $raw = $privilegedDb->scalar(
                'SELECT mallverse.checkout_transition_fulfillment(?, ?, ?)::text',
                [strtolower($orderId), $targetFulfillment, $reasonCode],
            );

            return json_decode((string) $raw, true, 16, JSON_THROW_ON_ERROR);
        });
    }

    public function collectCodPayment(
        Connection $privilegedDb,
        string $orderId,
        string $reasonCode = 'cod_collected',
    ): array {
        if (! Str::isUuid($orderId) || preg_match('/\A[a-z0-9_]{2,64}\z/', $reasonCode) !== 1) {
            throw new InvalidArgumentException('Invalid COD collection request.');
        }

        return $privilegedDb->transaction(static function () use ($privilegedDb, $orderId, $reasonCode): array {
            $privilegedDb->statement("SET LOCAL lock_timeout = '3s'");
            $privilegedDb->statement("SET LOCAL statement_timeout = '10s'");
            self::assertRoutinePrivilege($privilegedDb, 'mallverse.checkout_collect_cod_payment(uuid, text)');
            $raw = $privilegedDb->scalar(
                'SELECT mallverse.checkout_collect_cod_payment(?, ?)::text',
                [strtolower($orderId), $reasonCode],
            );

            return json_decode((string) $raw, true, 16, JSON_THROW_ON_ERROR);
        });
    }

    private static function assertRoutinePrivilege(Connection $db, string $signature): void
    {
        $allowed = (bool) $db->scalar('SELECT has_function_privilege(current_user, ?, \'EXECUTE\')', [$signature]);
        if (! $allowed) {
            throw new RuntimeException('Current database role is not authorized for order fulfillment transitions.');
        }
    }
}
