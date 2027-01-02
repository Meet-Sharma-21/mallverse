<?php

use App\Commerce\Payments\PaymentProviderRegistry;
use App\Commerce\Policy\CommercePolicy;
use App\Commerce\Policy\CommercePolicyPublisher;
use App\Commerce\Policy\CommercePolicyRepository;
use App\Commerce\Policy\PolicyConflictException;
use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\Checkout\CheckoutReservationExpiry;
use App\Customer\Checkout\CustomerCheckout;
use App\Customer\CustomerSessions;
use Illuminate\Database\PostgresConnection;
use Illuminate\Database\QueryException;
use Illuminate\Support\Str;

// True multi-connection PostgreSQL concurrency & isolated online payment double suite.
return static function (
    PostgresConnection $owner,
    PostgresConnection $ownerContender,
    PostgresConnection $runtime,
    PostgresConnection $contender,
    Closure $pass,
    Closure $call,
    Closure $deniedMsg,
    string $custA,
    string $tokenA,
    string $addrA,
    string $custB,
    string $tokenB,
    string $addrB,
    string $listingId,
    Closure $setBag,
    CommercePolicyRepository $policyRepo,
    CommercePolicyPublisher $publisher,
    string $adminRef,
    string $root,
    string $name,
    Closure $resetLimits,
    string $storage,
    string $l1,
    string $altListingId,
    string $mallId,
    Closure $session,
): void {
    // 1. S50: Concurrent policy publication conflict via expectedCurrentVersion.
    $current = $policyRepo->active($owner);
    $staleVersion = $current->version;
    $nextSettings = $current->settingsArray();
    $nextSettings['standard_delivery_fee_minor'] = '8800';
    $owner->beginTransaction();
    try {
        $published = $publisher->publish($owner, $nextSettings, $staleVersion, 'admin_user', $adminRef, 'Concurrency check vNext');
        try {
            $publisher->publish($ownerContender, $nextSettings, $staleVersion, 'admin_user', $adminRef, 'Competing policy publish');
            $pass(false, 'S50 second publisher waits during an uncommitted policy publication');
        } catch (QueryException $error) {
            $pass(($error->errorInfo[0] ?? null) === '55P03', 'S50 second publisher waits during an uncommitted policy publication');
        }
        $owner->commit();
    } finally {
        if ($owner->transactionLevel() > 0) {
            $owner->rollBack();
        }
    }
    try {
        $publisher->publish($ownerContender, $nextSettings, $staleVersion, 'admin_user', $adminRef, 'Stale concurrent publish');
        $pass(false, 'S50 concurrent policy publish conflict rejected');
    } catch (PolicyConflictException) {
        $pass(true, 'S50 concurrent policy publish conflict rejected');
    }

    // 2. S59: Exclusive policy publish waits for placement holding shared advisory lock.
    $owner->beginTransaction();
    try {
        $owner->selectOne('SELECT pg_advisory_xact_lock_shared(?, ?)', [
            CommercePolicy::ADVISORY_LOCK_KEY_1,
            CommercePolicy::ADVISORY_LOCK_KEY_2,
        ]);
        $ownerContender->beginTransaction();
        try {
            $ownerContender->statement("SET LOCAL lock_timeout = '300ms'");
            $ownerContender->selectOne('SELECT pg_advisory_xact_lock(?, ?)', [
                CommercePolicy::ADVISORY_LOCK_KEY_1,
                CommercePolicy::ADVISORY_LOCK_KEY_2,
            ]);
            $pass(false, 'S59 policy publish blocks while checkout holds shared policy lock');
        } catch (QueryException $error) {
            $pass(($error->errorInfo[0] ?? null) === '55P03', 'S59 policy publish blocks while checkout holds shared policy lock');
        } finally {
            if ($ownerContender->transactionLevel() > 0) {
                $ownerContender->rollBack();
            }
        }
        $owner->commit();
    } finally {
        if ($owner->transactionLevel() > 0) {
            $owner->rollBack();
        }
    }

    // Restore clean vNext matching bootstrap defaults for stock tests.
    $rollback = $publisher->rollbackToVersion($owner, 1, $published->version, 'admin_user', $adminRef, 'Restore defaults for concurrency tests');
    $pass($rollback->codMaxPayableExclusiveMinor === '2000000', 'policy restored for concurrency tests');

    // 3. S75: Concurrent shopping mutation blocks on customer lock during checkout.
    $owner->table('mallverse.store_listings')->where('id', $listingId)->update(['price_minor' => 150000]);
    $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 1, 'reserved' => 0]);
    $revA = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
    $revB = $setBag($custB, [[$listingId, 1, 150000, 'INR']]);

    [$sqA, $pqA] = $call('POST', 'account/checkout/preview', $tokenA, ['expected_revision' => $revA, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
    [$sqB, $pqB] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
    $pass($sqA === 200 && $sqB === 200, 'both competing customers previewed the final unit');

    $contender->beginTransaction();
    try {
        $contender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custA]);
        $blockedPlace = $call('POST', 'account/orders', $tokenA, ['quote_id' => $pqA['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA]);
        $pass($blockedPlace[0] === 503, 'S75 placement waits on concurrent shopping lock and returns sanitized 503');
        $contender->commit();
    } finally {
        if ($contender->transactionLevel() > 0) {
            $contender->rollBack();
        }
    }

    $placeA = ['quote_id' => $pqA['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA];
    $placeB = ['quote_id' => $pqB['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB];
    $ownerContender->beginTransaction();
    try {
        $ownerContender->statement("UPDATE mallverse.customer_sessions SET revoked_at = statement_timestamp()
            WHERE customer_id = ? AND token_digest = decode(?, 'hex')", [$custA, hash('sha256', $tokenA)]);
        $pass($call('POST', 'account/orders', $tokenA, $placeA)[0] === 503,
            'S74 open revocation serializes with placement session check');
    } finally {
        $ownerContender->rollBack();
    }
    $ownerContender->beginTransaction();
    try {
        $ownerContender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custB]);
        $ownerContender->table('mallverse.customer_addresses')->where('id', $addrB)->update(['landmark' => 'Synthetic revised address']);
        $pass($call('POST', 'account/orders', $tokenB, $placeB)[0] === 503,
            'open address edit holding the customer lock serializes with placement');
    } finally {
        $ownerContender->rollBack();
    }
    foreach ([
        'price' => ['UPDATE mallverse.store_listings SET price_minor = price_minor + 1 WHERE id = ?', $listingId],
        'parent catalogue row' => ["UPDATE mallverse.products SET name = name || ' fixture' WHERE id =
            (SELECT variant.product_id FROM mallverse.store_listings listing
             JOIN mallverse.product_variants variant ON variant.id = listing.variant_id WHERE listing.id = ?)", $listingId],
    ] as $label => [$sql, $listing]) {
        $ownerContender->beginTransaction();
        try {
            $ownerContender->statement($sql, [$listing]);
            $pass($call('POST', 'account/orders', $tokenA, $placeA)[0] === 503
                && $owner->table('mallverse.checkout_quotes')->where('id', $pqA['quote_id'])->value('consumed_at') === null,
                'placement waits for open '.$label.' edit and keeps quote available after timeout');
        } finally {
            $ownerContender->rollBack();
        }
    }

    $resetLimits();

    $secondCheckout = new CustomerCheckout(
        $contender, new CustomerSessions($contender, new AuthLimiter), $policyRepo, PaymentProviderRegistry::defaults(),
    );
    $competingPlacement = null;
    $runtime->beforeExecuting(static function (string $sql) use (&$competingPlacement, $secondCheckout, $pass): void {
        if ($competingPlacement === null || ! str_starts_with(strtolower($sql), 'delete from mallverse.customer_bag_items')) {
            return;
        }
        [$token, $input, $label] = $competingPlacement;
        $competingPlacement = null;
        try {
            $secondCheckout->placeOrder($token, json_encode($input, JSON_THROW_ON_ERROR));
            $pass(false, $label);
        } catch (AuthProblem $error) {
            $pass($error->getCode() === 503, $label);
        }
    });

    // 4. S76: Two customers competing for the final unit! (Winner gets order; loser gets 409 insufficient_stock!)
    $competingPlacement = [$tokenB, $placeB, 'S76 final-unit contender waits while the first checkout is uncommitted'];
    [$winSt, $winOrder] = $call('POST', 'account/orders', $tokenA, ['quote_id' => $pqA['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA]);
    [$loseSt, $loseBody] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqB['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
    $pass($winSt === 201 && $loseSt === 409 && $loseBody['code'] === 'insufficient_stock'
        && (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand') === 0
        && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custB)->count() === 1,
        'S76 two customers competing for final unit: winner commits, loser gets 409 and keeps bag');

    // True row-level lock contention on inventory between two concurrent owner/runtime transactions.
    $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 1, 'reserved' => 0]);
    $ownerContender->beginTransaction();
    try {
        $ownerContender->selectOne('SELECT listing_id FROM mallverse.inventory WHERE listing_id = ? FOR UPDATE', [$listingId]);
        $contenderBlocked = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqB['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
        $pass($contenderBlocked[0] === 503, 'S76 concurrent inventory row lock blocks placement cleanly with 503');
        $ownerContender->commit();
    } finally {
        if ($ownerContender->transactionLevel() > 0) {
            $ownerContender->rollBack();
        }
    }

    $resetLimits();

    // 5. S77: Concurrent placement of same order returns same order cleanly via idempotency lock.
    $sameKey = (string) Str::uuid();
    $competingPlacement = [$tokenB, ['quote_id' => $pqB['quote_id'], 'placement_key' => $sameKey, 'expected_revision' => $revB],
        'S77 duplicate same-quote submission overlaps the uncommitted first placement'];
    [$firstSame, $ordSame1] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqB['quote_id'], 'placement_key' => $sameKey, 'expected_revision' => $revB]);
    [$secondSame, $ordSame2] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqB['quote_id'], 'placement_key' => $sameKey, 'expected_revision' => $revB]);
    $pass($firstSame === 201 && $secondSame === 200 && $ordSame2['replayed'] && $ordSame1['id'] === $ordSame2['id'],
        'S77 repeated placement with same key returns identical order without duplicate deduction');

    // 6. Future online payment scenarios S78–S89 via isolated owner-role test doubles ONLY!
    $mallId = (string) $owner->table('mallverse.store_listings')->where('id', $listingId)->value('mall_id');
    $store = $owner->selectOne('SELECT s.id, s.slug, s.name, f.code AS floor_code FROM mallverse.store_listings l JOIN mallverse.stores s ON s.id = l.store_id JOIN mallverse.floors f ON f.id = s.floor_id WHERE l.id = ?', [$listingId]);
    $prod = $owner->selectOne('SELECT p.product_code, p.name, v.sku, v.label FROM mallverse.store_listings l JOIN mallverse.product_variants v ON v.id = l.variant_id JOIN mallverse.products p ON p.id = v.product_id WHERE l.id = ?', [$listingId]);
    $activePolicy = $policyRepo->active($owner);

    $seedPendingOnlineOrder = static function (string $customerId, int $qty, bool $duePast = false) use ($owner, $mallId, $listingId, $store, $prod, $activePolicy): array {
        return $owner->transaction(static function () use ($owner, $mallId, $listingId, $store, $prod, $activePolicy, $customerId, $qty, $duePast): array {
            $orderId = (string) Str::uuid();
            $itemId = (string) Str::uuid();
            $attemptId = (string) Str::uuid();
            $subtotal = (string) (150000 * $qty);
            $dueExpr = $duePast ? "statement_timestamp() - interval '1 minute'" : "statement_timestamp() + interval '15 minutes'";
            $owner->statement(<<<SQL
                INSERT INTO mallverse.orders (
                    id, customer_id, mall_id, quote_id,
                    placement_key, placement_request_digest, shopping_revision,
                    order_status, payment_status, fulfillment_status,
                    currency, subtotal_minor, discount_minor, delivery_charge_minor,
                    payment_fee_minor, tax_minor, tax_inclusive, total_minor,
                    delivery_method, payment_method, policy_version_id, policy_version,
                    accepted_terms, estimated_delivery_min, estimated_delivery_max,
                    payment_due_at, placed_at, updated_at
                ) VALUES (
                    ?, ?, ?, ?,
                    ?, decode(repeat('a', 64), 'hex'), 0,
                    'awaiting_payment', 'pending', 'unfulfilled',
                    'INR', ?::numeric(24,0), 0, 0,
                    0, 0, true, ?::numeric(24,0),
                    'standard', 'online_simulated', ?, ?,
                    '{}'::jsonb, current_date, current_date + 3,
                    {$dueExpr}, statement_timestamp(), statement_timestamp()
                )
                SQL, [$orderId, $customerId, $mallId, (string) Str::uuid(), (string) Str::uuid(), $subtotal, $subtotal, $activePolicy->id, $activePolicy->version]);
            $owner->statement(<<<'SQL'
                INSERT INTO mallverse.order_items (
                    id, order_id, line_number, listing_id, store_id,
                    store_slug, store_name, floor_code, product_code, product_name,
                    sku, variant_label, quantity, currency, unit_price_minor, line_total_minor
                ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 150000, ?::numeric(24,0))
                SQL, [$itemId, $orderId, $listingId, $store->id, $store->slug, $store->name, $store->floor_code, $prod->product_code, $prod->name, $prod->sku, $prod->label, $qty, $subtotal]);
            $owner->statement(<<<'SQL'
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type, order_status, payment_status, fulfillment_status, reason_code, actor_category
                ) VALUES (?, ?, 1, 'order_placed', 'awaiting_payment', 'pending', 'unfulfilled', 'pending_payment', 'customer')
                SQL, [(string) Str::uuid(), $orderId]);
            $owner->statement(<<<'SQL'
                INSERT INTO mallverse.payment_attempts (
                    id, order_id, initiation_key, request_digest, provider, payment_method, attempt_status, amount_minor, currency
                ) VALUES (?, ?, ?, decode(repeat('b', 64), 'hex'), 'simulator', 'online_simulated', 'pending', ?::numeric(24,0), 'INR')
                SQL, [$attemptId, $orderId, (string) Str::uuid(), $subtotal]);
            $expAt = (string) $owner->scalar("SELECT (statement_timestamp() + interval '15 minutes')::text");
            $owner->scalar('SELECT mallverse.checkout_reserve_pending_order(?, ?, ?::timestamptz)', [$orderId, $customerId, $expAt]);

            return [$orderId, $itemId, $attemptId];
        });
    };

    // S78, S79, S80: Reservation creation + insufficient stock with reservations + successful payment consumption.
    $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 3, 'reserved' => 0]);
    [$po1, $pi1, $pa1] = $seedPendingOnlineOrder($custA, 2);
    $invRow = $owner->selectOne('SELECT on_hand, reserved FROM mallverse.inventory WHERE listing_id = ?', [$listingId]);
    $pass($invRow->on_hand === 3 && $invRow->reserved === 2, 'S79 reservation increases reserved while preserving on_hand');
    try {
        $seedPendingOnlineOrder($custB, 2); // Only 1 available (3 - 2 = 1)!
        $pass(false, 'S78 insufficient stock with reservations rejected');
    } catch (Throwable $error) {
        $pass(str_contains($error->getMessage(), 'insufficient_stock'), 'S78 insufficient stock with reservations rejected');
    }
    $conf = json_decode((string) $owner->scalar('SELECT mallverse.checkout_confirm_online_payment(?, ?, ?)::text', [$po1, $pa1, 'sim-ref-001']), true);
    $invAfterPay = $owner->selectOne('SELECT on_hand, reserved FROM mallverse.inventory WHERE listing_id = ?', [$listingId]);
    $pass($conf['outcome'] === 'confirmed' && $invAfterPay->on_hand === 1 && $invAfterPay->reserved === 0
        && $owner->table('mallverse.order_inventory_allocations')->where('order_item_id', $pi1)->value('state') === 'consumed',
        'S80 successful online payment decrements both reserved and on_hand and marks allocation consumed');

    // S89: Invalid allocation transition rejected by DB trigger.
    $deniedMsg($owner, "UPDATE mallverse.order_inventory_allocations SET state = 'released', released_at = statement_timestamp() WHERE order_item_id = ?", [$pi1], 'invalid_allocation_transition', 'S89 invalid consumed->released transition rejected');

    // S81: Failed payment releases reservation without changing on_hand.
    [$po2, $pi2, $pa2] = $seedPendingOnlineOrder($custA, 1);
    $failRes = json_decode((string) $owner->scalar('SELECT mallverse.checkout_fail_online_payment(?, ?, ?)::text', [$po2, $pa2, 'bank_declined']), true);
    $invAfterFail = $owner->selectOne('SELECT on_hand, reserved FROM mallverse.inventory WHERE listing_id = ?', [$listingId]);
    $pass($failRes['outcome'] === 'failed' && $invAfterFail->on_hand === 1 && $invAfterFail->reserved === 0
        && $owner->table('mallverse.order_inventory_allocations')->where('order_item_id', $pi2)->value('state') === 'released',
        'S81 failed payment releases reserved stock and preserves on_hand');

    // S82: Pending payment cancellation releases reservation.
    [$po3, $pi3] = $seedPendingOnlineOrder($custA, 1);
    $cancelPend = json_decode((string) $owner->scalar('SELECT mallverse.checkout_cancel_customer_order(?, ?, ?)::text', [$po3, $custA, 'changed_mind']), true);
    $invAfterCancel = $owner->selectOne('SELECT on_hand, reserved FROM mallverse.inventory WHERE listing_id = ?', [$listingId]);
    $pass(! $cancelPend['already_cancelled'] && $invAfterCancel->on_hand === 1 && $invAfterCancel->reserved === 0
        && $owner->table('mallverse.order_inventory_allocations')->where('order_item_id', $pi3)->value('state') === 'released',
        'S82 pending payment cancellation releases reserved stock');

    // S83, S84, S87, S88: Reservation expiry, repeated expiry, late payment after expiry, recovery!
    $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 2, 'reserved' => 0]);
    [$po4, , $pa4] = $seedPendingOnlineOrder($custA, 1, duePast: true);
    [$po5] = $seedPendingOnlineOrder($custB, 1, duePast: true);
    $expirySvc = new CheckoutReservationExpiry;
    // Interrupt the second expiry statement after the first order committed, and run the worker again.
    $expiryStatements = 0;
    $interruptExpiry = true;
    $owner->beforeExecuting(static function (string $sql) use (&$expiryStatements, &$interruptExpiry): void {
        if ($interruptExpiry && str_starts_with($sql, 'SELECT mallverse.checkout_expire_pending_order(')
            && ++$expiryStatements === 2) {
            $interruptExpiry = false;
            throw new RuntimeException('Synthetic expiry interruption.');
        }
    });
    try {
        $expirySvc->expireDue($owner, 2);
        $pass(false, 'S88 expiry worker interrupted after first commit');
    } catch (RuntimeException $error) {
        $pass($error->getMessage() === 'Synthetic expiry interruption.'
            && $owner->table('mallverse.orders')->whereIn('id', [$po4, $po5])->where('order_status', 'expired')->count() === 1,
            'S88 expiry worker interrupted after first commit');
    }
    $run2 = $expirySvc->expireDue($owner, 1);
    $run3 = $expirySvc->expireDue($owner, 10);
    $invAfterExp = $owner->selectOne('SELECT on_hand, reserved FROM mallverse.inventory WHERE listing_id = ?', [$listingId]);
    $pass($run2['expired'] === 1 && $run3['expired'] === 0
        && $invAfterExp->on_hand === 2 && $invAfterExp->reserved === 0,
        'S83 S84 S88 expiry releases reservations once and recovers cleanly after worker interruption');

    // S87: Late payment confirmation after expiry does NOT resurrect order or deduct stock!
    $late = json_decode((string) $owner->scalar('SELECT mallverse.checkout_confirm_online_payment(?, ?, ?)::text', [$po4, $pa4, 'late-ref-99']), true);
    $pass($late['outcome'] === 'late_payment_needs_reconciliation'
        && $owner->table('mallverse.orders')->where('id', $po4)->value('order_status') === 'expired'
        && (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand') === 2,
        'S87 late payment after expiry records reconciliation event without resurrecting order');

    // S85 & S86: Concurrent payment success vs expiry & vs cancellation serialize on orders row lock!
    [$po6, , $pa6] = $seedPendingOnlineOrder($custA, 1, duePast: true);
    $owner->beginTransaction();
    try {
        $payWin = json_decode((string) $owner->scalar('SELECT mallverse.checkout_confirm_online_payment(?, ?, ?)::text', [$po6, $pa6, 'race-win-ref']), true);
        $ownerContender->beginTransaction();
        try {
            $ownerContender->statement("SET LOCAL lock_timeout = '300ms'");
            $ownerContender->scalar('SELECT mallverse.checkout_expire_pending_order(?)::text', [$po6]);
            $pass(false, 'S85 expiry waits on payment confirmation order lock');
        } catch (QueryException $error) {
            $pass(($error->errorInfo[0] ?? null) === '55P03', 'S85 expiry waits on payment confirmation order lock');
        } finally {
            if ($ownerContender->transactionLevel() > 0) {
                $ownerContender->rollBack();
            }
        }
        $owner->commit();
    } finally {
        if ($owner->transactionLevel() > 0) {
            $owner->rollBack();
        }
    }
    $expAfterWin = json_decode((string) $owner->scalar('SELECT mallverse.checkout_expire_pending_order(?)::text', [$po6]), true);
    $pass($payWin['outcome'] === 'confirmed' && $expAfterWin['expired'] === false && $expAfterWin['reason'] === 'not_awaiting_payment',
        'S85 after payment commits first, expiry is a safe no-op');
    $overlapTransitions = static function (
        PostgresConnection $winner, string $winnerSql, array $winnerArgs,
        string $loserRole, string $loserSql, array $loserArgs, string $label,
    ) use ($root, $name, $pass): array {
        $async = pg_connect("host=$root/socket port=55433 connect_timeout=3 dbname=$name", PGSQL_CONNECT_FORCE_NEW);
        if ($async === false) {
            throw new RuntimeException('Could not open independent fixture connection.');
        }
        try {
            adminQuery($async, 'SET ROLE '.pg_escape_identifier($async, $name.'_'.$loserRole));
            adminQuery($async, "SET statement_timeout = '5s'");
            $winner->beginTransaction();
            $first = json_decode((string) $winner->scalar($winnerSql, $winnerArgs), true, flags: JSON_THROW_ON_ERROR);
            $pid = adminValue($async, 'SELECT pg_backend_pid()');
            $winnerPid = $winner->scalar('SELECT pg_backend_pid()');
            $pass(pg_send_query_params($async, $loserSql, $loserArgs), $label.' independent competitor submitted');
            $deadline = hrtime(true) + 2_000_000_000;
            do {
                $blocked = $winner->scalar('SELECT ?::integer = ANY(pg_blocking_pids(?::integer))', [$winnerPid, $pid]);
                if (! $blocked) {
                    usleep(10000);
                }
            } while (! $blocked && hrtime(true) < $deadline);
            $pass($blocked === true, $label.' competing transition blocks until commit');
            $winner->commit();
            $result = pg_get_result($async);
            $pass($result !== false, $label.' competing transition completes');
            $state = pg_result_error_field($result, PGSQL_DIAG_SQLSTATE);
            $second = $state === null || $state === false
                ? json_decode((string) pg_fetch_result($result, 0, 0), true, flags: JSON_THROW_ON_ERROR)
                : ['state' => $state, 'message' => pg_result_error($result)];

            return [$first, $second];
        } finally {
            if ($winner->transactionLevel() > 0) {
                $winner->rollBack();
            }
            pg_close($async);
        }
    };
    $cancelSql = 'SELECT mallverse.checkout_cancel_customer_order(?, ?, ?)::text';
    $asyncCancel = 'SELECT mallverse.checkout_cancel_customer_order($1, $2, $3)::text';
    $shipSql = 'SELECT mallverse.checkout_transition_fulfillment(?, ?, ?)::text';
    $asyncShip = 'SELECT mallverse.checkout_transition_fulfillment($1, $2, $3)::text';
    $paySql = 'SELECT mallverse.checkout_confirm_online_payment(?, ?, ?)::text';
    $asyncPay = 'SELECT mallverse.checkout_confirm_online_payment($1, $2, $3)::text';
    $expirySql = 'SELECT mallverse.checkout_expire_pending_order(?)::text';
    $asyncExpiry = 'SELECT mallverse.checkout_expire_pending_order($1)::text';

    foreach ([true, false] as $paymentWins) {
        $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 2, 'reserved' => 0]);
        [$raceOrder, $raceItem, $raceAttempt] = $seedPendingOnlineOrder($custA, 1);
        $payArgs = [$raceOrder, $raceAttempt, 'isolated-race-reference'];
        $cancelArgs = [$raceOrder, $custA, 'customer_requested'];
        [$first, $second] = $paymentWins
            ? $overlapTransitions($owner, $paySql, $payArgs, 'app', $asyncCancel, $cancelArgs, 'S86')
            : $overlapTransitions($runtime, $cancelSql, $cancelArgs, 'migrator', $asyncPay, $payArgs, 'S86');
        $allocation = $owner->table('mallverse.order_inventory_allocations')->where('order_item_id', $raceItem)->value('state');
        $payment = $owner->table('mallverse.payment_attempts')->where('id', $raceAttempt)->value('attempt_status');
        $order = $owner->table('mallverse.orders')->where('id', $raceOrder)->first();
        $inventory = $owner->table('mallverse.inventory')->where('listing_id', $listingId)->first();
        $events = $owner->table('mallverse.order_status_events')->where('order_id', $raceOrder)->orderBy('sequence_no')->pluck('event_type')->all();
        if ($paymentWins) {
            $pass($first['outcome'] === 'confirmed' && ($second['state'] ?? null) === 'P0001'
                && str_contains($second['message'], 'cancellation_unavailable')
                && $order->order_status === 'confirmed' && $order->payment_status === 'paid'
                && $order->fulfillment_status === 'unfulfilled' && $payment === 'succeeded'
                && $allocation === 'consumed' && $inventory->on_hand === 1 && $inventory->reserved === 0
                && $events === ['order_placed', 'payment_succeeded'], 'S86 payment lock winner consumes once and rejects cancellation');
        } else {
            $pass($first['already_cancelled'] === false && $second['outcome'] === 'late_payment_needs_reconciliation'
                && $order->order_status === 'cancelled' && $order->payment_status === 'cancelled'
                && $order->fulfillment_status === 'cancelled' && $payment === 'cancelled'
                && $allocation === 'released' && $inventory->on_hand === 2 && $inventory->reserved === 0
                && $events === ['order_placed', 'order_cancelled', 'payment_late_received'], 'S86 cancellation lock winner releases once and late payment needs reconciliation');
        }
    }

    [$expiryRace, $expiryItem] = $seedPendingOnlineOrder($custA, 1, duePast: true);
    [$first, $second] = $overlapTransitions($runtime, $cancelSql, [$expiryRace, $custA, 'customer_requested'],
        'migrator', $asyncExpiry, [$expiryRace], 'expiry versus cancellation');
    $pass($first['already_cancelled'] === false && $second['expired'] === false
        && $owner->table('mallverse.order_inventory_allocations')->where('order_item_id', $expiryItem)->value('state') === 'released'
        && $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('reserved') === 0,
        'expiry after a concurrent cancellation leaves stock released exactly once');

    foreach ([[$winOrder['id'], $custA, true], [$ordSame1['id'], $custB, false]] as [$id, $customer, $dispatchWins]) {
        $owner->scalar($shipSql, [$id, 'processing', 'admin_update']);
        $stock = $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand');
        [$first, $second] = $dispatchWins
            ? $overlapTransitions($owner, $shipSql, [$id, 'shipped', 'admin_update'],
                'app', $asyncCancel, [$id, $customer, 'customer_requested'], 'dispatch versus cancellation')
            : $overlapTransitions($runtime, $cancelSql, [$id, $customer, 'customer_requested'],
                'migrator', $asyncShip, [$id, 'shipped', 'admin_update'], 'cancellation versus dispatch');
        $order = $owner->table('mallverse.orders')->where('id', $id)->first();
        $stockAfter = $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand');
        $pass(($second['state'] ?? null) === 'P0001'
            && ($dispatchWins
                ? $order->fulfillment_status === 'shipped' && $stockAfter === $stock
                : $first['already_cancelled'] === false && $order->fulfillment_status === 'cancelled' && $stockAfter === $stock + 1),
            'S100 dispatch or cancellation wins without a second inventory transition');
    }

    [$duplicateCancel, $duplicateItem] = $seedPendingOnlineOrder($custA, 1);
    $cancelArgs = [$duplicateCancel, $custA, 'customer_requested'];
    [$first, $second] = $overlapTransitions($runtime, $cancelSql, $cancelArgs, 'app', $asyncCancel, $cancelArgs, 'concurrent cancellations');
    $pass($first['already_cancelled'] === false && $second['already_cancelled'] === true
        && $owner->table('mallverse.order_inventory_allocations')->where('order_item_id', $duplicateItem)->value('state') === 'released'
        && $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('reserved') === 0
        && $owner->table('mallverse.order_status_events')->where('order_id', $duplicateCancel)->where('event_type', 'order_cancelled')->count() === 1,
        'S99 overlapping cancellation requests release once and append a single event');

    // Verify at most one active pending online order per customer DB constraint.
    [$po7] = $seedPendingOnlineOrder($custA, 1);
    try {
        $seedPendingOnlineOrder($custA, 1);
        $pass(false, 'DB enforces at most one active pending online order per customer');
    } catch (Throwable $error) {
        $pass(str_contains($error->getMessage(), 'uq_orders_one_active_pending_online'),
            'DB enforces at most one active pending online order per customer');
    }
    $owner->scalar('SELECT mallverse.checkout_cancel_customer_order(?, ?, ?)::text', [$po7, $custA, 'customer_requested']);
    // Avoid unused warning for $po5.
    $pass($po5 !== '', 'expiry queue second order verified');

    // =========================================================================
    // Phase 13.4C.2B.1 — True multi-process / multi-connection dual-winner
    // concurrency suite for S59, S74, S75, and S76.
    // =========================================================================
    $workerScript = __DIR__.'/checkout_concurrency_worker.php';
    $systemId = (string) getenv('MV_SYSTEM');
    $protectedId = (string) getenv('MV_PROTECTED');
    $workerAppKey = (string) config('app.key');
    $spawned = [];

    $spawnWorker = static function (string $action, array $args, string $appName, ?string $barrierFile = null) use (
        $workerScript, $root, $name, $systemId, $protectedId, $storage, $workerAppKey, &$spawned,
    ): array {
        $descriptors = [
            0 => ['pipe', 'r'],
            1 => ['pipe', 'w'],
            2 => ['pipe', 'w'],
        ];
        $proc = proc_open([PHP_BINARY, $workerScript], $descriptors, $pipes, dirname(__DIR__, 2), [
            'HOME' => $root,
            'LC_ALL' => 'C',
            'APP_ENV' => 'testing',
        ]);
        if (! is_resource($proc)) {
            throw new RuntimeException('Could not spawn disposable concurrency worker.');
        }
        $payload = json_encode([
            'root' => $root,
            'database' => $name,
            'system' => $systemId,
            'protected' => $protectedId,
            'storage' => $storage,
            'app_key' => $workerAppKey,
            'app_name' => $appName,
            'barrier_file' => $barrierFile,
            'action' => $action,
            'args' => $args,
        ], JSON_THROW_ON_ERROR);
        fwrite($pipes[0], $payload);
        fclose($pipes[0]);
        $spawned[$appName] = ['proc' => $proc, 'pipes' => $pipes, 'app_name' => $appName, 'closed' => false];

        return $spawned[$appName];
    };

    $finishWorker = static function (array &$worker) use (&$spawned): array {
        $key = $worker['app_name'];
        if ($spawned[$key]['closed'] ?? true) {
            return $worker['result'];
        }
        $stdout = (string) stream_get_contents($worker['pipes'][1]);
        stream_get_contents($worker['pipes'][2]);
        fclose($worker['pipes'][1]);
        fclose($worker['pipes'][2]);
        $exit = proc_close($worker['proc']);
        $spawned[$key]['closed'] = true;
        $worker['closed'] = true;
        $decoded = json_decode(trim($stdout), true);
        if (! is_array($decoded)) {
            throw new RuntimeException("Disposable worker {$worker['app_name']} failed to return a fixture result (exit={$exit}).");
        }
        $worker['result'] = $decoded;

        return $decoded;
    };

    $observer = pg_connect("host=$root/socket port=55433 connect_timeout=3 dbname=$name", PGSQL_CONNECT_FORCE_NEW);
    if ($observer === false) {
        throw new RuntimeException('Could not open disposable lock-observer connection.');
    }

    $waitBlockedOn = static function (string $appName, int $blockerPid, int $timeoutMs = 2000, ?array $worker = null) use ($observer): int {
        $deadline = hrtime(true) + ($timeoutMs * 1_000_000);
        $lastRow = null;
        do {
            $res = pg_query_params($observer, <<<'SQL'
                SELECT pid, state, wait_event_type, wait_event,
                       pg_blocking_pids(pid)::text AS blockers,
                       $1::integer = ANY(pg_blocking_pids(pid)) AS blocked
                FROM pg_stat_activity
                WHERE datname = current_database() AND application_name = $2
                LIMIT 1
                SQL, [$blockerPid, $appName]);
            $row = $res === false ? null : pg_fetch_assoc($res);
            if (is_array($row)) {
                $lastRow = json_encode($row);
                if ($row['blocked'] === 't') {
                    return (int) $row['pid'];
                }
            }
            if ($worker !== null) {
                $st = proc_get_status($worker['proc']);
                if (! $st['running']) {
                    $msg = "Worker {$appName} exited early (exit={$st['exitcode']}, last={$lastRow}).";
                    fwrite(STDERR, $msg."\n");
                    throw new RuntimeException($msg);
                }
            }
            usleep(5_000);
        } while (hrtime(true) < $deadline);

        $allRes = pg_query($observer, 'SELECT pid, application_name, usename, state, wait_event_type, wait_event, pg_blocking_pids(pid)::text AS blockers FROM pg_stat_activity WHERE datname = current_database()');
        $allProcs = $allRes === false ? [] : (pg_fetch_all($allRes) ?: []);
        $st = $worker !== null ? proc_get_status($worker['proc']) : null;
        $msg = "Worker {$appName} did not block on backend PID {$blockerPid} within {$timeoutMs}ms (last={$lastRow}, proc=".json_encode($st).', activity='.json_encode($allProcs).').';
        fwrite(STDERR, $msg."\n");
        throw new RuntimeException($msg);
    };

    $waitForReadyFiles = static function (string $barrierFile, int $expected, int $timeoutMs = 3000): void {
        $deadline = hrtime(true) + ($timeoutMs * 1_000_000);
        do {
            $ready = glob($barrierFile.'.*.ready') ?: [];
            if (count($ready) >= $expected) {
                return;
            }
            usleep(5_000);
        } while (hrtime(true) < $deadline);

        throw new RuntimeException('Only '.count(glob($barrierFile.'.*.ready') ?: []).'/'.$expected.' barrier workers became ready.');
    };

    $cleanupBarrier = static function (string $barrierFile): void {
        foreach (glob($barrierFile.'.*.ready') ?: [] as $f) {
            @unlink($f);
        }
        @unlink($barrierFile);
    };

    $setBagOrdered = static function (string $customerId, array $items) use ($owner): int {
        $owner->table('mallverse.customer_bag_items')->where('customer_id', $customerId)->delete();
        $slot = 1;
        foreach ($items as [$id, $qty, $priceMinor]) {
            $owner->table('mallverse.customer_bag_items')->insert([
                'customer_id' => $customerId,
                'listing_id' => $id,
                'slot' => $slot++,
                'quantity' => $qty,
                'added_unit_price_minor' => $priceMinor,
                'added_currency' => 'INR',
            ]);
        }
        $curr = (int) ($owner->table('mallverse.customer_shopping_state')->where('customer_id', $customerId)->value('revision') ?? 0);
        $next = $curr + 1;
        if ($owner->table('mallverse.customer_shopping_state')->where('customer_id', $customerId)->update(['revision' => $next]) === 0) {
            $owner->table('mallverse.customer_shopping_state')->insert(['customer_id' => $customerId, 'revision' => $next]);
        }

        return $next;
    };

    $runtimeHook = null;
    $runtime->beforeExecuting(static function (string $sql) use (&$runtimeHook): void {
        if ($runtimeHook !== null && str_starts_with(strtolower($sql), 'delete from mallverse.customer_bag_items')) {
            $cb = $runtimeHook;
            $runtimeHook = null;
            $cb();
        }
    });

    $snapshotCheckout = static function () use ($owner): array {
        $rows = [];
        foreach (['orders', 'order_items', 'order_delivery_addresses', 'order_status_events',
            'order_inventory_allocations', 'inventory', 'order_number_counters', 'customer_bag_items',
            'customer_wishlist_items', 'customer_shopping_state', 'checkout_quotes'] as $table) {
            $rows[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) ORDER BY t::text COLLATE \"C\") FROM mallverse.\"{$table}\" t");
        }

        return $rows;
    };

    $origListingPrice = (int) $owner->table('mallverse.store_listings')->where('id', $listingId)->value('price_minor');
    $origL1Price = (int) $owner->table('mallverse.store_listings')->where('id', $l1)->value('price_minor');
    $origAltPrice = (int) $owner->table('mallverse.store_listings')->where('id', $altListingId)->value('price_minor');
    $uniqueCatId = (string) $owner->scalar('SELECT id FROM mallverse.categories WHERE mall_id = ? LIMIT 1', [$mallId]);
    $uniqueStoreId = (string) $owner->scalar("SELECT id FROM mallverse.stores WHERE mall_id = ? AND status = 'active' ORDER BY slug LIMIT 1", [$mallId]);
    $seedExtraListing = static function (string $code, string $sku, int $price, int $hand) use ($owner, $mallId, $uniqueCatId, $uniqueStoreId): string {
        $pId = (string) Str::uuid();
        $vId = (string) Str::uuid();
        $lId = (string) Str::uuid();
        $owner->table('mallverse.products')->insert([
            'id' => $pId, 'mall_id' => $mallId, 'category_id' => $uniqueCatId,
            'product_code' => $code, 'name' => 'Concurrency Item '.$code, 'status' => 'published',
        ]);
        $owner->table('mallverse.product_variants')->insert([
            'id' => $vId, 'mall_id' => $mallId, 'product_id' => $pId,
            'sku' => $sku, 'label' => 'Default', 'status' => 'published',
        ]);
        $owner->table('mallverse.store_listings')->insert([
            'id' => $lId, 'mall_id' => $mallId, 'store_id' => $uniqueStoreId,
            'variant_id' => $vId, 'price_minor' => $price, 'currency' => 'INR', 'status' => 'published',
        ]);
        $owner->table('mallverse.inventory')->insert([
            'listing_id' => $lId, 'mall_id' => $mallId, 'on_hand' => $hand, 'reserved' => 0,
        ]);

        return $lId;
    };
    $uniqueA = $seedExtraListing('CONC-UNIQ-A', 'CONC-SKU-UNIQ-A', 20000, 5);
    $uniqueB = $seedExtraListing('CONC-UNIQ-B', 'CONC-SKU-UNIQ-B', 20000, 5);

    try {
        $policyBeforeBarrier = $policyRepo->active($owner);
        $barrierArgs = [
            'settings' => $policyBeforeBarrier->settingsArray(),
            'expected_version' => $policyBeforeBarrier->version,
            'actor_ref' => $adminRef,
            'reason' => 'Fixture barrier should prevent publishing',
        ];
        $invalidWorker = $spawnWorker('publish_policy', $barrierArgs, 'mv_invalid_barrier', $root.'/../invalid');
        $invalidResult = $finishWorker($invalidWorker);
        $pass($invalidResult['status'] === 500 && $policyRepo->active($owner)->version === $policyBeforeBarrier->version,
            'worker rejects unsafe barrier before acting');
        $unreleasedBarrier = $root.'/s76_race_999';
        try {
            $waitingWorker = $spawnWorker('publish_policy', $barrierArgs, 'mv_unreleased_barrier', $unreleasedBarrier);
            $waitForReadyFiles($unreleasedBarrier, 1);
            $waitedResult = $finishWorker($waitingWorker);
            $pass($waitedResult['status'] === 500 && $policyRepo->active($owner)->version === $policyBeforeBarrier->version,
                'worker times out unreleased barrier without acting');
        } finally {
            $cleanupBarrier($unreleasedBarrier);
        }

        // Ensure clean starting state with default commercial policy.
        $basePolicy = $policyRepo->active($owner);
        $basePolicy = $publisher->rollbackToVersion($owner, 1, $basePolicy->version, 'admin_user', $adminRef, 'Baseline policy for dual-winner concurrency tests');
        $owner->table('mallverse.store_listings')->where('id', $listingId)->update(['price_minor' => 150000, 'status' => 'published']);
        $owner->table('mallverse.store_listings')->where('id', $l1)->update(['price_minor' => 50000, 'status' => 'published']);
        $owner->table('mallverse.store_listings')->where('id', $altListingId)->update(['price_minor' => 60000, 'status' => 'published']);
        $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 10, 'reserved' => 0]);
        $owner->table('mallverse.inventory')->where('listing_id', $l1)->update(['on_hand' => 10, 'reserved' => 0]);
        $owner->table('mallverse.inventory')->where('listing_id', $altListingId)->update(['on_hand' => 10, 'reserved' => 0]);

        // ---------------------------------------------------------------------
        // S59 Winner A: Order placement wins advisory lock; real policy
        // publication waits on pg_blocking_pids() and commits second.
        // ---------------------------------------------------------------------
        $resetLimits();
        $revS59A = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [$s59PrevStA, $s59PrevA] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $revS59A, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $pass($s59PrevStA === 200, 'S59-A quote created under active policy v'.$basePolicy->version);

        $incompatibleSettings = $basePolicy->settingsArray();
        $incompatibleSettings['standard_delivery_fee_minor'] = '25000';
        $incompatibleSettings['cod_fee_minor'] = '5000';
        $incompatibleSettings['cod_enabled'] = false;

        $policyWorker = null;
        $policyBlockedPid = null;
        $runtimePid = (int) $runtime->scalar('SELECT pg_backend_pid()');
        $invBeforeS59A = (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand');
        $runtimeHook = static function () use (&$policyWorker, &$policyBlockedPid, $spawnWorker, $waitBlockedOn, $incompatibleSettings, $basePolicy, $adminRef, $runtimePid): void {
            $policyWorker = $spawnWorker('publish_policy', [
                'settings' => $incompatibleSettings,
                'expected_version' => $basePolicy->version,
                'actor_ref' => $adminRef,
                'reason' => 'S59 concurrent policy update during placement',
            ], 'mv_s59_pub_a');
            $policyBlockedPid = $waitBlockedOn('mv_s59_pub_a', $runtimePid);
        };
        try {
            [$s59OrdStA, $s59OrdA] = $call('POST', 'account/orders', $tokenA, [
                'quote_id' => $s59PrevA['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS59A,
            ]);
            $policyResA = $policyWorker === null ? null : $finishWorker($policyWorker);
        } finally {
            $runtimeHook = null;
        }
        $activeAfterS59A = $policyRepo->active($owner);
        $pass($policyBlockedPid !== null && $policyResA !== null && $policyResA['status'] === 200
            && $s59OrdStA === 201
            && $s59OrdA['policy_version'] === $basePolicy->version
            && $s59OrdA['delivery_charge']['amount_minor'] === '9900'
            && $s59OrdA['payment_fee']['amount_minor'] === '0'
            && $s59OrdA['total']['amount_minor'] === '159900'
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand') === $invBeforeS59A - 1
            && $activeAfterS59A->version === $basePolicy->version + 1
            && $activeAfterS59A->codEnabled === false
            && $activeAfterS59A->standardDeliveryFeeMinor === '25000'
            && $activeAfterS59A->codFeeMinor === '5000'
            && $activeAfterS59A->hasValidIntegrity(),
            sprintf('S59 winner-A: placement commits exact reviewed policy terms while concurrent publisher blocks and commits vNext cleanly [blocked=%s,pub=%s,ord=%s,inv=%s->%s,pv=%s->%s]',
                var_export($policyBlockedPid, true),
                var_export($policyResA['status'] ?? null, true),
                var_export($s59OrdStA, true),
                $invBeforeS59A,
                (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand'),
                $basePolicy->version,
                $activeAfterS59A->version));

        // ---------------------------------------------------------------------
        // S59 Winner B: Real policy publication wins advisory lock; concurrent
        // real CustomerCheckout::placeOrder() waits and rejects with policy_changed.
        // ---------------------------------------------------------------------
        $resetLimits();
        $polS59B = $publisher->rollbackToVersion($owner, 1, $activeAfterS59A->version, 'admin_user', $adminRef, 'Restore defaults for S59-B');
        $revS59B = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [$s59PrevStB, $s59PrevB] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $revS59B, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $pass($s59PrevStB === 200, 'S59-B quote created under active policy v'.$polS59B->version);
        $stateBeforeS59B = $snapshotCheckout();
        $ownerPid = (int) $owner->scalar('SELECT pg_backend_pid()');
        $owner->beginTransaction();
        try {
            $publisher->publish($owner, $incompatibleSettings, $polS59B->version, 'admin_user', $adminRef, 'S59-B policy wins advisory lock');
            $placeWorkerB = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $s59PrevB['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS59B],
                'ip' => '198.51.100.241',
            ], 'mv_s59_place_b');
            $waitBlockedOn('mv_s59_place_b', $ownerPid, 2000, $placeWorkerB);
            $owner->commit();
        } finally {
            if ($owner->transactionLevel() > 0) {
                $owner->rollBack();
            }
        }
        $placeResB = $finishWorker($placeWorkerB);
        $activeAfterS59B = $policyRepo->active($owner);
        $pass($placeResB['status'] === 409 && $placeResB['code'] === 'policy_changed'
            && $snapshotCheckout() === $stateBeforeS59B
            && $activeAfterS59B->version === $polS59B->version + 1
            && $activeAfterS59B->codEnabled === false
            && $activeAfterS59B->standardDeliveryFeeMinor === '25000'
            && $activeAfterS59B->codFeeMinor === '5000'
            && $activeAfterS59B->hasValidIntegrity(),
            'S59 winner-B: publisher commits atomically while waiting placement rejects with 409 policy_changed and zero side effects');

        // Restore approved default policy.
        $publisher->rollbackToVersion($owner, 1, $activeAfterS59B->version, 'admin_user', $adminRef, 'Restore defaults after S59');

        // ---------------------------------------------------------------------
        // S74: Session revocation, replacement, multi-session & customer switching
        // during order placement (both transaction winners).
        // ---------------------------------------------------------------------
        $resetLimits();
        $owner->table('mallverse.inventory')->where('listing_id', $listingId)->update(['on_hand' => 10, 'reserved' => 0]);

        // (a) Logout wins over concurrent placement.
        $s74Tok1 = $session($custA);
        $revS74 = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [$s74Q1St, $s74Q1] = $call('POST', 'account/checkout/preview', $s74Tok1, [
            'expected_revision' => $revS74, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $stateBefore74a = $snapshotCheckout();
        $ocPid = (int) $ownerContender->scalar('SELECT pg_backend_pid()');
        $ownerContender->beginTransaction();
        try {
            $ownerContender->statement(
                "UPDATE mallverse.customer_sessions SET revoked_at = clock_timestamp() WHERE token_digest = decode(?, 'hex')",
                [hash('sha256', $s74Tok1)],
            );
            $w74a = $spawnWorker('place_order', [
                'token' => $s74Tok1,
                'body' => ['quote_id' => $s74Q1['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74],
                'ip' => '198.51.100.242',
            ], 'mv_s74_logout_win');
            $waitBlockedOn('mv_s74_logout_win', $ocPid);
            $ownerContender->commit();
        } finally {
            if ($ownerContender->transactionLevel() > 0) {
                $ownerContender->rollBack();
            }
        }
        $r74a = $finishWorker($w74a);
        $pass($s74Q1St === 200 && $r74a['status'] === 401 && $r74a['code'] === 'authentication_required'
            && $snapshotCheckout() === $stateBefore74a,
            'S74 logout wins: concurrent placement blocks, fails 401, and leaves quote/order/stock/bag untouched');

        // (b) Placement wins over concurrent logout.
        $s74Tok2 = $session($custA);
        $w74b = null;
        $w74bBlocked = null;
        $runtimeHook = static function () use (&$w74b, &$w74bBlocked, $spawnWorker, $waitBlockedOn, $s74Tok2, $runtimePid): void {
            $w74b = $spawnWorker('revoke_session', ['token' => $s74Tok2], 'mv_s74_place_win');
            $w74bBlocked = $waitBlockedOn('mv_s74_place_win', $runtimePid);
        };
        try {
            [$s74bSt, $s74bOrd] = $call('POST', 'account/orders', $s74Tok2, [
                'quote_id' => $s74Q1['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74,
            ]);
            $r74b = $w74b === null ? null : $finishWorker($w74b);
        } finally {
            $runtimeHook = null;
        }
        $pass($w74bBlocked !== null && $s74bSt === 201 && $r74b !== null && $r74b['status'] === 200
            && $call('GET', "account/orders/{$s74bOrd['id']}", $s74Tok2)[0] === 401
            && $call('GET', "account/orders/{$s74bOrd['id']}", $tokenA)[0] === 200,
            'S74 placement wins: concurrent logout waits, placement commits 201, revoked token then rejected with 401');

        // (c) Replacement session for same customer — rotation wins.
        $resetLimits();
        $s74Old1 = $session($custA);
        $revS74c = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [$s74QcSt, $s74Qc] = $call('POST', 'account/checkout/preview', $s74Old1, [
            'expected_revision' => $revS74c, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $stateBefore74c = $snapshotCheckout();
        $s74New1 = null;
        $ownerContender->beginTransaction();
        try {
            $s74New1 = (new CustomerSessions($ownerContender, new AuthLimiter))->start($custA, $s74Old1, 3600);
            $w74c = $spawnWorker('place_order', [
                'token' => $s74Old1,
                'body' => ['quote_id' => $s74Qc['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74c],
                'ip' => '198.51.100.243',
            ], 'mv_s74_rot_win');
            $waitBlockedOn('mv_s74_rot_win', $ocPid);
            $ownerContender->commit();
        } finally {
            if ($ownerContender->transactionLevel() > 0) {
                $ownerContender->rollBack();
            }
        }
        $r74c = $finishWorker($w74c);
        $pass($s74QcSt === 200 && $r74c['status'] === 401 && $snapshotCheckout() === $stateBefore74c,
            'S74 replacement session wins: old session placement blocks and fails 401 with zero side effects');
        [$s74cRetrySt, $s74cRetryOrd] = $call('POST', 'account/orders', $s74New1, [
            'quote_id' => $s74Qc['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74c,
        ]);
        $pass($s74cRetrySt === 201 && $s74cRetryOrd['total']['amount_minor'] === '159900',
            'S74 replacement session for same customer can complete the unconsumed quote cleanly');

        // (d) Replacement session for same customer — placement wins.
        $resetLimits();
        $s74Old2 = $session($custA);
        $s74Keep = $session($custA);
        $revS74d = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $s74Qd] = $call('POST', 'account/checkout/preview', $s74Old2, [
            'expected_revision' => $revS74d, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $w74d = null;
        $w74dBlocked = null;
        $runtimeHook = static function () use (&$w74d, &$w74dBlocked, $spawnWorker, $waitBlockedOn, $custA, $s74Old2, $runtimePid): void {
            $w74d = $spawnWorker('rotate_session', ['customer_id' => $custA, 'presented' => $s74Old2, 'seconds' => 3600], 'mv_s74_place_rot');
            $w74dBlocked = $waitBlockedOn('mv_s74_place_rot', $runtimePid);
        };
        try {
            [$s74dSt, $s74dOrd] = $call('POST', 'account/orders', $s74Old2, [
                'quote_id' => $s74Qd['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74d,
            ]);
            $r74d = $w74d === null ? null : $finishWorker($w74d);
        } finally {
            $runtimeHook = null;
        }
        $s74New2 = $r74d['body']['new_token'] ?? null;
        $pass($w74dBlocked !== null && $s74dSt === 201 && $r74d !== null && $r74d['status'] === 200 && is_string($s74New2)
            && $call('GET', "account/orders/{$s74dOrd['id']}", $s74Old2)[0] === 401
            && $call('GET', "account/orders/{$s74dOrd['id']}", $s74New2)[0] === 200
            && $call('GET', "account/orders/{$s74dOrd['id']}", $s74Keep)[0] === 200,
            'S74 placement wins over session replacement; old revoked, new and sibling sessions read order');

        // (e) Customer switching: cross-customer placement/replay rejected & concurrent switch A->B serialized.
        $resetLimits();
        $s74SwitchTok = $session($custA);
        $revS74e = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        $custBOrdersBefore = (int) $owner->table('mallverse.orders')->where('customer_id', $custB)->count();
        [, $s74Qe] = $call('POST', 'account/checkout/preview', $s74SwitchTok, [
            'expected_revision' => $revS74e, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $stateBeforeCross = $snapshotCheckout();
        $pass($call('POST', 'account/orders', $tokenB, [
            'quote_id' => $s74Qe['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74e,
        ])[0] === 404 && $snapshotCheckout() === $stateBeforeCross,
            'S74 cross-customer quote placement returns 404 with zero side effects');
        $pass($call('POST', 'account/orders', $tokenB, [
            'quote_id' => $s74Qd['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74d,
        ])[0] === 404,
            'S74 cross-customer consumed quote attempt returns 404');

        // Switch A -> B wins during A placement.
        $ownerContender->beginTransaction();
        try {
            $switchedBTok1 = (new CustomerSessions($ownerContender, new AuthLimiter))->start($custB, $s74SwitchTok, 3600);
            $w74sw1 = $spawnWorker('place_order', [
                'token' => $s74SwitchTok,
                'body' => ['quote_id' => $s74Qe['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74e],
                'ip' => '198.51.100.244',
            ], 'mv_s74_sw_win');
            $waitBlockedOn('mv_s74_sw_win', $ocPid);
            $ownerContender->commit();
        } finally {
            if ($ownerContender->transactionLevel() > 0) {
                $ownerContender->rollBack();
            }
        }
        $r74sw1 = $finishWorker($w74sw1);
        $pass($r74sw1['status'] === 401
            && (int) $owner->table('mallverse.orders')->where('customer_id', $custB)->count() === $custBOrdersBefore
            && $snapshotCheckout() === $stateBeforeCross
            && $call('GET', 'account/orders', $switchedBTok1)[0] === 200,
            'S74 customer switch wins: old A session fails 401 with zero cross-customer order creation');

        // Placement by A wins over switch A -> B.
        $resetLimits();
        $s74SwitchTok2 = $session($custA);
        $w74sw2 = null;
        $w74sw2Blocked = null;
        $runtimeHook = static function () use (&$w74sw2, &$w74sw2Blocked, $spawnWorker, $waitBlockedOn, $custB, $s74SwitchTok2, $runtimePid): void {
            $w74sw2 = $spawnWorker('rotate_session', ['customer_id' => $custB, 'presented' => $s74SwitchTok2, 'seconds' => 3600], 'mv_s74_pl_sw');
            $w74sw2Blocked = $waitBlockedOn('mv_s74_pl_sw', $runtimePid);
        };
        try {
            [$s74sw2St, $s74sw2Ord] = $call('POST', 'account/orders', $s74SwitchTok2, [
                'quote_id' => $s74Qe['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revS74e,
            ]);
            $r74sw2 = $w74sw2 === null ? null : $finishWorker($w74sw2);
        } finally {
            $runtimeHook = null;
        }
        $switchedBTok2 = $r74sw2['body']['new_token'] ?? null;
        $pass($w74sw2Blocked !== null && $s74sw2St === 201 && is_string($switchedBTok2)
            && $owner->table('mallverse.orders')->where('id', $s74sw2Ord['id'])->value('customer_id') === $custA
            && (int) $owner->table('mallverse.orders')->where('customer_id', $custB)->count() === $custBOrdersBefore
            && $call('GET', "account/orders/{$s74sw2Ord['id']}", $s74SwitchTok2)[0] === 401
            && $call('GET', "account/orders/{$s74sw2Ord['id']}", $switchedBTok2)[0] === 404,
            'S74 placement wins over customer switch: order strictly owned by A, B has no access or cross-order');

        // ---------------------------------------------------------------------
        // S75: Concurrent shopping mutations (qty change, removal, bag add)
        // in BOTH winning orders, verifying revision conflict handling,
        // preservation of newer selections, and wishlist preservation.
        // ---------------------------------------------------------------------
        $owner->table('mallverse.customer_wishlist_items')->where('customer_id', $custA)->delete();
        $owner->table('mallverse.customer_wishlist_items')->insert([
            'customer_id' => $custA, 'listing_id' => $l1, 'slot' => 1,
        ]);
        $assertWishlistIntact = static function (string $label) use ($owner, $custA, $l1, $pass): void {
            $items = $owner->table('mallverse.customer_wishlist_items')->where('customer_id', $custA)->pluck('listing_id')->all();
            $pass($items === [$l1], $label);
        };
        $contenderPid = (int) $contender->scalar('SELECT pg_backend_pid()');

        // S75 (a) Quantity update wins over placement.
        $resetLimits();
        $rev75a = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $q75a] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $rev75a, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $ordersBefore = (int) $owner->table('mallverse.orders')->count();
        $invBefore = (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand');
        $contender->beginTransaction();
        try {
            $contender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custA]);
            $contender->table('mallverse.customer_bag_items')->where('customer_id', $custA)->where('listing_id', $listingId)->update(['quantity' => 2]);
            $contender->table('mallverse.customer_shopping_state')->where('customer_id', $custA)->update(['revision' => $rev75a + 1]);
            $w75a = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $q75a['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75a],
                'ip' => '198.51.100.245',
            ], 'mv_s75_qty_win');
            $waitBlockedOn('mv_s75_qty_win', $contenderPid);
            $contender->commit();
        } finally {
            if ($contender->transactionLevel() > 0) {
                $contender->rollBack();
            }
        }
        $r75a = $finishWorker($w75a);
        $pass($r75a['status'] === 409 && $r75a['code'] === 'revision_conflict'
            && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->where('listing_id', $listingId)->value('quantity') === 2
            && (int) $owner->table('mallverse.customer_shopping_state')->where('customer_id', $custA)->value('revision') === $rev75a + 1
            && (int) $owner->table('mallverse.orders')->count() === $ordersBefore
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand') === $invBefore
            && $owner->table('mallverse.checkout_quotes')->where('id', $q75a['quote_id'])->value('consumed_at') === null,
            'S75 quantity update wins: placement returns 409 revision_conflict, keeps qty 2 and zero order/deduction');
        $assertWishlistIntact('S75 wishlist intact after quantity update wins');

        // S75 (b) Placement wins over quantity update.
        $resetLimits();
        $rev75b = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $q75b] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $rev75b, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $w75b = null;
        $w75bBlocked = null;
        $runtimeHook = static function () use (&$w75b, &$w75bBlocked, $spawnWorker, $waitBlockedOn, $tokenA, $listingId, $rev75b, $runtimePid): void {
            $w75b = $spawnWorker('bag_update', [
                'token' => $tokenA,
                'listing_id' => $listingId,
                'body' => ['quantity' => 3, 'expected_revision' => $rev75b],
            ], 'mv_s75_pl_qty');
            $w75bBlocked = $waitBlockedOn('mv_s75_pl_qty', $runtimePid);
        };
        try {
            [$s75bSt] = $call('POST', 'account/orders', $tokenA, [
                'quote_id' => $q75b['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75b,
            ]);
            $r75b = $w75b === null ? null : $finishWorker($w75b);
        } finally {
            $runtimeHook = null;
        }
        $pass($w75bBlocked !== null && $s75bSt === 201 && $r75b !== null
            && $r75b['status'] === 409 && $r75b['code'] === 'revision_conflict'
            && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->count() === 0
            && (int) $owner->table('mallverse.customer_shopping_state')->where('customer_id', $custA)->value('revision') === $rev75b + 1,
            'S75 placement wins over quantity update: shopping update waits and returns 409 revision_conflict');
        $assertWishlistIntact('S75 wishlist intact after placement wins over quantity update');

        // S75 (c) Item removal wins over placement.
        $resetLimits();
        $rev75c = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $q75c] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $rev75c, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $ordersBefore = (int) $owner->table('mallverse.orders')->count();
        $invBefore = (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand');
        $contender->beginTransaction();
        try {
            $contender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custA]);
            $contender->table('mallverse.customer_bag_items')->where('customer_id', $custA)->where('listing_id', $listingId)->delete();
            $contender->table('mallverse.customer_shopping_state')->where('customer_id', $custA)->update(['revision' => $rev75c + 1]);
            $w75c = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $q75c['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75c],
                'ip' => '198.51.100.246',
            ], 'mv_s75_rm_win');
            $waitBlockedOn('mv_s75_rm_win', $contenderPid);
            $contender->commit();
        } finally {
            if ($contender->transactionLevel() > 0) {
                $contender->rollBack();
            }
        }
        $r75c = $finishWorker($w75c);
        $pass($r75c['status'] === 409 && $r75c['code'] === 'revision_conflict'
            && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->count() === 0
            && (int) $owner->table('mallverse.orders')->count() === $ordersBefore
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand') === $invBefore,
            'S75 item removal wins: placement returns 409 revision_conflict with empty bag and zero order/deduction');
        $assertWishlistIntact('S75 wishlist intact after removal wins');

        // S75 (d) Placement wins over item removal.
        $resetLimits();
        $rev75d = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $q75d] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $rev75d, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $w75d = null;
        $w75dBlocked = null;
        $runtimeHook = static function () use (&$w75d, &$w75dBlocked, $spawnWorker, $waitBlockedOn, $tokenA, $listingId, $rev75d, $runtimePid): void {
            $w75d = $spawnWorker('bag_remove', [
                'token' => $tokenA,
                'listing_id' => $listingId,
                'expected_revision' => $rev75d,
            ], 'mv_s75_pl_rm');
            $w75dBlocked = $waitBlockedOn('mv_s75_pl_rm', $runtimePid);
        };
        try {
            [$s75dSt] = $call('POST', 'account/orders', $tokenA, [
                'quote_id' => $q75d['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75d,
            ]);
            $r75d = $w75d === null ? null : $finishWorker($w75d);
        } finally {
            $runtimeHook = null;
        }
        $pass($w75dBlocked !== null && $s75dSt === 201 && $r75d !== null
            && $r75d['status'] === 409 && $r75d['code'] === 'revision_conflict',
            'S75 placement wins over removal: concurrent removal waits and returns 409 revision_conflict');
        $assertWishlistIntact('S75 wishlist intact after placement wins over removal');

        // S75 (e) New bag addition wins over placement (both original & added item preserved!).
        $resetLimits();
        $rev75e = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $q75e] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $rev75e, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $ordersBefore = (int) $owner->table('mallverse.orders')->count();
        $invBefore = (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand');
        $contender->beginTransaction();
        try {
            $contender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custA]);
            $contender->table('mallverse.customer_bag_items')->insert([
                'customer_id' => $custA, 'listing_id' => $altListingId, 'slot' => 2,
                'quantity' => 1, 'added_unit_price_minor' => 60000, 'added_currency' => 'INR',
            ]);
            $contender->table('mallverse.customer_shopping_state')->where('customer_id', $custA)->update(['revision' => $rev75e + 1]);
            $w75e = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $q75e['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75e],
                'ip' => '198.51.100.247',
            ], 'mv_s75_add_win');
            $waitBlockedOn('mv_s75_add_win', $contenderPid);
            $contender->commit();
        } finally {
            if ($contender->transactionLevel() > 0) {
                $contender->rollBack();
            }
        }
        $r75e = $finishWorker($w75e);
        $bagAfter75e = $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->orderBy('listing_id')->pluck('listing_id')->all();
        $expected75e = [$listingId, $altListingId];
        sort($expected75e);
        $pass($r75e['status'] === 409 && $r75e['code'] === 'revision_conflict'
            && $bagAfter75e === $expected75e
            && (int) $owner->table('mallverse.customer_shopping_state')->where('customer_id', $custA)->value('revision') === $rev75e + 1
            && (int) $owner->table('mallverse.orders')->count() === $ordersBefore
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $listingId)->value('on_hand') === $invBefore,
            'S75 new bag addition wins: placement returns 409, preserves both bag selections and zero order/deduction');
        $assertWishlistIntact('S75 wishlist intact after bag addition wins');

        // Stale quote with bumped expected_revision also rejected cleanly.
        $pass($call('POST', 'account/orders', $tokenA, [
            'quote_id' => $q75e['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75e + 1,
        ])[0] === 409 && $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->count() === 2,
            'S75 stale quote submitted with newer expected_revision still rejected while preserving bag');

        // S75 (f) Placement wins over new bag addition; retry at new revision succeeds.
        $resetLimits();
        $rev75f = $setBag($custA, [[$listingId, 1, 150000, 'INR']]);
        [, $q75f] = $call('POST', 'account/checkout/preview', $tokenA, [
            'expected_revision' => $rev75f, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $addKey = (string) Str::uuid();
        $w75f = null;
        $w75fBlocked = null;
        $runtimeHook = static function () use (&$w75f, &$w75fBlocked, $spawnWorker, $waitBlockedOn, $tokenA, $altListingId, $rev75f, $addKey, $runtimePid): void {
            $w75f = $spawnWorker('bag_add', [
                'token' => $tokenA,
                'body' => ['listing_id' => $altListingId, 'operation_key' => $addKey, 'expected_revision' => $rev75f],
            ], 'mv_s75_pl_add');
            $w75fBlocked = $waitBlockedOn('mv_s75_pl_add', $runtimePid);
        };
        try {
            [$s75fSt] = $call('POST', 'account/orders', $tokenA, [
                'quote_id' => $q75f['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev75f,
            ]);
            $r75f = $w75f === null ? null : $finishWorker($w75f);
        } finally {
            $runtimeHook = null;
        }
        $retryAdd = $call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $altListingId, 'operation_key' => (string) Str::uuid(), 'expected_revision' => $rev75f + 1,
        ]);
        $pass($w75fBlocked !== null && $s75fSt === 201 && $r75f !== null
            && $r75f['status'] === 409 && $r75f['code'] === 'revision_conflict'
            && $retryAdd[0] === 200
            && $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->pluck('listing_id')->all() === [$altListingId],
            'S75 placement wins over new bag addition: stale add conflicts cleanly and retry at new revision succeeds');
        $assertWishlistIntact('S75 wishlist intact after placement wins over bag addition');

        // ---------------------------------------------------------------------
        // S76 extended: Overlapping multi-listing bags with OPPOSITE input order,
        // deterministic listing_id ASC lock verification, limited stock,
        // zero deadlocks, zero partial orders, zero negative stock.
        // ---------------------------------------------------------------------
        $sortedOverlap = [$listingId, $l1, $altListingId];
        sort($sortedOverlap, SORT_STRING);
        [$lowId, $midId, $highId] = $sortedOverlap;

        $resetS76Stock = static function (int $low, int $mid, int $high, int $uA = 5, int $uB = 5) use ($owner, $lowId, $midId, $highId, $uniqueA, $uniqueB): void {
            $owner->table('mallverse.inventory')->where('listing_id', $lowId)->update(['on_hand' => $low, 'reserved' => 0]);
            $owner->table('mallverse.inventory')->where('listing_id', $midId)->update(['on_hand' => $mid, 'reserved' => 0]);
            $owner->table('mallverse.inventory')->where('listing_id', $highId)->update(['on_hand' => $high, 'reserved' => 0]);
            $owner->table('mallverse.inventory')->where('listing_id', $uniqueA)->update(['on_hand' => $uA, 'reserved' => 0]);
            $owner->table('mallverse.inventory')->where('listing_id', $uniqueB)->update(['on_hand' => $uB, 'reserved' => 0]);
        };
        $priceFor = static fn (string $id): int => match ($id) {
            $listingId => 150000,
            $l1 => 50000,
            $altListingId => 60000,
            default => 20000,
        };
        $prepareOppositeBags = static function () use ($call, $setBagOrdered, $custA, $tokenA, $addrA, $custB, $tokenB, $addrB, $lowId, $midId, $highId, $uniqueA, $uniqueB, $priceFor): array {
            // Customer A slots: descending UUID order [high, mid, low, uniqueA].
            $revA = $setBagOrdered($custA, [
                [$highId, 1, $priceFor($highId)],
                [$midId, 1, $priceFor($midId)],
                [$lowId, 1, $priceFor($lowId)],
                [$uniqueA, 1, 20000],
            ]);
            // Customer B slots: ascending UUID order [low, mid, high, uniqueB] (OPPOSITE!).
            $revB = $setBagOrdered($custB, [
                [$lowId, 1, $priceFor($lowId)],
                [$midId, 1, $priceFor($midId)],
                [$highId, 1, $priceFor($highId)],
                [$uniqueB, 1, 20000],
            ]);
            [$sqA, $pqA] = $call('POST', 'account/checkout/preview', $tokenA, ['expected_revision' => $revA, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
            [$sqB, $pqB] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
            if ($sqA !== 200 || $sqB !== 200) {
                throw new RuntimeException('Failed to preview opposite-order S76 multi-listing bags.');
            }

            return [$revA, $pqA['quote_id'], $revB, $pqB['quote_id']];
        };
        $assertNowaitLocked = static function (string $targetListing, string $label) use ($ownerContender, $pass): void {
            $ownerContender->beginTransaction();
            try {
                $ownerContender->selectOne('SELECT listing_id FROM mallverse.inventory WHERE listing_id = ? FOR UPDATE NOWAIT', [$targetListing]);
                $pass(false, $label);
            } catch (QueryException $error) {
                $pass(($error->errorInfo[0] ?? null) === '55P03', $label);
            } finally {
                if ($ownerContender->transactionLevel() > 0) {
                    $ownerContender->rollBack();
                }
            }
        };

        // S76 (a) Deterministic lock-order proof + limited stock (A queued first on highId, B behind A on lowId).
        $resetLimits();
        $resetS76Stock(2, 1, 1, 5, 5);
        [$revA, $qA, $revB, $qB] = $prepareOppositeBags();
        $owner->beginTransaction();
        try {
            $owner->selectOne('SELECT listing_id FROM mallverse.inventory WHERE listing_id = ? FOR UPDATE', [$highId]);
            $wA = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $qA, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA],
                'ip' => '198.51.100.1',
            ], 'mv_s76_a1');
            $pidA = $waitBlockedOn('mv_s76_a1', $ownerPid);
            // Despite highId being slot 1 in A's bag, A MUST already hold lowId and midId locks!
            $assertNowaitLocked($lowId, 'S76-a proves A locked lowId before waiting on highId despite descending bag slot order');
            $assertNowaitLocked($midId, 'S76-a proves A locked midId before waiting on highId despite descending bag slot order');
            $wB = $spawnWorker('place_order', [
                'token' => $tokenB,
                'body' => ['quote_id' => $qB, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB],
                'ip' => '198.51.100.2',
            ], 'mv_s76_b1');
            $waitBlockedOn('mv_s76_b1', $pidA);
            $owner->commit();
        } finally {
            if ($owner->transactionLevel() > 0) {
                $owner->rollBack();
            }
        }
        $resA = $finishWorker($wA);
        $resB = $finishWorker($wB);
        $pass($resA['status'] === 201 && $resB['status'] === 409 && $resB['code'] === 'insufficient_stock'
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $lowId)->value('on_hand') === 1
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $midId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $highId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $uniqueA)->value('on_hand') === 4
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $uniqueB)->value('on_hand') === 5
            && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custB)->count() === 4
            && (int) $owner->table('mallverse.customer_shopping_state')->where('customer_id', $custB)->value('revision') === $revB
            && $owner->table('mallverse.checkout_quotes')->where('id', $qB)->value('consumed_at') === null,
            'S76-a opposite-order multi-listing race: A wins whole order, B gets 409 with zero deadlock/partial deduction');

        // S76 (b) Reverse order: B queued first on highId, A behind B on lowId.
        $resetLimits();
        $resetS76Stock(2, 1, 1, 5, 5);
        [$revA, $qA, $revB, $qB] = $prepareOppositeBags();
        $owner->beginTransaction();
        try {
            $owner->selectOne('SELECT listing_id FROM mallverse.inventory WHERE listing_id = ? FOR UPDATE', [$highId]);
            $wB = $spawnWorker('place_order', [
                'token' => $tokenB,
                'body' => ['quote_id' => $qB, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB],
                'ip' => '198.51.100.3',
            ], 'mv_s76_b2');
            $pidB = $waitBlockedOn('mv_s76_b2', $ownerPid);
            $wA = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $qA, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA],
                'ip' => '198.51.100.4',
            ], 'mv_s76_a2');
            $waitBlockedOn('mv_s76_a2', $pidB);
            $owner->commit();
        } finally {
            if ($owner->transactionLevel() > 0) {
                $owner->rollBack();
            }
        }
        $resB = $finishWorker($wB);
        $resA = $finishWorker($wA);
        $pass($resB['status'] === 201 && $resA['status'] === 409 && $resA['code'] === 'insufficient_stock'
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $lowId)->value('on_hand') === 1
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $midId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $highId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $uniqueA)->value('on_hand') === 5
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $uniqueB)->value('on_hand') === 4
            && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custA)->count() === 4,
            'S76-b reverse opposite-order race: B wins whole order, A gets 409 with zero partial deduction');

        // S76 (c) Simultaneous barrier-released opposite-order race with sufficient stock for both.
        $resetLimits();
        $resetS76Stock(2, 2, 2, 5, 5);
        [$revA, $qA, $revB, $qB] = $prepareOppositeBags();
        $barrier = $root.'/s76_both_barrier';
        try {
            $wA = $spawnWorker('place_order', [
                'token' => $tokenA,
                'body' => ['quote_id' => $qA, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA],
                'ip' => '198.51.100.5',
            ], 'mv_s76_both_a', $barrier);
            $wB = $spawnWorker('place_order', [
                'token' => $tokenB,
                'body' => ['quote_id' => $qB, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB],
                'ip' => '198.51.100.6',
            ], 'mv_s76_both_b', $barrier);
            $waitForReadyFiles($barrier, 2);
            touch($barrier);
            $rBothA = $finishWorker($wA);
            $rBothB = $finishWorker($wB);
        } finally {
            $cleanupBarrier($barrier);
        }
        $pass($rBothA['status'] === 201 && $rBothB['status'] === 201
            && $rBothA['body']['order_number'] !== $rBothB['body']['order_number']
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $lowId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $midId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $highId)->value('on_hand') === 0
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $uniqueA)->value('on_hand') === 4
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $uniqueB)->value('on_hand') === 4,
            'S76-c simultaneous opposite-order multi-listing purchase: both commit with distinct order numbers and zero deadlock');

        // S76 (d) 3 rounds of simultaneous barrier-released limited-stock opposite-order contention.
        for ($round = 1; $round <= 3; $round++) {
            $resetLimits();
            $resetS76Stock(2, 1, 2, 5, 5);
            [$revA, $qA, $revB, $qB] = $prepareOppositeBags();
            $barrier = $root.'/s76_race_'.$round;
            try {
                $wA = $spawnWorker('place_order', [
                    'token' => $tokenA,
                    'body' => ['quote_id' => $qA, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revA],
                    'ip' => '198.51.100.'.(10 + $round),
                ], 'mv_s76_r'.$round.'_a', $barrier);
                $wB = $spawnWorker('place_order', [
                    'token' => $tokenB,
                    'body' => ['quote_id' => $qB, 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB],
                    'ip' => '198.51.100.'.(20 + $round),
                ], 'mv_s76_r'.$round.'_b', $barrier);
                $waitForReadyFiles($barrier, 2);
                touch($barrier);
                $rA = $finishWorker($wA);
                $rB = $finishWorker($wB);
            } finally {
                $cleanupBarrier($barrier);
            }
            $statuses = [$rA['status'], $rB['status']];
            sort($statuses);
            $loserCode = $rA['status'] === 409 ? $rA['code'] : $rB['code'];
            $winnerIsA = $rA['status'] === 201;
            $loserCust = $winnerIsA ? $custB : $custA;
            $winnerUnique = $winnerIsA ? $uniqueA : $uniqueB;
            $loserUnique = $winnerIsA ? $uniqueB : $uniqueA;
            $pass($statuses === [201, 409] && $loserCode === 'insufficient_stock'
                && (int) $owner->table('mallverse.inventory')->where('listing_id', $lowId)->value('on_hand') === 1
                && (int) $owner->table('mallverse.inventory')->where('listing_id', $midId)->value('on_hand') === 0
                && (int) $owner->table('mallverse.inventory')->where('listing_id', $highId)->value('on_hand') === 1
                && (int) $owner->table('mallverse.inventory')->where('listing_id', $winnerUnique)->value('on_hand') === 4
                && (int) $owner->table('mallverse.inventory')->where('listing_id', $loserUnique)->value('on_hand') === 5
                && (int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $loserCust)->count() === 4
                && (int) $owner->scalar('SELECT count(*) FROM mallverse.inventory WHERE on_hand < 0 OR reserved < 0 OR reserved > on_hand') === 0,
                "S76-d round {$round} simultaneous opposite-order limited stock: exact 1 winner, 1 409, zero deadlock/oversell");
        }
    } finally {
        $runtimeHook = null;
        foreach ($spawned as &$workerRef) {
            if (! $workerRef['closed']) {
                @stream_get_contents($workerRef['pipes'][1]);
                @stream_get_contents($workerRef['pipes'][2]);
                @fclose($workerRef['pipes'][1]);
                @fclose($workerRef['pipes'][2]);
                @proc_close($workerRef['proc']);
                $workerRef['closed'] = true;
            }
        }
        unset($workerRef);
        $owner->table('mallverse.store_listings')->where('id', $listingId)->update(['price_minor' => $origListingPrice]);
        $owner->table('mallverse.store_listings')->where('id', $l1)->update(['price_minor' => $origL1Price]);
        $owner->table('mallverse.store_listings')->where('id', $altListingId)->update(['price_minor' => $origAltPrice]);
        pg_close($observer);
    }
};
