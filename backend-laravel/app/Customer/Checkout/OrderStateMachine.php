<?php

namespace App\Customer\Checkout;

final class OrderStateMachine
{
    public const ORDER_STATUSES = ['awaiting_payment', 'confirmed', 'cancelled', 'expired', 'completed'];

    public const PAYMENT_STATUSES = ['due_on_delivery', 'unpaid', 'pending', 'paid', 'failed', 'cancelled', 'expired'];

    public const FULFILLMENT_STATUSES = ['unfulfilled', 'processing', 'shipped', 'delivered', 'cancelled'];

    public static function isValidCombination(
        string $orderStatus,
        string $paymentStatus,
        string $fulfillmentStatus,
        string $paymentMethod,
    ): bool {
        return match ($orderStatus) {
            'awaiting_payment' => $paymentMethod !== 'cod'
                && in_array($paymentStatus, ['unpaid', 'pending'], true)
                && $fulfillmentStatus === 'unfulfilled',
            'confirmed' => (
                ($paymentMethod === 'cod' && $paymentStatus === 'due_on_delivery')
                || $paymentStatus === 'paid'
            ) && in_array($fulfillmentStatus, ['unfulfilled', 'processing', 'shipped', 'delivered'], true),
            'cancelled' => (
                ($paymentMethod === 'cod' && $paymentStatus === 'cancelled')
                || ($paymentMethod !== 'cod' && in_array($paymentStatus, ['cancelled', 'failed'], true))
            ) && $fulfillmentStatus === 'cancelled',
            'expired' => $paymentMethod !== 'cod'
                && in_array($paymentStatus, ['expired', 'failed'], true)
                && $fulfillmentStatus === 'cancelled',
            'completed' => $paymentStatus === 'paid' && $fulfillmentStatus === 'delivered',
            default => false,
        };
    }

    public static function canCustomerCancel(
        string $orderStatus,
        string $paymentStatus,
        string $fulfillmentStatus,
        string $paymentMethod,
    ): bool {
        if ($orderStatus === 'awaiting_payment'
            && in_array($paymentStatus, ['unpaid', 'pending'], true)
            && $fulfillmentStatus === 'unfulfilled') {
            return true;
        }

        return $paymentMethod === 'cod'
            && $orderStatus === 'confirmed'
            && $paymentStatus === 'due_on_delivery'
            && in_array($fulfillmentStatus, ['unfulfilled', 'processing'], true);
    }

    /** @return list<string> */
    public static function allowedFulfillmentTransitions(string $from): array
    {
        return match ($from) {
            'unfulfilled' => ['processing'],
            'processing' => ['shipped'],
            'shipped' => ['delivered'],
            default => [],
        };
    }
}
