<?php

use Illuminate\Database\PostgresConnection;
use Illuminate\Support\Str;

return static function (
    PostgresConnection $owner,
    PostgresConnection $runtime,
    PostgresConnection $contender,
    Closure $pass,
    Closure $call,
    Closure $denied,
    string $custA,
    string $tokenA,
    string $custB,
    string $tokenB,
    array $listings,
): void {
    $l1 = $listings[0]['id'];
    $l2 = $listings[1]['id'];
    $l3 = $listings[2]['id'];
    $l4 = $listings[3]['id'];

    // 1. Concurrent first-time merges with the same merge_id across independent connections.
    $mergeId = (string) Str::uuid();
    $initial = $call('GET', 'account/shopping', $tokenB)[1];
    $mergeBody = [
        'merge_id' => $mergeId,
        'merge_context' => $initial['merge_context'],
        'expected_revision' => $initial['revision'],
        'bag' => [['listing_id' => $l1, 'quantity' => 2]],
        'wishlist' => [$l2],
    ];
    $contender->beginTransaction();
    try {
        $contender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custB]);
        $pass($call('POST', 'account/shopping/merge', $tokenB, $mergeBody)[0] === 503,
            'concurrent merge waits on customer lock and returns sanitized 503 on lock timeout');
        $contender->commit();
    } finally {
        if ($contender->transactionLevel() > 0) {
            $contender->rollBack();
        }
    }
    [$s1, $m1] = $call('POST', 'account/shopping/merge', $tokenB, $mergeBody);
    [$s2, $m2] = $call('POST', 'account/shopping/merge', $tokenB, $mergeBody);
    $ksortRecursive = static function (mixed $value) use (&$ksortRecursive): mixed {
        if (! is_array($value)) {
            return $value;
        }
        if (! array_is_list($value)) {
            ksort($value, SORT_STRING);
        }
        foreach ($value as $k => $v) {
            $value[$k] = $ksortRecursive($v);
        }

        return $value;
    };
    $pass($s1 === 200 && ! $m1['replayed'] && $s2 === 200 && $m2['replayed']
        && $ksortRecursive($m1['receipt']) === $ksortRecursive($m2['receipt']) && $m2['summary']['bag_unit_count'] === 2,
        'replayed merge after commit returns exact original receipt without double-adding');

    // 2. Concurrent quantity update against locked row cannot overwrite newer committed state.
    $revBefore = $m1['revision'];
    $contender->beginTransaction();
    try {
        $contender->selectOne('SELECT id FROM mallverse.customers WHERE id = ? FOR NO KEY UPDATE', [$custB]);
        $contender->table('mallverse.customer_bag_items')
            ->where('customer_id', $custB)->where('listing_id', $l1)
            ->update(['quantity' => 3]);
        $contender->table('mallverse.customer_shopping_state')
            ->where('customer_id', $custB)
            ->update(['revision' => $revBefore + 1]);
        $pass($call('PATCH', "account/shopping/bag/items/{$l1}", $tokenB, [
            'quantity' => 1, 'expected_revision' => $revBefore,
        ])[0] === 503, 'concurrent bag update blocks on customer lock rather than overwriting');
        $contender->commit();
    } finally {
        if ($contender->transactionLevel() > 0) {
            $contender->rollBack();
        }
    }
    [$conflictStatus, $conflictBody] = $call('PATCH', "account/shopping/bag/items/{$l1}", $tokenB, [
        'quantity' => 1, 'expected_revision' => $revBefore,
    ]);
    $pass($conflictStatus === 409 && $conflictBody['code'] === 'revision_conflict'
        && $call('GET', 'account/shopping', $tokenB)[1]['bag'][0]['quantity'] === 3,
        'stale delayed quantity retry returns revision_conflict and preserves newer quantity');

    // 3. Consistent REPEATABLE READ snapshot across concurrent price update.
    $snapshot = $call('GET', 'account/shopping', $tokenB);
    $pass($snapshot[0] === 200 && $snapshot[1]['revision'] === $revBefore + 1
        && $snapshot[1]['summary']['subtotal_status'] === 'ready',
        'combined snapshot reads revision, bag, wishlist, prices and stock consistently');

    // 4. Concurrent item removal returns revision_conflict instead of silently succeeding.
    $currRev = $snapshot[1]['revision'];
    [$rmStatus, $rmBody] = $call('DELETE', "account/shopping/bag/items/{$l1}?expected_revision={$currRev}", $tokenB);
    $pass($rmStatus === 200 && $rmBody['bag'] === [], 'delete succeeds with current revision');
    [$rmStaleStatus, $rmStaleBody] = $call('DELETE', "account/shopping/bag/items/{$l1}?expected_revision={$currRev}", $tokenB);
    $pass($rmStaleStatus === 409 && $rmStaleBody['code'] === 'revision_conflict',
        'concurrent duplicate delete returns revision_conflict');

    // 5. Atomic wishlist-to-bag rollback on injected failure.
    $revNow = $rmBody['revision'];
    $failDelete = true;
    $runtime->beforeExecuting(static function (string $sql) use (&$failDelete): void {
        if ($failDelete && str_starts_with($sql, 'delete from "mallverse"."customer_wishlist_items"')) {
            $failDelete = false;
            throw new RuntimeException('Injected wishlist delete failure.');
        }
    });
    $moveOpKey = (string) Str::uuid();
    $pass($call('POST', "account/shopping/wishlist/items/{$l2}/move-to-bag", $tokenB, [
        'operation_key' => $moveOpKey, 'expected_revision' => $revNow,
    ])[0] === 503 && ! $failDelete, 'injected wishlist-to-bag failure returns sanitized 503');
    $afterRollback = $call('GET', 'account/shopping', $tokenB)[1];
    $pass($afterRollback['bag'] === [] && count($afterRollback['wishlist']) === 1
        && $afterRollback['revision'] === $revNow,
        'failed wishlist-to-bag rolls back bag insert, wishlist delete and revision bump');

    // Happy-path wishlist-to-bag + idempotent replay.
    [$mvOkStatus, $mvOk] = $call('POST', "account/shopping/wishlist/items/{$l2}/move-to-bag", $tokenB, [
        'operation_key' => $moveOpKey, 'expected_revision' => $revNow,
    ]);
    [$mvRepStatus, $mvRep] = $call('POST', "account/shopping/wishlist/items/{$l2}/move-to-bag", $tokenB, [
        'operation_key' => $moveOpKey, 'expected_revision' => $revNow,
    ]);
    $pass($mvOkStatus === 200 && ! $mvOk['replayed'] && count($mvOk['bag']) === 1 && $mvOk['wishlist'] === []
        && $mvRepStatus === 200 && $mvRep['replayed']
        && $ksortRecursive($mvRep['operation']['receipt']) === $ksortRecursive($mvOk['operation']['receipt'])
        && $mvRep['bag'][0]['quantity'] === 1,
        'wishlist-to-bag moves atomically and replays idempotently without double-adding');
    $wishPayload = ['listing_id' => $l2, 'expected_revision' => $mvOk['revision']];
    [$saveStatus, $saved] = $call('POST', 'account/shopping/wishlist/items', $tokenB, $wishPayload);
    $pass($saveStatus === 200 && $saved['revision'] === $mvOk['revision'] + 1
        && $call('POST', 'account/shopping/wishlist/items', $tokenB, ['listing_id' => $l2])[0] === 422,
        'wishlist add requires the revision and increments it when inserting');
    [$deleteStatus, $removed] = $call('DELETE', "account/shopping/wishlist/items/{$l2}?expected_revision={$saved['revision']}", $tokenB);
    [$staleAddStatus, $staleAdd] = $call('POST', 'account/shopping/wishlist/items', $tokenB, $wishPayload);
    $pass($deleteStatus === 200 && $staleAddStatus === 409 && $staleAdd['code'] === 'revision_conflict'
        && $call('GET', 'account/shopping', $tokenB)[1]['wishlist'] === [] && $removed['wishlist'] === [],
        'delayed wishlist add leaves the newer removal intact');

    // Verify REPEATABLE READ snapshot ignores a concurrent mid-read price mutation committed by contender.
    $origL2Price = (int) $owner->table('mallverse.store_listings')->where('id', $l2)->value('price_minor');
    $runtime->beginTransaction();
    try {
        $runtime->statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        $priceFirst = (int) $runtime->table('mallverse.store_listings')->where('id', $l2)->value('price_minor');
        $owner->table('mallverse.store_listings')->where('id', $l2)->update(['price_minor' => $origL2Price + 5000]);
        $priceSecond = (int) $runtime->table('mallverse.store_listings')->where('id', $l2)->value('price_minor');
        $runtime->commit();
        $pass($priceFirst === $origL2Price && $priceSecond === $origL2Price,
            'REPEATABLE READ READ ONLY snapshot sees consistent pricing across concurrent committed updates');
    } finally {
        if ($runtime->transactionLevel() > 0) {
            $runtime->rollBack();
        }
        $owner->table('mallverse.store_listings')->where('id', $l2)->update(['price_minor' => $origL2Price]);
    }

    // 6. Database constraints: pool separation, slot caps, quantity bounds, expiry bounds, hash length.
    $hashHex = hash('sha256', 'constraint-check');
    $denied(
        "INSERT INTO mallverse.customer_shopping_operations (customer_id,slot,operation_key,kind,request_hash,result_revision,receipt,expires_at)
         VALUES (?,?,?,'guest_merge',decode(?,'hex'),0,'{}'::jsonb,statement_timestamp()+interval '1 hour')",
        [$custA, 17, (string) Str::uuid(), $hashHex],
        '23514',
        'DB rejects guest_merge written into item-op slot pool',
    );
    $denied(
        "INSERT INTO mallverse.customer_shopping_operations (customer_id,slot,operation_key,kind,request_hash,result_revision,receipt,expires_at)
         VALUES (?,?,?,'bag_add',decode(?,'hex'),0,'{}'::jsonb,statement_timestamp()+interval '120 seconds')",
        [$custA, 1, (string) Str::uuid(), $hashHex],
        '23514',
        'DB rejects bag_add written into merge slot pool',
    );
    $denied(
        "INSERT INTO mallverse.customer_shopping_operations (customer_id,slot,operation_key,kind,request_hash,result_revision,receipt,expires_at)
         VALUES (?,?,?,'bag_add',decode(?,'hex'),0,'{}'::jsonb,statement_timestamp()+interval '3 hours')",
        [$custA, 20, (string) Str::uuid(), $hashHex],
        '23514',
        'DB rejects operation TTL exceeding 2-hour bound',
    );
    $denied(
        'INSERT INTO mallverse.customer_bag_items (customer_id,listing_id,slot,quantity,added_unit_price_minor,added_currency)
         VALUES (?,?,51,1,100,\'INR\')',
        [$custA, $l3],
        '23514',
        'DB rejects bag slot > 50',
    );
    $denied(
        'INSERT INTO mallverse.customer_bag_items (customer_id,listing_id,slot,quantity,added_unit_price_minor,added_currency)
         VALUES (?,?,49,21,100,\'INR\')',
        [$custA, $l3],
        '23514',
        'DB rejects bag quantity > 20',
    );
    $denied(
        'INSERT INTO mallverse.customer_wishlist_items (customer_id,listing_id,slot) VALUES (?,?,101)',
        [$custA, $l4],
        '23514',
        'DB rejects wishlist slot > 100',
    );

    // 7. Merge idempotency pool capacity exhaustion (16 unexpired slots -> 429 without eviction).
    $snapA = $call('GET', 'account/shopping', $tokenA)[1];
    $snapB = $call('GET', 'account/shopping', $tokenB)[1];
    $mergeA = [
        'merge_context' => $snapA['merge_context'], 'expected_revision' => $snapA['revision'],
        'bag' => [], 'wishlist' => [$l1],
    ];
    for ($i = 0; $i < 16; $i++) {
        [$ms] = $call('POST', 'account/shopping/merge', $tokenA, [
            'merge_id' => (string) Str::uuid(),
        ] + $mergeA);
        if ($ms !== 200) {
            break;
        }
    }
    // Rate limit for merge is 10/min; fill remaining slots directly as owner to isolate pool exhaustion from rate limit.
    $existingMergeSlots = $owner->table('mallverse.customer_shopping_operations')
        ->where('customer_id', $custB)->whereBetween('slot', [1, 16])->pluck('slot')->all();
    $used = array_flip(array_map('intval', $existingMergeSlots));
    for ($slot = 1; $slot <= 16; $slot++) {
        if (isset($used[$slot])) {
            continue;
        }
        $owner->statement(
            "INSERT INTO mallverse.customer_shopping_operations (customer_id,slot,operation_key,kind,request_hash,result_revision,receipt,created_at,expires_at)
             VALUES (?,?,?,'guest_merge',decode(?,'hex'),0,'{\"policy\":\"max\"}'::jsonb,statement_timestamp(),statement_timestamp()+interval '3600 seconds')",
            [$custB, $slot, (string) Str::uuid(), $hashHex],
        );
    }
    $capacityMerge = [
        'merge_id' => (string) Str::uuid(),
        'merge_context' => $snapB['merge_context'],
        'expected_revision' => $snapB['revision'],
        'bag' => [],
        'wishlist' => [$l3],
    ];
    $nearExpiry = $owner->table('mallverse.customer_shopping_operations')
        ->where('customer_id', $custB)->where('slot', 16);
    $nearExpiry->update(['expires_at' => $owner->raw("statement_timestamp() + interval '17.8 seconds'")]);
    $remaining = static fn (): int => (int) (clone $nearExpiry)->selectRaw(
        'ceil(extract(epoch FROM expires_at - statement_timestamp())) AS seconds',
    )->value('seconds');
    $beforeRetry = $remaining();
    [$capStatus, $capBody, $capHeaders] = $call('POST', 'account/shopping/merge', $tokenB, $capacityMerge);
    $retryAfter = (int) $capHeaders->get('Retry-After');
    $pass($capStatus === 429 && $capBody['code'] === 'operation_capacity'
        && $retryAfter >= $remaining() && $retryAfter <= $beforeRetry,
        'full unexpired merge ledger returns 429 operation_capacity without evicting protected receipts');
    $afterCapacity = $call('GET', 'account/shopping', $tokenB)[1];
    $pass($afterCapacity['wishlist'] === $snapB['wishlist'] && $afterCapacity['revision'] === $snapB['revision'],
        'capacity failure rolls back wishlist and shopping revision');
    $pass($owner->table('mallverse.customer_shopping_operations')
        ->where('customer_id', $custB)->where('operation_key', $mergeId)->exists(),
        'protected merge receipt remained intact during capacity exhaustion');
    $nearExpiry->update([
        'created_at' => $owner->raw("statement_timestamp() - interval '1 minute'"),
        'expires_at' => $owner->raw('statement_timestamp()'),
    ]);
    [$retryStatus, $capacityRetry] = $call('POST', 'account/shopping/merge', $tokenB, $capacityMerge);
    $pass($retryStatus === 200 && ! $capacityRetry['replayed'] && $capacityRetry['receipt']['accepted']['wishlist'] === [$l3]
        && $nearExpiry->value('operation_key') === $capacityMerge['merge_id'],
        'capacity retry reuses an expired slot and commits the requested mutation once');

    // 8. Rate limiting (merge 10/min and shopping mutation 60/min) in isolated buckets.
    $pass($call('POST', 'account/shopping/merge', $tokenA, [
        'merge_id' => (string) Str::uuid(),
    ] + $mergeA)[0] === 429, 'merge endpoint enforces dedicated 10/min per-customer rate limit');

    // Confirm shopping mutation quota is independent from merge quota (tokenA can still add wishlist item).
    $wishlistA = ['listing_id' => $l1, 'expected_revision' => $snapA['revision']];
    $pass($call('POST', 'account/shopping/wishlist/items', $tokenA, $wishlistA)[0] === 200,
        'merge rate limit exhaustion does not block ordinary shopping mutations');

    // 9. Exhaust 60/min shopping mutation bucket.
    $hitLimit = false;
    for ($i = 0; $i < 62; $i++) {
        [$rs, $rb, $rh] = $call('POST', 'account/shopping/wishlist/items', $tokenA, $wishlistA);
        if ($rs === 429) {
            $hitLimit = $rb['code'] === 'rate_limited' && (int) $rh->get('Retry-After') > 0;

            break;
        }
    }
    $pass($hitLimit, 'shopping mutations enforce dedicated 60/min per-customer rate limit');

    // Seed protected item receipts as the owner to exercise bounds independently of the limiter clock.
    $owner->statement(<<<'SQL'
        INSERT INTO mallverse.customer_shopping_operations
            (customer_id, slot, operation_key, kind, request_hash, result_revision, receipt, expires_at)
        SELECT ?, slots.slot, gen_random_uuid(), 'bag_add', decode(?, 'hex'), 0, '{}'::jsonb,
            statement_timestamp() + interval '120 seconds'
        FROM generate_series(17, 144) AS slots(slot)
        WHERE NOT EXISTS (SELECT FROM mallverse.customer_shopping_operations o
            WHERE o.customer_id = ? AND o.slot = slots.slot)
        SQL, [$custB, $hashHex, $custB]);
    $capacityAdd = [
        'listing_id' => $l2, 'operation_key' => (string) Str::uuid(), 'expected_revision' => $capacityRetry['revision'],
    ];
    [$itemCapStatus, $itemCapError] = $call('POST', 'account/shopping/bag/items', $tokenB, $capacityAdd);
    $afterItemCap = $call('GET', 'account/shopping', $tokenB)[1];
    $pass($itemCapStatus === 429 && $itemCapError['code'] === 'operation_capacity'
        && $afterItemCap['revision'] === $capacityRetry['revision'] && $afterItemCap['bag'] === $capacityRetry['bag'],
        'all 128 protected item slots cause 429 and roll back a bag increment and revision');
    [$fullReplayStatus, $fullReplay] = $call('POST', "account/shopping/wishlist/items/{$l2}/move-to-bag", $tokenB, [
        'operation_key' => $moveOpKey, 'expected_revision' => $revNow,
    ]);
    $pass($fullReplayStatus === 200 && $fullReplay['replayed'] && $fullReplay['revision'] === $capacityRetry['revision']
        && $ksortRecursive($fullReplay['operation']) === $ksortRecursive($mvOk['operation']),
        'protected item operation replays its original receipt from a full pool after later mutations');
    $itemSlot = $owner->table('mallverse.customer_shopping_operations')->where('customer_id', $custB)->where('slot', 144);
    $itemSlot->update([
        'created_at' => $owner->raw("statement_timestamp() - interval '1 minute'"),
        'expires_at' => $owner->raw('statement_timestamp()'),
    ]);
    [$itemRetryStatus, $itemRetry] = $call('POST', 'account/shopping/bag/items', $tokenB, $capacityAdd);
    $pass($itemRetryStatus === 200 && $itemRetry['operation']['receipt']['applied_quantity'] === 2
        && $itemSlot->value('operation_key') === $capacityAdd['operation_key'],
        'item retry reclaims the expired slot and increments quantity once');
    $revisionB = $itemRetry['revision'];
    $newWish = ['listing_id' => $l4, 'expected_revision' => $revisionB];
    $contender->beginTransaction();
    try {
        $contender->update("UPDATE mallverse.customer_sessions SET revoked_at=clock_timestamp()
            WHERE token_digest=decode(?, 'hex')", [hash('sha256', $tokenB)]);
        [$pendingStatus, $pendingProblem] = $call('POST', 'account/shopping/wishlist/items', $tokenB, $newWish);
        $pass($pendingStatus === 503 && $pendingProblem['code'] === 'service_not_ready',
            'shopping waits for the concurrent session revocation and fails closed on timeout');
        $contender->commit();
    } finally {
        if ($contender->transactionLevel() > 0) {
            $contender->rollBack();
        }
    }
    $pass($call('POST', 'account/shopping/wishlist/items', $tokenB, $newWish)[0] === 401
        && ! $owner->table('mallverse.customer_wishlist_items')->where('customer_id', $custB)->where('listing_id', $l4)->exists()
        && $owner->table('mallverse.customer_shopping_state')->where('customer_id', $custB)->value('revision') === $revisionB,
        'committed sign-out rejects later mutations and leaves shopping unchanged');
};
