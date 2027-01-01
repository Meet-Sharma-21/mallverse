<?php

use App\Database\PostgresBaseline;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

// The wrapper verifies the cluster and both runtime connections before any fixture writes.
return static function (PostgresConnection $owner, PostgresConnection $runtime, PostgresConnection $contender, string $name, string $root): void {
    $checks = 0;
    $pass = static function (bool $passed, string $label) use (&$checks): void {
        if (! $passed) {
            fwrite(STDERR, "FAIL $label\n");
            throw new RuntimeException('Shopping fixture assertion failed.');
        }
        $checks++;
        echo "PASS $label\n";
    };
    $denied = static function (string $sql, array $bindings, string $state, string $label) use ($pass, $runtime): void {
        try {
            $runtime->transaction(fn () => $runtime->statement($sql, $bindings));
        } catch (PDOException $error) {
            $pass((string) $error->getCode() === $state, $label);

            return;
        }
        $pass(false, $label);
    };

    $baseline = new PostgresBaseline($owner, $name);
    $baseline->initialize();
    $baseline->adopt();
    $pass((require __DIR__.'/../../database/forward/run_otp_foundation.php')($owner), 'batch-2 OTP foundation applied');
    $pass((require __DIR__.'/../../database/forward/run_customer_account_details.php')($owner), 'batch-3 account details applied');

    $session = static function (string $id, bool $expired = false, bool $revoked = false) use ($owner, $runtime): string {
        $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $sessionId = (string) Str::uuid();
        $runtime->insert("INSERT INTO mallverse.customer_sessions (id, customer_id, token_digest, expires_at)
            VALUES (?, ?, decode(?, 'hex'), statement_timestamp() + interval '1 hour')",
            [$sessionId, $id, hash('sha256', $token)]);
        if ($expired) {
            $owner->update("UPDATE mallverse.customer_sessions SET created_at=now()-interval '2 hours',
                expires_at=now()-interval '1 hour' WHERE id=?", [$sessionId]);
        }
        if ($revoked) {
            $owner->update('UPDATE mallverse.customer_sessions SET revoked_at=statement_timestamp() WHERE id=?', [$sessionId]);
        }

        return $token;
    };

    $custA = (string) Str::uuid();
    $custB = (string) Str::uuid();
    $custCap = (string) Str::uuid();
    $hash = password_hash('Synthetic fixture only 7!', PASSWORD_ARGON2ID);
    $runtime->insert('INSERT INTO mallverse.customers (id, email, password_hash) VALUES (?,?,?), (?,?,?), (?,?,?)', [
        $custA, 'shop-a@example.com', $hash,
        $custB, 'shop-b@example.com', $hash,
        $custCap, 'shop-cap@example.com', $hash,
    ]);
    $tokenA = $session($custA);
    $tokenB = $session($custB);
    $tokenCap = $session($custCap);
    $expiredToken = $session($custA, expired: true);
    $revokedToken = $session($custA, revoked: true);
    $secondTokenA = $session($custA);

    $catalogue = array_keys(PostgresBaseline::catalogue(file_get_contents(__DIR__.'/../../database/baseline/catalogue.json')));
    $snapshotTables = static function () use ($owner, $catalogue): array {
        $rows = [];
        foreach ([...$catalogue, 'customers', 'customer_sessions', 'otp_challenges', 'customer_addresses', 'alembic_version'] as $table) {
            $rows[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) ORDER BY t::text COLLATE \"C\") FROM mallverse.$table t");
        }

        return $rows;
    };

    $storage = dirname(__DIR__, 2).'/.customer-shopping-test-'.bin2hex(random_bytes(8));
    try {
        if (! mkdir($storage, 0700) || ! mkdir($storage.'/app', 0700) || ! mkdir($storage.'/app/private', 0700)) {
            throw new RuntimeException('Could not create private disposable test storage.');
        }
        putenv('APP_ENV=testing');
        $app = require __DIR__.'/../../bootstrap/app.php';
        $app->useEnvironmentPath($root);
        $app->useStoragePath(realpath($storage));
        $kernel = $app->make(Kernel::class);
        $kernel->bootstrap();
        config([
            'app.key' => 'base64:'.base64_encode(random_bytes(32)),
            'cors.allowed_origins' => ['http://localhost:5173'],
            'customer.secure' => false,
            'logging.default' => 'null',
        ]);
        $app->instance('db.connection', $runtime);

        $call = static function (string $method, string $path, ?string $token = null, array|string|null $data = null, array $headers = []) use ($kernel): array {
            $body = is_array($data) ? json_encode($data, JSON_THROW_ON_ERROR) : ($data ?? '');
            $request = Request::create('http://127.0.0.1:8001/api/v1/'.$path, $method, [],
                $token === null ? [] : ['mallverse_session' => $token], [], $headers + [
                    'HTTP_ORIGIN' => 'http://localhost:5173',
                    'HTTP_X_MALLVERSE_CSRF' => '1',
                    'CONTENT_TYPE' => 'application/json',
                    'CONTENT_LENGTH' => (string) strlen($body),
                    'REMOTE_ADDR' => '192.0.2.21',
                ], $body);
            $response = $kernel->handle($request);

            return [$response->getStatusCode(), json_decode($response->getContent() ?: 'null', true), $response->headers];
        };

        $run = require __DIR__.'/../../database/forward/run_customer_shopping.php';
        $before = $snapshotTables();

        require __DIR__.'/../../scripts/migrate_customer_shopping.php';
        $database = dirname(__DIR__, 2).'/database';
        $fixture = $root.'/shopping-source-review';
        $files = new Filesystem;
        $pins = [
            'inventory_sql_sha256' => 'forward/shopping_checkpoint.sql.template',
            'signature_sql_sha256' => 'baseline/signature.sql.template',
        ];
        foreach ([...array_values($pins), 'forward/run_customer_shopping.php',
            'forward/shopping/2027_01_01_000002_add_customer_shopping.php'] as $relative) {
            $files->ensureDirectoryExists(dirname($fixture.'/'.$relative), 0700);
            $files->copy($database.'/'.$relative, $fixture.'/'.$relative);
        }
        $manifestPins = array_map(fn (string $file): string => hash_file('sha256', $fixture.'/'.$file), $pins);
        $sqlPath = $fixture.'/'.$pins['inventory_sql_sha256'];
        $verifiedSql = verifyShoppingMigrationSources($fixture, $manifestPins);
        $pass($verifiedSql === file_get_contents($sqlPath), 'operator verifies and returns the reviewed inventory SQL');
        $readCheckpoint = static function () use ($owner, $verifiedSql): array {
            return $owner->transaction(static function () use ($owner, $verifiedSql): array {
                $owner->statement('SET TRANSACTION READ ONLY');
                $owner->statement('SET LOCAL search_path = pg_catalog');
                $owner->statement("SET LOCAL timezone = 'UTC'");
                $owner->statement("SET LOCAL datestyle = 'ISO,YMD'");
                $owner->statement("SET LOCAL bytea_output = 'hex'");
                $state = json_decode($owner->scalar($verifiedSql), true, 32, JSON_THROW_ON_ERROR);
                $inventoryRows = $owner->select('SELECT row_to_json(t)::text AS row
                    FROM mallverse.inventory t ORDER BY row_to_json(t)::text COLLATE "C"');

                return [$state, hash('sha256', implode("\n", array_column($inventoryRows, 'row')))];
            });
        };
        [$stateBefore, $inventoryFingerprint] = $readCheckpoint();
        $pass(count($stateBefore['rows']) === 14 && count($stateBefore['ledger']) === 3
            && $stateBefore['rows']['inventory']['count'] > 0
            && $stateBefore['rows']['inventory']['digest'] === $inventoryFingerprint,
            'reviewed checkpoint SQL fingerprints all 14 tables including populated UTF-8 inventory');
        file_put_contents($sqlPath, $verifiedSql."\n-- unreviewed fixture change\n");
        $manifestPins['inventory_sql_sha256'] = hash_file('sha256', $sqlPath);
        try {
            verifyShoppingMigrationSources($fixture, $manifestPins);
            $pass(false, 'operator rejects changed inventory SQL even when checkpoint metadata agrees');
        } catch (ShoppingMigrationBlocked $error) {
            $pass(str_contains($error->getMessage(), 'SQL files have changed'),
                'operator rejects changed inventory SQL even when checkpoint metadata agrees');
        }

        // Wrong-cluster peer attestation rejected for live-named DB.
        $liveAlias = new PostgresConnection($owner->getPdo(), 'mallverse_laravel_dev');
        $peer = null;
        try {
            try {
                $run($liveAlias);
                $pass(false, 'live-named DB without peer attestation rejected');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'read-only peer attestation'),
                    'live-named DB without peer attestation rejected');
            }
            $peer = new PDO('pgsql:host='.$root.'/socket;port=55433;dbname='.$name, options: [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_STRINGIFY_FETCHES => false,
            ]);
            $peer->exec('SET default_transaction_read_only = on');
            try {
                $run($liveAlias, $peer);
                $pass(false, 'peer from wrong cluster rejected');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'Unexpected live customer shopping cluster'),
                    'peer from wrong cluster rejected');
            }
        } finally {
            $liveAlias->disconnect();
            $peer = null;
        }

        // 2. Simulated ledger failure rolls back DDL, grants and history.
        $fail = true;
        $owner->beforeExecuting(static function (string $sql) use (&$fail): void {
            if ($fail && str_starts_with($sql, 'insert into "mallverse_history"."migrations"')) {
                $fail = false;
                throw new RuntimeException('Simulated shopping ledger failure.');
            }
        });
        try {
            $run($owner);
            $pass(false, 'ledger fault triggered');
        } catch (RuntimeException $error) {
            if ($error->getMessage() !== 'Simulated shopping ledger failure.') {
                throw $error;
            }
            $pass($owner->scalar("SELECT to_regclass('mallverse.customer_bag_items')") === null
                && $owner->scalar("SELECT to_regclass('mallverse.customer_shopping_state')") === null
                && $owner->scalar("SELECT to_regclass('mallverse.customer_wishlist_items')") === null
                && $owner->scalar("SELECT to_regclass('mallverse.customer_shopping_operations')") === null
                && $owner->table(PostgresBaseline::LEDGER)->count() === 3
                && $snapshotTables() === $before,
                'simulated ledger failure rolls back all 4 tables, grants and batch-4 ledger');
        }

        $applied = $run($owner);
        $pass($applied && ! $run($owner), 'batch-4 migration applies once and replays as verified no-op');
        $pass($snapshotTables() === $before, 'existing 14 tables and rows preserved unchanged');
        [$stateAfter] = $readCheckpoint();
        $entry = array_pop($stateAfter['ledger']);
        $pass($stateAfter === $stateBefore && $entry['batch'] === 4
            && $entry['migration'] === '2027_01_01_000002_add_customer_shopping',
            'operator inventory reports exact application parity and only the expected batch-4 ledger change');

        // Schema drift detection on replay.
        $owner->beginTransaction();
        try {
            $owner->statement('DROP INDEX mallverse.ix_customer_bag_listing');
            try {
                $run($owner);
                $pass(false, 'replay rejects schema drift');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'ledger and schema disagree'),
                    'replay rejects schema drift');
            }
        } finally {
            $owner->rollBack();
        }
        $pass(! $run($owner), 'replay succeeds again after reverting drift');

        // Least-privilege database grant checks.
        $denied('UPDATE mallverse.customers SET email_verified_at=NULL WHERE false', [], '42501', 'runtime cannot alter email_verified_at');
        $denied('UPDATE mallverse.store_listings SET price_minor=1 WHERE false', [], '42501', 'runtime cannot alter catalogue prices');
        $denied('UPDATE mallverse.inventory SET on_hand=999 WHERE false', [], '42501', 'runtime cannot alter inventory');
        $denied('DELETE FROM mallverse.customer_shopping_state WHERE false', [], '42501', 'runtime cannot delete shopping state');
        $denied('DELETE FROM mallverse.customer_shopping_operations WHERE false', [], '42501', 'runtime cannot delete operation records');
        $denied('UPDATE mallverse.customer_bag_items SET customer_id=customer_id WHERE false', [], '42501', 'runtime cannot transfer bag ownership');
        $denied('UPDATE mallverse.customer_bag_items SET slot=slot WHERE false', [], '42501', 'runtime cannot change bag slot');
        $denied('UPDATE mallverse.customer_bag_items SET listing_id=listing_id WHERE false', [], '42501', 'runtime cannot swap bag listing');
        $denied('UPDATE mallverse.customer_wishlist_items SET slot=slot WHERE false', [], '42501', 'runtime cannot update wishlist rows');
        $denied("INSERT INTO mallverse_history.migrations(migration,batch) VALUES ('unauthorized',5)", [], '42501', 'runtime cannot write migration ledger');

        // Load baseline catalogue listings ordered by available stock (all >= 3).
        $listings = $owner->select(<<<'SQL'
            SELECT l.id, l.price_minor, l.currency, greatest(i.on_hand - i.reserved, 0) AS avail
            FROM mallverse.store_listings l
            JOIN mallverse.inventory i ON i.listing_id = l.id
            ORDER BY avail DESC, l.id
            SQL);
        $listings = array_map(static fn ($r) => (array) $r, $listings);
        $lHigh = $listings[0]; // avail 15
        $lMid = $listings[1];  // avail 12
        $lLow = $listings[count($listings) - 1]; // avail 3

        $invSnapshot = static fn () => $owner->scalar(
            "SELECT jsonb_agg(jsonb_build_object('id', listing_id, 'on_hand', on_hand, 'reserved', reserved) ORDER BY listing_id) FROM mallverse.inventory"
        );
        $invBefore = $invSnapshot();

        // 3. Auth, CSRF, Origin, method and framing checks.
        foreach ([null, str_repeat('Z', 43), $expiredToken, $revokedToken] as $bad) {
            [$st, $pb, $hd] = $call('GET', 'account/shopping', $bad);
            $pass($st === 401 && $pb['code'] === 'authentication_required' && $hd->get('Cache-Control') === 'no-store',
                'guest/unknown/expired/revoked rejected on GET shopping');
        }
        $pass($call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0,
        ], ['HTTP_X_MALLVERSE_CSRF' => '0'])[0] === 403, 'CSRF failure returns 403');
        $pass($call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0,
        ], ['HTTP_ORIGIN' => 'http://evil.invalid'])[0] === 403, 'untrusted Origin returns 403');
        $pass($call('DELETE', "account/shopping/bag/items/{$lHigh['id']}?expected_revision=0&extra=1", $tokenA)[0] === 422,
            'extra query parameter on DELETE rejected');
        $pass($call('DELETE', "account/shopping/bag/items/{$lHigh['id']}?expected_revision=0&expected_revision=1", $tokenA)[0] === 422,
            'duplicate expected_revision query parameter rejected');
        $pass($call('DELETE', "account/shopping/bag/items/{$lHigh['id']}", $tokenA)[0] === 422,
            'missing expected_revision on DELETE rejected');
        $pass($call('POST', 'account/shopping/bag/items', $tokenA, str_repeat('x', 8193))[0] === 413,
            'oversized body rejected with 413');

        // 4. Reject client-supplied protected fields and invalid quantities.
        foreach ([
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'price_minor' => 1],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'customer_id' => $custB],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'currency' => 'USD'],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'slot' => 1],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'quantity' => 0],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'quantity' => 21],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'quantity' => 1.5],
            ['listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0, 'quantity' => '2'],
            ['listing_id' => 'not-a-uuid', 'operation_key' => (string) Str::uuid(), 'expected_revision' => 0],
        ] as $bad) {
            $pass($call('POST', 'account/shopping/bag/items', $tokenA, $bad)[0] === 422, 'invalid/protected bag add field rejected');
        }

        // 5. Initial empty snapshot & direct add + idempotent replay + conflict + expiry.
        [$st, $empty] = $call('GET', 'account/shopping', $tokenA);
        $pass($st === 200 && $empty['revision'] === 0 && $empty['summary']['subtotal'] === null
            && $empty['summary']['subtotal_status'] === 'empty' && $empty['summary']['is_estimate'] === true
            && $empty['limits']['max_bag_items'] === 50, 'empty shopping snapshot valid');

        $addKey = (string) Str::uuid();
        [$st, $added] = $call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $lHigh['id'], 'quantity' => 2, 'operation_key' => $addKey, 'expected_revision' => 0,
        ]);
        $pass($st === 200 && ! $added['replayed'] && $added['revision'] === 1
            && $added['summary']['bag_unit_count'] === 2
            && is_string($added['bag'][0]['line_total']['amount_minor'])
            && is_string($added['summary']['subtotal']['amount_minor'])
            && $added['summary']['subtotal']['amount_minor'] === (string) ((int) $lHigh['price_minor'] * 2),
            'direct add persists item and encodes totals as exact base-10 strings');
        $publishedAsset = $added['bag'][0]['primary_media']['asset_key'];
        $offer = $owner->selectOne('SELECT l.mall_id, l.variant_id, v.product_id FROM mallverse.store_listings l
            JOIN mallverse.product_variants v ON v.id=l.variant_id WHERE l.id=?', [$lHigh['id']]);
        foreach ([
            ['asset_key' => 'models/shopping-fixture-draft.glb', 'publication_status' => 'draft'],
            ['asset_key' => '__premium-preview/fixture.glb', 'publication_status' => 'published'],
        ] as $media) {
            $owner->table('mallverse.product_media')->insert($media + [
                'id' => (string) Str::uuid(), 'mall_id' => $offer->mall_id, 'product_id' => $offer->product_id,
                'variant_id' => $offer->variant_id, 'kind' => 'model_3d', 'licence_ref' => 'fixture', 'sort_order' => 0,
            ]);
        }
        $mediaSnapshot = $call('GET', 'account/shopping', $tokenA)[1];
        $pass(is_string($publishedAsset) && $mediaSnapshot['bag'][0]['primary_media']['asset_key'] === $publishedAsset,
            'shopping snapshot retains approved media and filters draft and private asset paths');

        [$stR, $replayed] = $call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $lHigh['id'], 'quantity' => 2, 'operation_key' => $addKey, 'expected_revision' => 0,
        ]);
        $pass($stR === 200 && $replayed['replayed'] && $replayed['bag'][0]['quantity'] === 2
            && $replayed['revision'] === 1, 'replaying bag_add key returns original receipt without double-incrementing');

        $pass($call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $lHigh['id'], 'quantity' => 3, 'operation_key' => $addKey, 'expected_revision' => 0,
        ])[0] === 409, 'reusing operation_key with different payload returns 409 idempotency_conflict');

        // Expired operation key returns 409 operation_expired.
        $owner->table('mallverse.customer_shopping_operations')
            ->where('customer_id', $custA)->where('operation_key', $addKey)
            ->update([
                'created_at' => $owner->raw("statement_timestamp() - interval '10 minutes'"),
                'expires_at' => $owner->raw("statement_timestamp() - interval '5 minutes'"),
            ]);
        [$expSt, $expBody] = $call('POST', 'account/shopping/bag/items', $tokenA, [
            'listing_id' => $lHigh['id'], 'quantity' => 2, 'operation_key' => $addKey, 'expected_revision' => 0,
        ]);
        $pass($expSt === 409 && $expBody['code'] === 'operation_expired', 'expired operation key returns 409 operation_expired');

        // 6. Customer isolation (B cannot mutate A's bag item).
        $pass($call('PATCH', "account/shopping/bag/items/{$lHigh['id']}", $tokenB, [
            'quantity' => 1, 'expected_revision' => 0,
        ])[0] === 404, 'Customer B cannot modify Customer A bag item');
        $pass($call('DELETE', "account/shopping/bag/items/{$lHigh['id']}?expected_revision=0", $tokenB)[0] === 404,
            'Customer B cannot delete Customer A bag item');

        // 7. Max merge policy + receipt persistence after subsequent bag edits!
        $unknownUuid = (string) Str::uuid();
        $mergeKey = (string) Str::uuid();
        $owner->beginTransaction();
        $origPrice = (int) $lMid['price_minor'];
        // Test unpublished offer rejection during merge without exposing metadata.
        $origOnHand5 = (int) $owner->table('mallverse.inventory')->where('listing_id', $listings[5]['id'])->value('on_hand');
        $owner->table('mallverse.store_listings')->where('id', $listings[4]['id'])->update(['status' => 'archived']);
        $owner->table('mallverse.inventory')->where('listing_id', $listings[5]['id'])->update(['on_hand' => 0, 'reserved' => 0]);
        $owner->commit();

        $mergePayload = [
            'merge_id' => $mergeKey,
            'merge_context' => $empty['merge_context'],
            'expected_revision' => $added['revision'],
            'bag' => [
                ['listing_id' => $lHigh['id'], 'quantity' => 1],    // cust 2 >= guest 1 -> already_represented (2)
                ['listing_id' => $lMid['id'], 'quantity' => 2],     // new -> accepted (2)
                ['listing_id' => $lLow['id'], 'quantity' => 10],    // new, avail 3 -> adjusted (3, capped_to_stock)
                ['listing_id' => $listings[4]['id'], 'quantity' => 1], // archived -> same public classification as missing
                ['listing_id' => $listings[5]['id'], 'quantity' => 1], // stock 0 -> unavailable (out_of_stock)
                ['listing_id' => $unknownUuid, 'quantity' => 1],    // missing -> unknown_listings
            ],
            'wishlist' => [$lHigh['id'], $listings[4]['id'], $unknownUuid],
        ];
        [$bindingStatus, $bindingError] = $call('POST', 'account/shopping/merge', $tokenB, $mergePayload);
        $pass($bindingStatus === 409 && $bindingError['code'] === 'merge_context_changed'
            && $call('GET', 'account/shopping', $tokenB)[1]['revision'] === 0,
            'guest merge is bound to the original session and cannot transfer to another account');
        $pass($call('POST', 'account/shopping/merge', $secondTokenA, $mergePayload)[1]['code'] === 'merge_context_changed',
            'a different session of the same customer cannot automatically resume a merge');
        foreach ([$listings[4]['id'], $unknownUuid] as $hidden) {
            [$missingStatus, $missingBody] = $call('POST', 'account/shopping/wishlist/items', $tokenA, [
                'listing_id' => $hidden, 'expected_revision' => $added['revision'],
            ]);
            $pass($missingStatus === 404 && $missingBody['code'] === 'listing_not_found',
                'unpublished and missing listings have the same public error');
        }
        [$ms, $merged] = $call('POST', 'account/shopping/merge', $tokenA, $mergePayload);
        $pass($ms === 200 && ! $merged['replayed']
            && $merged['receipt']['policy'] === 'max'
            && count($merged['receipt']['accepted']['bag']) === 1
            && $merged['receipt']['accepted']['bag'][0]['listing_id'] === $lMid['id']
            && count($merged['receipt']['already_represented']['bag']) === 1
            && $merged['receipt']['already_represented']['bag'][0]['applied_quantity'] === 2
            && count($merged['receipt']['adjusted']) === 1
            && $merged['receipt']['adjusted'][0]['reason'] === 'capped_to_stock'
            && $merged['receipt']['adjusted'][0]['applied_quantity'] === (int) $lLow['avail']
            && $merged['receipt']['unavailable'] === [
                ['list' => 'bag', 'listing_id' => $listings[5]['id'], 'reason' => 'out_of_stock'],
            ]
            && count($merged['receipt']['unknown_listings']) === 4
            && $merged['receipt']['accepted']['wishlist'] === [$lHigh['id']],
            'Max merge handles accepted, duplicate, stock-capped, unavailable, out_of_stock and unknown deterministically');

        // Edit bag AFTER merge, then replay original merge_id -> MUST return exact original receipt!
        $revAfterMerge = $merged['revision'];
        [$us, $updated] = $call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA, [
            'quantity' => 5, 'expected_revision' => $revAfterMerge,
        ]);
        $pass($us === 200 && $updated['revision'] === $revAfterMerge + 1, 'bag updated after merge');
        $reorderedMerge = $mergePayload;
        $reorderedMerge['bag'] = array_reverse($reorderedMerge['bag']);
        $reorderedMerge['wishlist'] = array_reverse($reorderedMerge['wishlist']);
        [$rs, $mergeReplay] = $call('POST', 'account/shopping/merge', $tokenA, $reorderedMerge);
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
        $pass($rs === 200 && $mergeReplay['replayed']
            && $ksortRecursive($mergeReplay['receipt']) === $ksortRecursive($merged['receipt'])
            && collect($mergeReplay['bag'])->firstWhere('listing_id', $lMid['id'])['quantity'] === 5,
            'replayed merge returns exact original receipt even after subsequent bag edits');
        [$staleMergeStatus, $staleMerge] = $call('POST', 'account/shopping/merge', $tokenA,
            ['merge_id' => (string) Str::uuid()] + $mergePayload);
        $pass($staleMergeStatus === 409 && $staleMerge['code'] === 'revision_conflict',
            'new merge based on an older shopping revision is rejected');

        // 8. Price-change tracking & explicit acknowledgement (never silently cleared).
        $newPrice = $origPrice + 250000;
        $owner->table('mallverse.store_listings')->where('id', $lMid['id'])->update(['price_minor' => $newPrice]);
        $afterPriceChange = $call('GET', 'account/shopping', $tokenA)[1];
        $midLine = collect($afterPriceChange['bag'])->firstWhere('listing_id', $lMid['id']);
        $pass($midLine['price_changed'] === true
            && $midLine['unit_price']['amount_minor'] === $newPrice
            && $midLine['added_unit_price']['amount_minor'] === $origPrice
            && $midLine['line_total']['amount_minor'] === (string) ($newPrice * 5)
            && $midLine['status'] === 'price_changed',
            'price change detected from authoritative catalogue without altering historical added price');
        // Quantity change without explicit acknowledgement preserves the price warning.
        $noAck = $call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA, [
            'quantity' => 4, 'expected_revision' => $afterPriceChange['revision'],
        ])[1];
        $pass(collect($noAck['bag'])->firstWhere('listing_id', $lMid['id'])['price_changed'] === true,
            'unrelated quantity update does not silently clear price-change warning');
        $priceAtReview = ['amount_minor' => $newPrice, 'currency' => $lMid['currency']];
        $latestPrice = $newPrice + 1;
        $owner->table('mallverse.store_listings')->where('id', $lMid['id'])->update(['price_minor' => $latestPrice]);
        $patch = ['quantity' => 3, 'expected_revision' => $noAck['revision'], 'expected_unit_price' => $priceAtReview];
        $addAtPrice = [
            'listing_id' => $lMid['id'], 'operation_key' => (string) Str::uuid(),
            'expected_revision' => $noAck['revision'], 'expected_unit_price' => $priceAtReview,
        ];
        [$priceStatus, $priceProblem] = $call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA, $patch);
        [$addPriceStatus, $addPriceProblem] = $call('POST', 'account/shopping/bag/items', $tokenA, $addAtPrice);
        $unchanged = $call('GET', 'account/shopping', $tokenA)[1];
        $unchangedLine = collect($unchanged['bag'])->firstWhere('listing_id', $lMid['id']);
        $pass($priceStatus === 409 && $priceProblem['code'] === 'price_conflict'
            && $addPriceStatus === 409 && $addPriceProblem['code'] === 'price_conflict'
            && $unchanged['revision'] === $noAck['revision'] && $unchangedLine['quantity'] === 4
            && $unchangedLine['added_unit_price']['amount_minor'] === $origPrice,
            'unseen price is rejected on PATCH and add with no quantity, revision or acknowledgement change');
        $patch['expected_unit_price']['amount_minor'] = $latestPrice;
        $pass($call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA,
            ['expected_unit_price' => ['amount_minor' => $latestPrice, 'currency' => 'USD']] + $patch)[1]['code'] === 'price_conflict',
            'the expected currency must match as well as the amount');
        $withAck = $call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA, [
            'quantity' => 4,
        ] + $patch)[1];
        $pass(collect($withAck['bag'])->firstWhere('listing_id', $lMid['id'])['price_changed'] === false
            && collect($withAck['bag'])->firstWhere('listing_id', $lMid['id'])['added_unit_price']['amount_minor'] === $latestPrice,
            'matching expected price updates the reference from the authoritative offer');

        // 9. Exact monetary arithmetic above JS MAX_SAFE_INTEGER using PostgreSQL numeric!
        $owner->table('mallverse.store_listings')->where('id', $lHigh['id'])->update(['price_minor' => 9007199254740991]);
        $owner->table('mallverse.customer_bag_items')
            ->where('customer_id', $custA)->where('listing_id', $lHigh['id'])
            ->update(['quantity' => 2]);
        $bigCheck = $call('GET', 'account/shopping', $tokenA)[1];
        $bigLine = collect($bigCheck['bag'])->firstWhere('listing_id', $lHigh['id']);
        $pass($bigLine['line_total']['amount_minor'] === '18014398509481982'
            && is_string($bigCheck['summary']['subtotal']['amount_minor']),
            'PostgreSQL numeric computes exact totals exceeding IEEE-754 MAX_SAFE_INTEGER as base-10 strings');

        // Restore price & test unavailable-item preservation + downward qty reduction + zero metadata leakage.
        $owner->table('mallverse.store_listings')->where('id', $lHigh['id'])->update(['price_minor' => $lHigh['price_minor']]);
        $owner->table('mallverse.store_listings')->where('id', $lMid['id'])->update(['status' => 'archived']);
        $unavailSnap = $call('GET', 'account/shopping', $tokenA)[1];
        $unavailLine = collect($unavailSnap['bag'])->firstWhere('listing_id', $lMid['id']);
        $pass($unavailLine['status'] === 'unavailable' && $unavailLine['name'] === null
            && $unavailLine['sku'] === null && $unavailLine['unit_price'] === null && $unavailLine['primary_media'] === null
            && $unavailSnap['summary']['subtotal'] === null && $unavailSnap['summary']['subtotal_status'] === 'incomplete',
            'unavailable bag line preserved with zero private catalogue metadata and subtotal withheld');
        $reduced = $call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA, [
            'quantity' => 2, 'expected_revision' => $unavailSnap['revision'],
        ]);
        $pass($reduced[0] === 200 && collect($reduced[1]['bag'])->firstWhere('listing_id', $lMid['id'])['quantity'] === 2,
            'unavailable bag line still allows downward quantity reduction');
        $pass($call('PATCH', "account/shopping/bag/items/{$lMid['id']}", $tokenA, [
            'quantity' => 3, 'expected_revision' => $reduced[1]['revision'],
        ])[0] === 409, 'unavailable bag line blocks upward quantity increase');

        // Restore archived test listings for capacity & concurrency tests.
        $owner->table('mallverse.store_listings')->where('id', $lMid['id'])->update(['status' => 'published', 'price_minor' => $origPrice]);
        $owner->table('mallverse.store_listings')->where('id', $listings[4]['id'])->update(['status' => 'published']);
        $owner->table('mallverse.inventory')->where('listing_id', $listings[5]['id'])->update(['on_hand' => $origOnHand5, 'reserved' => 0]);

        // 10. Verify worst-case serialized merge payload (50 bag + 100 wishlist UUIDs) fits <= 8,192 bytes!
        $worstBag = [];
        $worstWish = [];
        for ($i = 0; $i < 50; $i++) {
            $worstBag[] = ['listing_id' => sprintf('aaaaaaaa-bbbb-4ccc-8ddd-%012d', $i + 1), 'quantity' => 20];
        }
        for ($i = 0; $i < 100; $i++) {
            $worstWish[] = sprintf('cccccccc-dddd-4eee-8fff-%012d', $i + 1);
        }
        $worstJson = json_encode([
            'merge_id' => 'eeeeeeee-ffff-4aaa-8bbb-000000000001',
            'merge_context' => $call('GET', 'account/shopping', $tokenCap)[1]['merge_context'],
            'expected_revision' => 0,
            'bag' => $worstBag,
            'wishlist' => $worstWish,
        ], JSON_THROW_ON_ERROR);
        $pass(strlen($worstJson) <= 8192, 'worst-case 50-bag + 100-wishlist merge payload fits 8,192 bytes ('.strlen($worstJson).'B)');
        [$worstStatus, $worstResult] = $call('POST', 'account/shopping/merge', $tokenCap, $worstJson);
        $pass($worstStatus === 200 && count($worstResult['receipt']['unknown_listings']) === 150
            && (int) $owner->scalar('SELECT max(octet_length(receipt::text)) FROM mallverse.customer_shopping_operations WHERE customer_id = ?', [$custCap]) < 32768,
            'maximum merge payload receives a complete durable receipt within the storage limit');

        // 11. Bag/wishlist capacity enforcement via owner-seeded 50/100 rows.
        $extraListings = [];
        $baseListing = (array) $owner->table('mallverse.store_listings')->where('id', $lHigh['id'])->first();
        $baseVariant = (array) $owner->table('mallverse.product_variants')->where('id', $baseListing['variant_id'])->first();
        for ($i = 0; $i < 100; $i++) {
            $vId = (string) Str::uuid();
            $lstId = (string) Str::uuid();
            $owner->table('mallverse.product_variants')->insert([
                'id' => $vId, 'mall_id' => $baseVariant['mall_id'], 'product_id' => $baseVariant['product_id'],
                'sku' => 'CAP-SKU-'.$i, 'label' => 'Cap '.$i, 'attributes' => '{}', 'status' => 'published',
            ]);
            $owner->table('mallverse.store_listings')->insert([
                'id' => $lstId, 'mall_id' => $baseListing['mall_id'], 'store_id' => $baseListing['store_id'],
                'variant_id' => $vId, 'price_minor' => 10000, 'currency' => 'INR', 'status' => 'published',
            ]);
            $owner->table('mallverse.inventory')->insert([
                'listing_id' => $lstId, 'mall_id' => $baseListing['mall_id'], 'on_hand' => 5, 'reserved' => 0,
            ]);
            $extraListings[] = $lstId;
        }
        // Fill customer cap bag to 50 and wishlist to 100, verify 51st/101st overflow & direct 409 limits.
        $capRev = $call('GET', 'account/shopping', $tokenCap)[1]['revision'];
        for ($i = 0; $i < 50; $i++) {
            $owner->table('mallverse.customer_bag_items')->insert([
                'customer_id' => $custCap, 'listing_id' => $extraListings[$i], 'slot' => $i + 1,
                'quantity' => 1, 'added_unit_price_minor' => 10000, 'added_currency' => 'INR',
            ]);
        }
        for ($i = 0; $i < 100; $i++) {
            $owner->table('mallverse.customer_wishlist_items')->insert([
                'customer_id' => $custCap, 'listing_id' => $extraListings[$i], 'slot' => $i + 1,
            ]);
        }
        $pass($call('POST', 'account/shopping/bag/items', $tokenCap, [
            'listing_id' => $lHigh['id'], 'operation_key' => (string) Str::uuid(), 'expected_revision' => $capRev,
        ])[0] === 409, '51st bag listing rejected with 409 bag_limit');
        $pass($call('POST', 'account/shopping/wishlist/items', $tokenCap, ['listing_id' => $lHigh['id'], 'expected_revision' => $capRev])[0] === 409,
            '101st wishlist listing rejected with 409 wishlist_limit');
        $pass($call('POST', 'account/shopping/wishlist/items', $tokenCap, ['listing_id' => $extraListings[0], 'expected_revision' => $capRev])[0] === 200,
            'saving an already-saved listing at capacity remains idempotent 200');
        [$ovSt, $ovBody] = $call('POST', 'account/shopping/merge', $tokenCap, [
            'merge_id' => (string) Str::uuid(),
            'merge_context' => $call('GET', 'account/shopping', $tokenCap)[1]['merge_context'],
            'expected_revision' => $capRev,
            'bag' => [['listing_id' => $lHigh['id'], 'quantity' => 1]],
            'wishlist' => [$lHigh['id']],
        ]);
        $pass($ovSt === 200
            && count($ovBody['receipt']['overflow']['bag']) === 1
            && $ovBody['receipt']['overflow']['wishlist'] === [$lHigh['id']],
            'merge capacity overflow returns unmerged items cleanly without dropping them');

        // 12. Concurrency, DB constraints, pool capacity exhaustion, rate limits.
        (require __DIR__.'/customer_shopping_concurrency.php')(
            $owner, $runtime, $contender, $pass, $call, $denied,
            $custA, $tokenA, $custB, $tokenB, $listings,
        );

        // 13. Confirm shopping endpoints never mutated inventory on_hand or reserved.
        $currentInvSubset = $owner->select(
            'SELECT listing_id, on_hand, reserved FROM mallverse.inventory WHERE listing_id IN ('.implode(',', array_fill(0, count($listings), '?')).') ORDER BY listing_id',
            array_column($listings, 'id'),
        );
        $origInvArr = json_decode($invBefore, true, 16, JSON_THROW_ON_ERROR);
        $pass(array_map(fn ($r) => ['id' => $r->listing_id, 'on_hand' => $r->on_hand, 'reserved' => $r->reserved], $currentInvSubset) === $origInvArr,
            'inventory on_hand and reserved remained completely untouched');

        // 14. Disabled customer session rejected.
        $owner->table('mallverse.customers')->where('id', $custA)->update(['disabled' => true]);
        $pass($call('GET', 'account/shopping', $tokenA)[0] === 401, 'disabled customer rejected on shopping endpoint');

        echo "Customer shopping: $checks checks passed.\n";
    } finally {
        if (is_dir($storage)) {
            (new Filesystem)->deleteDirectory($storage);
        }
    }
};
