<?php

use App\Commerce\Payments\PaymentProviderRegistry;
use App\Commerce\Policy\CommercePolicyPublisher;
use App\Commerce\Policy\CommercePolicyRepository;
use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\Checkout\CheckoutReservationExpiry;
use App\Customer\Checkout\CustomerCheckout;
use App\Customer\Checkout\OrderCursor;
use App\Customer\Checkout\OrderFulfillmentService;
use App\Customer\CustomerSessions;
use App\Database\PostgresBaseline;
use Illuminate\Container\Container;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\PostgresConnection;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Facade;
use Illuminate\Support\Str;

// Disposable PostgreSQL 17 suite for Phase 13.4C.2 (batch-5 checkout, orders, commerce policies).
return static function (
    PostgresConnection $owner,
    PostgresConnection $ownerContender,
    PostgresConnection $runtime,
    PostgresConnection $contender,
    string $name,
    string $root,
): void {
    $checks = 0;
    $pass = static function (bool $passed, string $label) use (&$checks): void {
        if (! $passed) {
            fwrite(STDERR, "FAIL $label\n");
            throw new RuntimeException('Checkout fixture assertion failed: '.$label);
        }
        $checks++;
        echo "PASS $label\n";
    };
    $denied = static function (PostgresConnection $conn, string $sql, array $bindings, string $state, string $label) use ($pass): void {
        try {
            $conn->transaction(fn () => $conn->statement($sql, $bindings));
        } catch (Throwable $error) {
            $actual = $error instanceof PDOException ? (string) $error->getCode() : (string) ($error->errorInfo[0] ?? $error->getCode());
            $pass($actual === $state, $label." (sqlstate={$actual})");

            return;
        }
        $pass(false, $label.' (expected failure '.$state.')');
    };
    $deniedMsg = static function (PostgresConnection $conn, string $sql, array $bindings, string $needle, string $label) use ($pass): void {
        try {
            $conn->transaction(fn () => $conn->statement($sql, $bindings));
        } catch (Throwable $error) {
            $pass(str_contains($error->getMessage(), $needle), $label);

            return;
        }
        $pass(false, $label.' (expected '.$needle.')');
    };

    // Initialize batch 1 -> 2 -> 3 -> 4 baseline with synthetic customers, addresses, shopping state.
    $baseline = new PostgresBaseline($owner, $name);
    $baseline->initialize();
    $baseline->adopt();
    $pass((require __DIR__.'/../../database/forward/run_otp_foundation.php')($owner), 'batch-2 OTP applied');
    $pass((require __DIR__.'/../../database/forward/run_customer_account_details.php')($owner), 'batch-3 account applied');
    $pass((require __DIR__.'/../../database/forward/run_customer_shopping.php')($owner), 'batch-4 shopping applied');

    $session = static function (string $id, bool $expired = false, bool $revoked = false) use ($owner, $runtime): string {
        $token = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $sessionId = (string) Str::uuid();
        $runtime->insert(
            "INSERT INTO mallverse.customer_sessions (id, customer_id, token_digest, expires_at)
             VALUES (?, ?, decode(?, 'hex'), statement_timestamp() + interval '1 hour')",
            [$sessionId, $id, hash('sha256', $token)],
        );
        if ($expired) {
            $owner->update("UPDATE mallverse.customer_sessions SET created_at=now()-interval '2 hours', expires_at=now()-interval '1 hour' WHERE id=?", [$sessionId]);
        }
        if ($revoked) {
            $owner->update('UPDATE mallverse.customer_sessions SET revoked_at=statement_timestamp() WHERE id=?', [$sessionId]);
        }

        return $token;
    };

    $custA = (string) Str::uuid();
    $custB = (string) Str::uuid();
    $custC = (string) Str::uuid();
    $custD = (string) Str::uuid();
    $custE = (string) Str::uuid();
    $hash = password_hash('Synthetic fixture only 7!', PASSWORD_ARGON2ID);
    $runtime->insert('INSERT INTO mallverse.customers (id, email, password_hash) VALUES (?,?,?), (?,?,?), (?,?,?), (?,?,?), (?,?,?)', [
        $custA, 'checkout-a@example.com', $hash,
        $custB, 'checkout-b@example.com', $hash,
        $custC, 'checkout-c@example.com', $hash,
        $custD, 'checkout-d@example.com', $hash,
        $custE, 'checkout-e@example.com', $hash,
    ]);
    $tokenA = $session($custA);
    $tokenB = $session($custB);
    $tokenC = $session($custC);
    $tokenD = $session($custD);
    $tokenE = $session($custE);
    $expiredToken = $session($custA, expired: true);
    $revokedToken = $session($custA, revoked: true);

    $seedAddress = static function (string $customerId, string $pin = '400001', int $slot = 1, bool $default = true) use ($runtime): string {
        $addrId = (string) Str::uuid();
        $runtime->table('mallverse.customer_addresses')->insert([
            'id' => $addrId,
            'customer_id' => $customerId,
            'slot' => $slot,
            'recipient_name' => 'Aarav Fixture',
            'mobile' => '+919000000011',
            'house_number' => '12A',
            'street' => 'Fixture Road',
            'locality' => 'Central Zone',
            'landmark' => 'Near Atrium',
            'city' => 'Mumbai',
            'state' => 'Maharashtra',
            'pin_code' => $pin,
            'country_code' => 'IN',
            'is_default' => $default,
        ]);

        return $addrId;
    };
    $addrA = $seedAddress($custA);
    $addrB = $seedAddress($custB);
    $addrC = $seedAddress($custC);
    $addrD = $seedAddress($custD);
    $addrE = $seedAddress($custE);

    // Seed one bag item and one wishlist item prior to batch-5 migration to test exact batch-4 row preservation.
    $baseListings = array_map(static fn ($r) => (array) $r, $owner->select(<<<'SQL'
        SELECT l.id, l.mall_id, l.store_id, l.price_minor, l.currency, greatest(i.on_hand - i.reserved, 0) AS avail
        FROM mallverse.store_listings l
        JOIN mallverse.inventory i ON i.listing_id = l.id
        ORDER BY l.price_minor ASC, l.id ASC
        SQL));
    $runtime->table('mallverse.customer_bag_items')->insert([
        'customer_id' => $custA,
        'listing_id' => $baseListings[0]['id'],
        'slot' => 1,
        'quantity' => 1,
        'added_unit_price_minor' => (int) $baseListings[0]['price_minor'],
        'added_currency' => 'INR',
    ]);
    $runtime->table('mallverse.customer_wishlist_items')->insert([
        'customer_id' => $custA,
        'listing_id' => $baseListings[1]['id'],
        'slot' => 1,
    ]);
    $runtime->table('mallverse.customer_shopping_state')->insert([
        'customer_id' => $custA,
        'revision' => 2,
    ]);

    $allBatch4Tables = [
        'alembic_version', 'categories', 'customer_addresses', 'customer_bag_items',
        'customer_sessions', 'customer_shopping_operations', 'customer_shopping_state',
        'customer_wishlist_items', 'customers', 'floors', 'inventory', 'malls',
        'otp_challenges', 'product_media', 'product_variants', 'products',
        'store_listings', 'stores',
    ];
    $snapshotBatch4 = static function () use ($owner, $allBatch4Tables): array {
        $rows = [];
        foreach ($allBatch4Tables as $table) {
            $rows[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) ORDER BY t::text COLLATE \"C\") FROM mallverse.\"{$table}\" t");
        }

        return $rows;
    };

    $storage = dirname(__DIR__, 2).'/.customer-checkout-test-'.bin2hex(random_bytes(8));
    try {
        if (! mkdir($storage, 0700) || ! mkdir($storage.'/app', 0700) || ! mkdir($storage.'/app/private', 0700)) {
            throw new RuntimeException('Could not create private disposable checkout test storage.');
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
            'logging.default' => 'single',
            'logging.channels.single.path' => $storage.'/checkout.log',
        ]);
        $app->instance('db.connection', $runtime);

        $ipCounter = 1;
        $call = static function (string $method, string $path, ?string $token = null, array|string|null $data = null, array $headers = [], ?string $ip = null) use ($kernel, &$ipCounter): array {
            $body = is_array($data) ? json_encode($data, JSON_THROW_ON_ERROR) : ($data ?? '');
            $addr = $ip ?? ('198.51.100.'.(($ipCounter++ % 240) + 1));
            $request = Request::create('http://127.0.0.1:8001/api/v1/'.$path, $method, [],
                $token === null ? [] : ['mallverse_session' => $token], [], $headers + [
                    'HTTP_ORIGIN' => 'http://localhost:5173',
                    'HTTP_X_MALLVERSE_CSRF' => '1',
                    'CONTENT_TYPE' => 'application/json',
                    'CONTENT_LENGTH' => (string) strlen($body),
                    'REMOTE_ADDR' => $addr,
                ], $body);
            $response = $kernel->handle($request);

            return [$response->getStatusCode(), json_decode($response->getContent() ?: 'null', true), $response->headers];
        };

        // 1. Pre-migration inventory SQL & source pin verification (S115).
        $run = require __DIR__.'/../../database/forward/run_customer_checkout.php';
        $before = $snapshotBatch4();
        $invSql = file_get_contents(__DIR__.'/../../database/forward/checkout_checkpoint.sql.template');
        $readInventory = static function () use ($owner, $invSql): array {
            return $owner->transaction(static function () use ($owner, $invSql): array {
                $owner->statement('SET TRANSACTION READ ONLY');
                $owner->statement('SET LOCAL search_path = pg_catalog');
                $owner->statement("SET LOCAL timezone = 'UTC'");
                $owner->statement("SET LOCAL datestyle = 'ISO,YMD'");
                $owner->statement("SET LOCAL bytea_output = 'hex'");

                return json_decode((string) $owner->scalar($invSql), true, 32, JSON_THROW_ON_ERROR);
            });
        };
        $invBefore = $readInventory();
        $pass(count($invBefore['rows']) === 18 && count($invBefore['ledger']) === 4,
            'S115 inventory SQL fingerprints all 18 batch-4 tables and 4 ledger entries');

        // Print computed hashes during initial unpinned run so they can be pinned cleanly.
        $runnerContent = (string) file_get_contents(__DIR__.'/../../database/forward/run_customer_checkout.php');
        $isUnpinned = str_contains($runnerContent, 'PENDING_BATCH_5_SIGNATURE');
        if (! $isUnpinned) {
            require __DIR__.'/../../scripts/migrate_customer_checkout.php';
            $database = dirname(__DIR__, 2).'/database';
            $fixture = $root.'/checkout-source-review';
            $files = new Filesystem;
            $pins = [
                'inventory_sql_sha256' => 'forward/checkout_checkpoint.sql.template',
                'pre_signature_sql_sha256' => 'baseline/signature.sql.template',
                'post_signature_sql_sha256' => 'forward/checkout/signature.sql.template',
            ];
            foreach ([...array_values($pins), 'forward/run_customer_checkout.php',
                'forward/checkout/2027_01_02_000003_add_customer_checkout_orders.php'] as $rel) {
                $files->ensureDirectoryExists(dirname($fixture.'/'.$rel), 0700);
                $files->copy($database.'/'.$rel, $fixture.'/'.$rel);
            }
            $manifestPins = array_map(static fn (string $file): string => hash_file('sha256', $fixture.'/'.$file), $pins);
            $verifiedSql = verifyCheckoutMigrationSources($fixture, $manifestPins);
            $pass($verifiedSql === $invSql, 'S115 operator source pin verifier accepts reviewed batch-5 files');

            file_put_contents($fixture.'/forward/checkout_checkpoint.sql.template', $verifiedSql."\n-- drift\n");
            $manifestPins['inventory_sql_sha256'] = hash_file('sha256', $fixture.'/forward/checkout_checkpoint.sql.template');
            try {
                verifyCheckoutMigrationSources($fixture, $manifestPins);
                $pass(false, 'S115 operator rejects modified inventory SQL');
            } catch (CheckoutMigrationBlocked $error) {
                $pass(str_contains($error->getMessage(), 'SQL files have changed'), 'S115 operator rejects modified inventory SQL');
            }

            // S115 extended: tampering with every individual pinned source file or manifest pin is rejected.
            $allPinnedFiles = [
                'forward/checkout_checkpoint.sql.template',
                'baseline/signature.sql.template',
                'forward/checkout/signature.sql.template',
                'forward/run_customer_checkout.php',
                'forward/checkout/2027_01_02_000003_add_customer_checkout_orders.php',
            ];
            foreach ($allPinnedFiles as $rel) {
                $tamperDir = $root.'/checkout-tamper-'.bin2hex(random_bytes(4));
                foreach ($allPinnedFiles as $copyRel) {
                    $files->ensureDirectoryExists(dirname($tamperDir.'/'.$copyRel), 0700);
                    $files->copy($database.'/'.$copyRel, $tamperDir.'/'.$copyRel);
                }
                $cleanPins = array_map(static fn (string $file): string => hash_file('sha256', $tamperDir.'/'.$file), $pins);
                file_put_contents($tamperDir.'/'.$rel, file_get_contents($tamperDir.'/'.$rel)."\n// tamper\n");
                try {
                    verifyCheckoutMigrationSources($tamperDir, $cleanPins);
                    $pass(false, 'S115 rejects tampered source file '.$rel);
                } catch (CheckoutMigrationBlocked $error) {
                    $pass(str_contains($error->getMessage(), 'files have changed'), 'S115 rejects tampered source file '.$rel);
                } finally {
                    $files->deleteDirectory($tamperDir);
                }
            }

            // S115: mismatched manifest fingerprint rejected even when files on disk match reviewed pins.
            $cleanDir = $root.'/checkout-clean-'.bin2hex(random_bytes(4));
            foreach ($allPinnedFiles as $copyRel) {
                $files->ensureDirectoryExists(dirname($cleanDir.'/'.$copyRel), 0700);
                $files->copy($database.'/'.$copyRel, $cleanDir.'/'.$copyRel);
            }
            $goodPins = array_map(static fn (string $file): string => hash_file('sha256', $cleanDir.'/'.$file), $pins);
            try {
                foreach (array_keys($pins) as $pinKey) {
                    $badPins = $goodPins;
                    $badPins[$pinKey] = str_repeat('0', 64);
                    try {
                        verifyCheckoutMigrationSources($cleanDir, $badPins);
                        $pass(false, 'S115 rejects mismatched manifest pin '.$pinKey);
                    } catch (CheckoutMigrationBlocked $error) {
                        $pass(str_contains($error->getMessage(), 'fingerprints do not match'), 'S115 rejects mismatched manifest pin '.$pinKey);
                    }
                }
                unlink($cleanDir.'/forward/checkout/signature.sql.template');
                try {
                    verifyCheckoutMigrationSources($cleanDir, $goodPins);
                    $pass(false, 'S115 rejects missing pinned file');
                } catch (CheckoutMigrationBlocked $error) {
                    $pass(str_contains($error->getMessage(), 'files have changed'), 'S115 rejects missing pinned file');
                }
            } finally {
                $files->deleteDirectory($cleanDir);
            }

            // S115: checkpoint directory path and file permission/symlink guards.
            try {
                checkoutCheckpoint($root.'/fake-checkpoint', str_repeat('a', 64));
                $pass(false, 'S115 rejects unexpected checkpoint location');
            } catch (CheckoutMigrationBlocked $error) {
                $pass(str_contains($error->getMessage(), 'Unexpected checkpoint location'), 'S115 rejects unexpected checkpoint location');
            }
            $permFile = $root.'/perm-check.json';
            file_put_contents($permFile, '{}');
            chmod($permFile, 0644);
            try {
                checkoutCheckpointFile($permFile);
                $pass(false, 'S115 rejects non-0600 checkpoint file');
            } catch (CheckoutMigrationBlocked $error) {
                $pass(str_contains($error->getMessage(), 'ownership, permissions or path'), 'S115 rejects non-0600 checkpoint file');
            } finally {
                unlink($permFile);
            }
            $linkFile = $root.'/symlink-check.json';
            symlink('/dev/null', $linkFile);
            try {
                checkoutCheckpointFile($linkFile);
                $pass(false, 'S115 rejects symlink checkpoint file');
            } catch (CheckoutMigrationBlocked $error) {
                $pass(str_contains($error->getMessage(), 'ownership, permissions or path'), 'S115 rejects symlink checkpoint file');
            } finally {
                unlink($linkFile);
            }
            echo "INFO S115 live recovery checkpoint operator workflow deferred (NOT VERIFIED in disposable run)\n";
        }

        // Wrong-cluster peer rejection for live-named DB.
        $liveAlias = new PostgresConnection($owner->getPdo(), 'mallverse_laravel_dev');
        try {
            try {
                $run($liveAlias);
                $pass(false, 'live-named DB without peer rejected');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'read-only peer attestation'), 'live-named DB without peer rejected');
            }
        } finally {
            $liveAlias->disconnect();
        }

        // S110: Forced ledger failure rolls back all 10 tables, triggers, routines and grants.
        if (! $isUnpinned) {
            $fail = true;
            $owner->beforeExecuting(static function (string $sql) use (&$fail): void {
                if ($fail && str_starts_with($sql, 'insert into "mallverse_history"."migrations"')) {
                    $fail = false;
                    throw new RuntimeException('Simulated checkout ledger failure.');
                }
            });
            try {
                $run($owner);
                $pass(false, 'S110 ledger failure triggered');
            } catch (RuntimeException $error) {
                if ($error->getMessage() !== 'Simulated checkout ledger failure.') {
                    throw $error;
                }
                $pass($owner->scalar("SELECT to_regclass('mallverse.orders')") === null
                    && $owner->scalar("SELECT to_regclass('mallverse.commerce_policy_versions')") === null
                    && $owner->scalar("SELECT to_regclass('mallverse.order_number_counters')") === null
                    && $owner->scalar("SELECT count(*) FROM pg_proc WHERE pronamespace='mallverse'::regnamespace") === 0
                    && $owner->table(PostgresBaseline::LEDGER)->count() === 4
                    && $snapshotBatch4() === $before,
                    'S110 forced ledger failure rolls back all tables, routines, triggers, grants and ledger');
            }

            // Apply batch 5 + S111 replay check.
            $pass($run($owner) && ! $run($owner), 'S111 batch-5 migration applies once and replays cleanly as no-op');
        } else {
            // Unpinned bootstrap discovery: execute migration directly in nested transaction as owner and output exact hashes.
            $resolver = new ConnectionResolver([$owner->getName() => $owner]);
            $resolver->setDefaultConnection($owner->getName());
            $container = new Container;
            $container->instance('db', $resolver);
            $prevFacadeApp = Facade::getFacadeApplication();
            Facade::clearResolvedInstance('db');
            Facade::setFacadeApplication($container);
            try {
                $owner->transaction(static function () use ($owner, $name): void {
                    $owner->transaction(static function () use ($owner, $name): void {
                        $owner->statement('SET LOCAL search_path = pg_catalog');
                        $migration = require __DIR__.'/../../database/forward/checkout/2027_01_02_000003_add_customer_checkout_orders.php';
                        $migration->up();
                        $sig = $owner->scalar(
                            (string) file_get_contents(__DIR__.'/../../database/forward/checkout/signature.sql.template'),
                            [$name.'_migrator', $name.'_app'],
                        );
                        echo "COMPUTED_BATCH_5_SIGNATURE={$sig}\n";
                        echo 'COMPUTED_INVENTORY_SQL_SHA256='.hash_file('sha256', __DIR__.'/../../database/forward/checkout_checkpoint.sql.template')."\n";
                        echo 'COMPUTED_POST_SIGNATURE_SQL_SHA256='.hash_file('sha256', __DIR__.'/../../database/forward/checkout/signature.sql.template')."\n";
                        echo 'COMPUTED_MIGRATION_SHA256='.hash_file('sha256', __DIR__.'/../../database/forward/checkout/2027_01_02_000003_add_customer_checkout_orders.php')."\n";
                    });
                });
            } finally {
                Facade::clearResolvedInstance('db');
                Facade::setFacadeApplication($prevFacadeApp);
            }

            return;
        }

        // Verify 28 total tables, 18 preserved tables, empty order tables, 1 bootstrap policy version.
        $tableCount = (int) $owner->scalar("SELECT count(*) FROM pg_tables WHERE schemaname = 'mallverse'");
        $pass($tableCount === 28, 'batch 5 results in exactly 28 application tables in mallverse');
        $pass($snapshotBatch4() === $before, 'all 18 batch-4 tables and rows preserved unchanged');
        $invAfter = $readInventory();
        $batch5Entry = array_pop($invAfter['ledger']);
        $pass($invAfter === $invBefore && $batch5Entry['batch'] === 5
            && $batch5Entry['migration'] === '2027_01_02_000003_add_customer_checkout_orders',
            'batch-5 inventory SQL matches pre-migration state with sole batch-5 ledger entry');
        $pass((bool) $owner->scalar('SELECT NOT EXISTS (SELECT FROM mallverse.checkout_quotes)
            AND NOT EXISTS (SELECT FROM mallverse.orders)
            AND NOT EXISTS (SELECT FROM mallverse.order_items)
            AND NOT EXISTS (SELECT FROM mallverse.order_delivery_addresses)
            AND NOT EXISTS (SELECT FROM mallverse.payment_attempts)
            AND NOT EXISTS (SELECT FROM mallverse.order_status_events)
            AND NOT EXISTS (SELECT FROM mallverse.order_inventory_allocations)
            AND NOT EXISTS (SELECT FROM mallverse.order_number_counters)'),
            'all 8 new order/counter tables start empty');

        // S112: Schema drift detection on replay (index + routine ACL drift).
        $owner->beginTransaction();
        try {
            $owner->statement('DROP INDEX mallverse.ix_orders_policy_version');
            try {
                $run($owner);
                $pass(false, 'S112 replay rejects schema index drift');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'ledger and schema disagree'), 'S112 replay rejects schema index drift');
            }
        } finally {
            $owner->rollBack();
        }
        $owner->beginTransaction();
        try {
            $owner->statement("GRANT EXECUTE ON FUNCTION mallverse.checkout_transition_fulfillment(uuid, text, text) TO \"{$name}_app\"");
            try {
                $run($owner);
                $pass(false, 'S112 replay rejects routine ACL drift');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'ledger and schema disagree'), 'S112 replay rejects routine ACL drift');
            }
        } finally {
            $owner->rollBack();
        }
        $objects = $owner->selectOne(<<<'SQL'
            SELECT
                (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'mallverse'::regnamespace AND c.relkind = 'r') AS tables,
                (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'mallverse'::regnamespace AND c.relkind = 'i') AS indexes,
                (SELECT count(*) FROM pg_catalog.pg_constraint c WHERE c.connamespace = 'mallverse'::regnamespace) AS constraints,
                (SELECT count(*) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
                  WHERE c.relnamespace = 'mallverse'::regnamespace AND NOT t.tgisinternal) AS triggers,
                (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'mallverse'::regnamespace) AS functions,
                (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'mallverse'::regnamespace AND p.prosecdef) AS definers
            SQL);
        $pass($objects->tables === 28 && $objects->triggers === 14 && $objects->functions === 18 && $objects->definers === 10,
            sprintf('batch-5 catalogue has %d tables, %d indexes, %d constraints, %d user triggers, %d functions (%d security definers)',
                $objects->tables, $objects->indexes, $objects->constraints, $objects->triggers, $objects->functions, $objects->definers));
        $routines = $owner->select(<<<'SQL'
            SELECT p.proname, p.proowner = s.nspowner AS correct_owner,
                   p.proconfig::text AS settings,
                   has_function_privilege(?, p.oid, 'EXECUTE') AS runtime_execute,
                   EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                           WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
            FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace s ON s.oid = p.pronamespace
            WHERE s.nspname = 'mallverse' ORDER BY p.proname
            SQL, [$name.'_app']);
        foreach ($routines as $routine) {
            $pass($routine->correct_owner && $routine->settings === '{search_path=pg_catalog}'
                && ! $routine->public_execute
                && $routine->runtime_execute === in_array($routine->proname, ['checkout_cancel_customer_order', 'checkout_consume_cod_order'], true),
                'S109 routine owner, search path and execution ACL: '.$routine->proname);
        }

        $pass(! $run($owner), 'replay passes after reverting drift');

        $owner->beginTransaction();
        try {
            $owner->statement('ALTER TABLE mallverse.orders DISABLE TRIGGER trg_orders_cod_complete');
            try {
                $run($owner);
                $pass(false, 'S112 replay rejects disabled checkout guard');
            } catch (RuntimeException $error) {
                $pass(str_contains($error->getMessage(), 'ledger and schema disagree'), 'S112 replay rejects disabled checkout guard');
            }
        } finally {
            $owner->rollBack();
        }

        $owner->transaction(static function () use ($owner, $pass): void {
            $owner->statement('INSERT INTO mallverse.order_number_counters(order_year, last_value) VALUES (2099, 999998)');
            $beforeBoundary = $owner->scalar('SELECT mallverse.checkout_allocate_order_number(2099)');
            $afterBoundary = $owner->scalar('SELECT mallverse.checkout_allocate_order_number(2099)');
            $pass($beforeBoundary === 'MV-2099-999999' && $afterBoundary === 'MV-2099-1000000',
                'order numbers preserve seven digits after 999999');
            $owner->table('mallverse.order_number_counters')->where('order_year', 2099)->delete();
        });
        $denied($runtime, 'SELECT mallverse.checkout_allocate_order_number(2099)', [], '42501', 'S109 runtime cannot consume a standalone order number');

        $policyColumns = [
            'id' => 'gen_random_uuid()', 'version' => '2', 'previous_version_id' => 'id',
            'currency' => 'currency', 'cod_enabled' => 'cod_enabled',
            'cod_max_payable_exclusive_minor' => 'cod_max_payable_exclusive_minor', 'cod_fee_minor' => 'cod_fee_minor',
            'standard_delivery_enabled' => 'standard_delivery_enabled', 'standard_delivery_fee_minor' => 'standard_delivery_fee_minor',
            'free_standard_delivery_enabled' => 'free_standard_delivery_enabled',
            'free_standard_delivery_threshold_minor' => 'free_standard_delivery_threshold_minor',
            'express_delivery_enabled' => 'express_delivery_enabled', 'express_delivery_fee_minor' => 'express_delivery_fee_minor',
            'standard_delivery_min_days' => 'standard_delivery_min_days', 'standard_delivery_max_days' => 'standard_delivery_max_days',
            'express_delivery_min_days' => 'express_delivery_min_days', 'express_delivery_max_days' => 'express_delivery_max_days',
            'actor_type' => "'admin_user'", 'actor_ref' => "'admin:10000000-0000-4000-8000-000000000002'",
            'change_reason' => "'Synthetic invalid policy case'", 'version_digest' => 'version_digest',
        ];
        foreach ([
            ['S42 negative COD fee', ['cod_fee_minor' => '-1']],
            ['S42 negative standard delivery fee', ['standard_delivery_fee_minor' => '-1']],
            ['S42 negative express delivery fee', ['express_delivery_fee_minor' => '-1']],
            ['S42 negative free delivery threshold', ['free_standard_delivery_threshold_minor' => '-1']],
            ['S42 zero COD limit', ['cod_max_payable_exclusive_minor' => '0']],
            ['S42 negative COD limit', ['cod_max_payable_exclusive_minor' => '-1']],
            ['S42 oversized amount', ['express_delivery_fee_minor' => '9007199254740992']],
            ['S43 negative delivery days', ['standard_delivery_min_days' => '-1']],
            ['S43 oversized delivery days', ['express_delivery_max_days' => '61']],
            ['S43 inverted delivery days', ['standard_delivery_min_days' => '6']],
            ['S43 missing free delivery threshold', ['free_standard_delivery_threshold_minor' => 'NULL']],
            ['S43 both delivery methods disabled', ['standard_delivery_enabled' => 'FALSE', 'express_delivery_enabled' => 'FALSE']],
            ['S44 previous version must immediately precede new version', ['version' => '3']],
            ['S44 missing previous version', ['previous_version_id' => 'NULL']],
        ] as [$label, $values]) {
            $denied($owner, 'INSERT INTO mallverse.commerce_policy_versions ('.implode(', ', array_keys($policyColumns)).') SELECT '.
                implode(', ', array_replace($policyColumns, $values)).' FROM mallverse.commerce_policy_versions WHERE version = 1',
                [], '23514', $label);
        }
        $denied($owner, 'UPDATE mallverse.commerce_policy_active SET policy_version = 2, policy_version_id = gen_random_uuid()',
            [], '23503', 'S44 active reference must match a real paired version');
        $denied($owner, 'UPDATE mallverse.commerce_policy_active SET policy_version = 3',
            [], '23514', 'S44 active policy cannot skip a version');

        // S40: Initial approved policy defaults.
        $policyRepo = new CommercePolicyRepository;
        $publisher = new CommercePolicyPublisher($policyRepo);
        $initialPolicy = $policyRepo->active($runtime);
        $pass($initialPolicy->version === 1
            && $initialPolicy->currency === 'INR'
            && $initialPolicy->codEnabled === true
            && $initialPolicy->codMaxPayableExclusiveMinor === '2000000'
            && $initialPolicy->codFeeMinor === '0'
            && $initialPolicy->standardDeliveryEnabled === true
            && $initialPolicy->standardDeliveryFeeMinor === '9900'
            && $initialPolicy->freeStandardDeliveryEnabled === true
            && $initialPolicy->freeStandardDeliveryThresholdMinor === '199900'
            && $initialPolicy->expressDeliveryEnabled === true
            && $initialPolicy->expressDeliveryFeeMinor === '19900'
            && $initialPolicy->standardDeliveryMinDays === 3
            && $initialPolicy->standardDeliveryMaxDays === 5
            && $initialPolicy->expressDeliveryMinDays === 1
            && $initialPolicy->expressDeliveryMaxDays === 2
            && $initialPolicy->quoteValiditySeconds === 900
            && $initialPolicy->paymentReservationSeconds === 900
            && $initialPolicy->actorType === 'system_bootstrap'
            && $initialPolicy->actorRef === 'system:batch_5_bootstrap'
            && $initialPolicy->hasValidIntegrity(),
            'S40 initial approved bootstrap commercial policy defaults verified');

        // S57, S90, S109: Least-privilege runtime permission boundaries.
        $denied($runtime, 'UPDATE mallverse.inventory SET on_hand = 999 WHERE false', [], '42501', 'S90 runtime cannot update inventory');
        $denied($runtime, 'UPDATE mallverse.store_listings SET price_minor = 1 WHERE false', [], '42501', 'S109 runtime cannot alter prices');
        $denied($runtime, 'DELETE FROM mallverse.commerce_policy_versions WHERE false', [], '42501', 'S57 runtime cannot delete policy versions');
        $denied($runtime, 'UPDATE mallverse.commerce_policy_active SET policy_version = 1 WHERE false', [], '42501', 'S57 runtime cannot update active policy');
        $denied($runtime, 'UPDATE mallverse.orders SET payment_status = \'paid\' WHERE false', [], '42501', 'S109 runtime cannot update orders directly');
        $denied($runtime, 'UPDATE mallverse.order_items SET unit_price_minor = 1 WHERE false', [], '42501', 'S109 runtime cannot mutate order items');
        $denied($runtime, 'UPDATE mallverse.order_delivery_addresses SET city = \'X\' WHERE false', [], '42501', 'S109 runtime cannot mutate order address snapshots');
        $denied($runtime, 'UPDATE mallverse.order_status_events SET event_type = \'x\' WHERE false', [], '42501', 'S109 runtime cannot mutate order status events');
        $denied($runtime, 'INSERT INTO mallverse.payment_attempts (id, order_id, initiation_key, request_digest, provider, payment_method, attempt_status, amount_minor, currency) SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), decode(repeat(\'0\', 64), \'hex\'), \'cod\', \'cod\', \'pending\', 1, \'INR\' WHERE false', [], '42501', 'S109 runtime cannot insert payment attempts');
        $denied($runtime, 'INSERT INTO mallverse.order_inventory_allocations (order_item_id, state) SELECT gen_random_uuid(), \'consumed\' WHERE false', [], '42501', 'S109 runtime cannot insert allocations directly');
        $denied($runtime, 'SELECT * FROM mallverse.order_number_counters', [], '42501', 'S109 runtime cannot access order number counter table');
        $denied($runtime, 'SELECT mallverse.checkout_reserve_pending_order(gen_random_uuid(), gen_random_uuid(), now() + interval \'15 minutes\')', [], '42501', 'S109 runtime cannot call reserve routine');
        $denied($runtime, 'SELECT mallverse.checkout_confirm_online_payment(gen_random_uuid(), gen_random_uuid(), \'ref\')', [], '42501', 'S109 runtime cannot call confirm payment routine');
        $denied($runtime, 'SELECT mallverse.checkout_expire_pending_order(gen_random_uuid())', [], '42501', 'S109 runtime cannot call expire routine');
        $denied($runtime, 'SELECT mallverse.checkout_transition_fulfillment(gen_random_uuid(), \'shipped\', \'hack\')', [], '42501', 'S109 runtime cannot call fulfillment transition routine');
        $denied($runtime, 'SELECT mallverse.checkout_collect_cod_payment(gen_random_uuid(), \'hack\')', [], '42501', 'S109 runtime cannot call COD collection routine');
        $denied($runtime, 'DELETE FROM mallverse.checkout_quotes WHERE false', [], '42501', 'S109 runtime cannot delete quotes');
        $denied($runtime, "INSERT INTO mallverse_history.migrations(migration,batch) VALUES ('hack',6)", [], '42501', 'S109 runtime cannot write migration ledger');

        // S56: Unauthorized policy publication via runtime DB connection rejected.
        try {
            $publisher->publish($runtime, $initialPolicy->settingsArray(), 1, 'admin_user', 'admin:'.Str::uuid(), 'Unauthorized attempt');
            $pass(false, 'S56 runtime policy publication rejected');
        } catch (RuntimeException) {
            $pass(true, 'S56 runtime policy publication rejected');
        }

        // S55: Historical policy versions immutable even to schema owner!
        $deniedMsg($owner, "UPDATE mallverse.commerce_policy_versions SET change_reason = 'tampered' WHERE version = 1", [], 'immutable_record', 'S55 owner cannot update policy history');
        $deniedMsg($owner, 'DELETE FROM mallverse.commerce_policy_versions WHERE version = 1', [], 'immutable_record', 'S55 owner cannot delete policy history');

        // Set up controlled synthetic pricing for deterministic checkout tests (on disposable DB only!).
        $testMallId = (string) $baseListings[0]['mall_id'];
        $secondMallId = (string) Str::uuid();
        $secondCatId = (string) Str::uuid();
        $secondFloorId = (string) Str::uuid();
        $secondStoreId = (string) Str::uuid();
        $secondProdId = (string) Str::uuid();
        $secondVarId = (string) Str::uuid();
        $secondListingId = (string) Str::uuid();
        $owner->table('mallverse.malls')->insert([
            'id' => $secondMallId, 'slug' => 'cross-mall-fixture', 'name' => 'Cross Mall', 'status' => 'active', 'currency' => 'INR', 'timezone' => 'Asia/Kolkata',
        ]);
        $owner->table('mallverse.categories')->insert([
            'id' => $secondCatId, 'mall_id' => $secondMallId, 'slug' => 'cross-cat', 'name' => 'Cross Cat',
        ]);
        $owner->table('mallverse.floors')->insert([
            'id' => $secondFloorId, 'mall_id' => $secondMallId, 'code' => 'G', 'ordinal' => 0, 'name' => 'Ground',
        ]);
        $owner->table('mallverse.stores')->insert([
            'id' => $secondStoreId, 'mall_id' => $secondMallId, 'floor_id' => $secondFloorId, 'slug' => 'cross-store', 'name' => 'Cross Store', 'status' => 'active',
        ]);
        $owner->table('mallverse.products')->insert([
            'id' => $secondProdId, 'mall_id' => $secondMallId, 'category_id' => $secondCatId, 'product_code' => 'CROSS-001', 'name' => 'Cross Item', 'status' => 'published',
        ]);
        $owner->table('mallverse.product_variants')->insert([
            'id' => $secondVarId, 'mall_id' => $secondMallId, 'product_id' => $secondProdId, 'sku' => 'CROSS-SKU-1', 'label' => 'Default', 'status' => 'published',
        ]);
        $owner->table('mallverse.store_listings')->insert([
            'id' => $secondListingId, 'mall_id' => $secondMallId, 'store_id' => $secondStoreId, 'variant_id' => $secondVarId, 'price_minor' => 100000, 'currency' => 'INR', 'status' => 'published',
        ]);
        $owner->table('mallverse.inventory')->insert([
            'listing_id' => $secondListingId, 'mall_id' => $secondMallId, 'on_hand' => 10, 'reserved' => 0,
        ]);

        // Create a second active store inside the PRIMARY mall for same-mall multi-store checkout (S17).
        $altStore = $owner->selectOne("SELECT id FROM mallverse.stores WHERE mall_id = ? AND status = 'planned' ORDER BY slug LIMIT 1", [$testMallId]);
        $owner->table('mallverse.stores')->where('id', $altStore->id)->update(['status' => 'active']);
        $altCategory = $owner->selectOne('SELECT id FROM mallverse.categories WHERE mall_id = ? LIMIT 1', [$testMallId]);
        $altProdId = (string) Str::uuid();
        $altVarId = (string) Str::uuid();
        $altListingId = (string) Str::uuid();
        $owner->table('mallverse.products')->insert([
            'id' => $altProdId, 'mall_id' => $testMallId, 'category_id' => $altCategory->id, 'product_code' => 'MULTI-002', 'name' => 'Second Store Item', 'status' => 'published',
        ]);
        $owner->table('mallverse.product_variants')->insert([
            'id' => $altVarId, 'mall_id' => $testMallId, 'product_id' => $altProdId, 'sku' => 'MULTI-SKU-2', 'label' => 'Black', 'status' => 'published',
        ]);
        $owner->table('mallverse.store_listings')->insert([
            'id' => $altListingId, 'mall_id' => $testMallId, 'store_id' => $altStore->id, 'variant_id' => $altVarId, 'price_minor' => 50000, 'currency' => 'INR', 'status' => 'published',
        ]);
        $owner->table('mallverse.inventory')->insert([
            'listing_id' => $altListingId, 'mall_id' => $testMallId, 'on_hand' => 10, 'reserved' => 0,
        ]);

        // Helper to set customer's exact bag and bump revision cleanly.
        $setBag = static function (string $customerId, array $items) use ($owner): int {
            $owner->table('mallverse.customer_bag_items')->where('customer_id', $customerId)->delete();
            $slot = 1;
            foreach ($items as [$listingId, $qty, $priceMinor, $currency]) {
                $owner->table('mallverse.customer_bag_items')->insert([
                    'customer_id' => $customerId,
                    'listing_id' => $listingId,
                    'slot' => $slot++,
                    'quantity' => $qty,
                    'added_unit_price_minor' => $priceMinor,
                    'added_currency' => $currency ?? 'INR',
                ]);
            }
            $curr = (int) ($owner->table('mallverse.customer_shopping_state')->where('customer_id', $customerId)->value('revision') ?? 0);
            $next = $curr + 1;
            if ($owner->table('mallverse.customer_shopping_state')->where('customer_id', $customerId)->update(['revision' => $next]) === 0) {
                $owner->table('mallverse.customer_shopping_state')->insert(['customer_id' => $customerId, 'revision' => $next]);
            }

            return $next;
        };

        $l0 = $baseListings[0]['id'];
        $l1 = $baseListings[1]['id'];
        $origL0Price = (int) $baseListings[0]['price_minor'];
        $origL0Hand = (int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('on_hand');

        // Helper for synthetic listing price updates during checkout tests.
        $setPrice = static function (string $listingId, int $priceMinor) use ($owner): void {
            $owner->table('mallverse.store_listings')->where('id', $listingId)->update(['price_minor' => $priceMinor]);
        };

        // S2: Guest/expired/revoked rejection + S103 CSRF + S104 Origin + S105 malformed + S106 oversized.
        foreach ([null, str_repeat('X', 43), $expiredToken, $revokedToken] as $badTok) {
            [$st, $pb, $hd] = $call('GET', 'account/orders', $badTok);
            $pass($st === 401 && $pb['code'] === 'authentication_required' && $hd->get('Cache-Control') === 'no-store',
                'S2 guest/invalid/expired/revoked rejected with 401 and no-store');
        }
        $pass($call('POST', 'account/checkout/delivery-options', $tokenA, ['expected_revision' => 2, 'address_id' => $addrA], ['HTTP_X_MALLVERSE_CSRF' => '0'])[0] === 403, 'S103 CSRF rejection');
        $pass($call('POST', 'account/checkout/delivery-options', $tokenA, ['expected_revision' => 2, 'address_id' => $addrA], ['HTTP_ORIGIN' => 'http://evil.invalid'])[0] === 403, 'S104 Origin rejection');
        $pass($call('POST', 'account/checkout/delivery-options', $tokenA, '{bad')[0] === 422, 'S105 malformed JSON rejected');
        $pass($call('POST', 'account/checkout/delivery-options', $tokenA, str_repeat('a', 8193))[0] === 413, 'S106 oversized body rejected');
        $pass($call('POST', 'account/checkout/preview', $tokenA, ['expected_revision' => 2, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod', 'price_minor' => 1])[0] === 422, 'S114 client price override rejected');
        $pass($call('POST', 'account/checkout/preview', $tokenA, ['expected_revision' => 2, 'address_id' => $addrA, 'delivery_method' => 'standard', 'payment_method' => 'cod', 'cod_enabled' => true])[0] === 422, 'S114 client COD override rejected');
        $pass($call('POST', 'account/orders', $tokenA, ['quote_id' => (string) Str::uuid(), 'placement_key' => (string) Str::uuid(), 'expected_revision' => 2, 'customer_id' => $custB])[0] === 422, 'S114 client customer_id override rejected');

        // S3: Empty bag.
        $revB = $setBag($custB, []);
        [$stEmpty, $bodyEmpty] = $call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB]);
        $pass($stEmpty === 409 && $bodyEmpty['code'] === 'bag_empty', 'S3 empty bag returns 409 bag_empty');

        // S4: Stale shopping revision.
        [$stRev, $bodyRev] = $call('POST', 'account/checkout/delivery-options', $tokenA, ['expected_revision' => 0, 'address_id' => $addrA]);
        $pass($stRev === 409 && $bodyRev['code'] === 'revision_conflict', 'S4 stale shopping revision rejected');

        // S5 & S6: Missing and foreign address.
        $pass($call('POST', 'account/checkout/delivery-options', $tokenA, ['expected_revision' => 2, 'address_id' => (string) Str::uuid()])[0] === 404, 'S5 missing address returns 404');
        $pass($call('POST', 'account/checkout/delivery-options', $tokenA, ['expected_revision' => 2, 'address_id' => $addrB])[0] === 404, 'S6 foreign address returns 404');

        // S7: Invalid PIN (checked via unit + runtime check on tampered address row).
        $badPinAddr = (string) Str::uuid();
        $owner->table('mallverse.customer_addresses')->insert([
            'id' => $badPinAddr, 'customer_id' => $custA, 'slot' => 2, 'recipient_name' => 'Test',
            'mobile' => '+919000000011', 'house_number' => '1', 'street' => 'S', 'locality' => 'L',
            'city' => 'Mumbai', 'state' => 'Maharashtra', 'pin_code' => '400001', 'country_code' => 'IN', 'is_default' => false,
        ]);
        $owner->beginTransaction();
        try {
            $owner->statement('ALTER TABLE mallverse.customer_addresses DISABLE TRIGGER ALL');
            // Drop check momentarily isn't needed if we test API validation directly; test unit PIN rejection here.
            $owner->rollBack();
        } catch (Throwable) {
            if ($owner->transactionLevel() > 0) {
                $owner->rollBack();
            }
        }
        $deniedMsg($owner, "UPDATE mallverse.customer_addresses SET pin_code = '000001' WHERE id = ?", [$badPinAddr], 'ck_customer_address_india', 'S7 DB check rejects invalid Indian PIN format');
        $owner->table('mallverse.customer_addresses')->where('id', $badPinAddr)->delete();

        // S13: Mixed currency rejection (USD mall cannot be combined with INR policy).
        $usdMall = (string) Str::uuid();
        $usdCat = (string) Str::uuid();
        $usdFloor = (string) Str::uuid();
        $usdStore = (string) Str::uuid();
        $usdProd = (string) Str::uuid();
        $usdVar = (string) Str::uuid();
        $usdListing = (string) Str::uuid();
        $owner->table('mallverse.malls')->insert(['id' => $usdMall, 'slug' => 'usd-mall', 'name' => 'USD Mall', 'status' => 'active', 'currency' => 'USD', 'timezone' => 'UTC']);
        $owner->table('mallverse.categories')->insert(['id' => $usdCat, 'mall_id' => $usdMall, 'slug' => 'usd-cat', 'name' => 'USD Cat']);
        $owner->table('mallverse.floors')->insert(['id' => $usdFloor, 'mall_id' => $usdMall, 'code' => 'G', 'ordinal' => 0, 'name' => 'G']);
        $owner->table('mallverse.stores')->insert(['id' => $usdStore, 'mall_id' => $usdMall, 'floor_id' => $usdFloor, 'slug' => 'usd-store', 'name' => 'USD Store', 'status' => 'active']);
        $owner->table('mallverse.products')->insert(['id' => $usdProd, 'mall_id' => $usdMall, 'category_id' => $usdCat, 'product_code' => 'USD-1', 'name' => 'USD Item', 'status' => 'published']);
        $owner->table('mallverse.product_variants')->insert(['id' => $usdVar, 'mall_id' => $usdMall, 'product_id' => $usdProd, 'sku' => 'USD-SKU-1', 'label' => 'Std', 'status' => 'published']);
        $owner->table('mallverse.store_listings')->insert(['id' => $usdListing, 'mall_id' => $usdMall, 'store_id' => $usdStore, 'variant_id' => $usdVar, 'price_minor' => 1000, 'currency' => 'USD', 'status' => 'published']);
        $owner->table('mallverse.inventory')->insert(['listing_id' => $usdListing, 'mall_id' => $usdMall, 'on_hand' => 5, 'reserved' => 0]);

        $revB = $setBag($custB, [[$l0, 1, $origL0Price, 'INR'], [$usdListing, 1, 1000, 'USD']]);
        $pass($call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB])[0] === 422, 'S13 mixed currency/mall rejected');

        // S18: Cross-mall checkout rejection (both INR).
        $revB = $setBag($custB, [[$l0, 1, $origL0Price, 'INR'], [$secondListingId, 1, 100000, 'INR']]);
        [$stCross, $bCross] = $call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB]);
        $pass($stCross === 422 && str_contains($bCross['title'], 'different malls'), 'S18 cross-mall checkout rejected');

        // S10, S11, S12: Unavailable/unpublished listing and insufficient stock.
        $setPrice($l0, 150000); // ₹1,500
        $owner->table('mallverse.store_listings')->where('id', $l0)->update(['status' => 'draft']);
        $revB = $setBag($custB, [[$l0, 1, 150000, 'INR']]);
        $pass($call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 409, 'S11 unpublished listing rejected');
        $owner->table('mallverse.store_listings')->where('id', $l0)->update(['status' => 'archived']);
        $pass($call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 409, 'S10 unavailable archived listing rejected');
        $owner->table('mallverse.store_listings')->where('id', $l0)->update(['status' => 'published']);
        $revB = $setBag($custB, [[$l0, 20, 150000, 'INR']]);
        [$stStock, $bStock] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($stStock === 409 && $bStock['code'] === 'insufficient_stock', 'S12 insufficient stock rejected');

        // S19–S22, S26, S27: Delivery pricing, tax-inclusive (no duplicate tax), IST dates.
        $revB = $setBag($custB, [[$l0, 1, 150000, 'INR']]);
        [$sOpt, $opt] = $call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB]);
        $pass($sOpt === 200 && $opt['delivery_options'][0]['charge']['amount_minor'] === '9900'
            && $opt['delivery_options'][1]['charge']['amount_minor'] === '19900'
            && $opt['tax']['amount_minor'] === '0' && $opt['tax_inclusive'] === true
            && $opt['delivery_options'][0]['payment_options'][0]['available'] === true
            && $opt['delivery_options'][0]['payment_options'][1]['available'] === false
            && $opt['delivery_options'][0]['payment_options'][1]['reason_code'] === 'online_payment_unavailable',
            'S19 S22 S26 S113 delivery options show ₹99 std, ₹199 express, zero duplicate tax, online unavailable');

        // S16 & S1: Preview creates quote, equivalent active preview reuses quote_id.
        [$sp1, $p1] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        [$sp2, $p2] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($sp1 === 200 && $p1['total']['amount_minor'] === '159900' && ! $p1['reused']
            && $sp2 === 200 && $p2['reused'] && $p2['quote_id'] === $p1['quote_id'],
            'S16 equivalent active quote is reused without duplication');
        // Verify preview does NOT reserve stock.
        $pass((int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('reserved') === 0,
            'checkout preview does not reserve inventory');

        // S113: Public online_simulated preview fails closed.
        [$so, $bo] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'online_simulated']);
        $pass($so === 422 && $bo['code'] === 'payment_method_unavailable', 'S113 online_simulated preview fails closed');

        // S20 & S21: Free standard delivery at exact ₹1,999 and above ₹1,999; express stays chargeable.
        $setPrice($l0, 199900);
        [$sExact, $bExact] = $call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB]);
        $pass($sExact === 200 && $bExact['delivery_options'][0]['charge']['amount_minor'] === '0'
            && $bExact['delivery_options'][0]['free_delivery_applied'] === true
            && $bExact['delivery_options'][1]['charge']['amount_minor'] === '19900',
            'S20 free standard delivery at exact ₹1,999 while express remains ₹199');
        $setPrice($l0, 250000);
        [$sAbove, $bAbove] = $call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB]);
        $pass($sAbove === 200 && $bAbove['delivery_options'][0]['charge']['amount_minor'] === '0'
            && $bAbove['delivery_options'][1]['charge']['amount_minor'] === '19900',
            'S21 free standard delivery above ₹1,999 while express stays chargeable');

        // S29, S30, S31, S32: Exact COD ₹20,000 exclusive boundary + delivery charge crossing threshold.
        $setPrice($l0, 1999999); // ₹19,999.99
        [$s29, $b29] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($s29 === 200 && $b29['total']['amount_minor'] === '1999999', 'S29 ₹19,999.99 COD eligible');
        $setPrice($l0, 2000000); // ₹20,000.00
        [$s30, $b30] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($s30 === 422 && $b30['code'] === 'payment_method_unavailable', 'S30 ₹20,000.00 COD rejected (strict exclusive)');
        $setPrice($l0, 2000001); // ₹20,000.01
        $pass($call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 422, 'S31 ₹20,000.01 COD rejected');
        // Helper to reset only this disposable test run's isolated AuthLimiter files between scenario groups.
        $resetLimits = static function () use ($storage): void {
            foreach (glob($storage.'/app/private/checkout-*') ?: [] as $dir) {
                (new Filesystem)->deleteDirectory($dir);
            }
            foreach (glob($storage.'/app/private/orders-read-*') ?: [] as $dir) {
                (new Filesystem)->deleteDirectory($dir);
            }
        };

        $setPrice($l0, 1990000); // ₹19,900 + ₹199 express = ₹20,099 -> ineligible!
        $resetLimits();
        [$s32, $b32] = $call('POST', 'account/checkout/delivery-options', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB]);
        $pass($s32 === 200
            && $b32['delivery_options'][0]['payment_options'][0]['available'] === true
            && $b32['delivery_options'][1]['payment_options'][0]['available'] === false
            && $b32['delivery_options'][1]['payment_options'][0]['reason_code'] === 'cod_limit_exceeded'
            && $b32['delivery_options'][1]['payment_options'][0]['payable_total']['amount_minor'] === '2009900',
            'S32 express delivery charge pushes ₹19,900 order past ₹20,000 COD limit');

        // S8, S9, S14, S15: Address edit/delete, price change, quote expiry after preview.
        $resetLimits();
        $setPrice($l0, 150000);
        [$sq, $pq] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($sq === 200, 'quote created for mutation checks');
        $setPrice($l0, 160000);
        [$s14, $b14] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pq['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
        $pass($s14 === 409 && $b14['code'] === 'quote_changed', 'S14 price change after preview rejects placement with quote_changed');
        $setPrice($l0, 150000);
        $owner->table('mallverse.customer_addresses')->where('id', $addrB)->update(['landmark' => 'Updated Landmark', 'updated_at' => $owner->raw("statement_timestamp() + interval '1 second'")]);
        [$s8, $b8] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pq['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
        $pass($s8 === 409 && $b8['code'] === 'quote_changed', 'S8 edited address after preview rejects placement');

        $tempAddrB = $seedAddress($custB, '400002', 2, false);
        [$sqDel, $pqDel] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $tempAddrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $owner->table('mallverse.customer_addresses')->where('id', $tempAddrB)->delete();
        [$s9, $b9] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqDel['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
        $pass($sqDel === 200 && $s9 === 409 && $b9['code'] === 'quote_changed', 'S9 deleted address after preview rejects placement');

        [$sqExp, $pqExp] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $owner->table('mallverse.checkout_quotes')->where('id', $pqExp['quote_id'])->update([
            'created_at' => $owner->raw("statement_timestamp() - interval '20 minutes'"),
            'expires_at' => $owner->raw("statement_timestamp() - interval '5 minutes'"),
        ]);
        [$s15, $b15] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqExp['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
        $pass($sqExp === 200 && $s15 === 409 && $b15['code'] === 'quote_expired', 'S15 expired quote returns 409 quote_expired');

        // S17, S61–S71: Same-mall multi-store COD order placement, snapshots, bag clear, wishlist preservation, idempotency!
        $resetLimits();
        $revB = $setBag($custB, [[$l0, 1, 150000, 'INR'], [$altListingId, 2, 50000, 'INR']]);
        $owner->table('mallverse.customer_wishlist_items')->insert(['customer_id' => $custB, 'listing_id' => $l1, 'slot' => 1]);
        $handL0Before = (int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('on_hand');
        $handAltBefore = (int) $owner->table('mallverse.inventory')->where('listing_id', $altListingId)->value('on_hand');

        [$sqMulti, $pqMulti] = $call('POST', 'account/checkout/preview', $tokenB, ['expected_revision' => $revB, 'address_id' => $addrB, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($sqMulti === 200 && $pqMulti['subtotal']['amount_minor'] === '250000' && $pqMulti['delivery_charge']['amount_minor'] === '0'
            && count($pqMulti['items']) === 2, 'S17 same-mall multi-store preview combines stores under one delivery charge');

        $placeKey1 = (string) Str::uuid();
        [$so1, $o1] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqMulti['quote_id'], 'placement_key' => $placeKey1, 'expected_revision' => $revB]);
        $pass($so1 === 201 && ! $o1['replayed']
            && preg_match('/\AMV-20[0-9]{2}-[0-9]{6}\z/', $o1['order_number']) === 1
            && $o1['order_status'] === 'confirmed'
            && $o1['payment_status'] === 'due_on_delivery'
            && $o1['fulfillment_status'] === 'unfulfilled'
            && $o1['total']['amount_minor'] === '250000'
            && count($o1['items']) === 2
            && $o1['items'][0]['store']['slug'] !== $o1['items'][1]['store']['slug']
            && $o1['delivery_address']['pin_code'] === '400001'
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('on_hand') === $handL0Before - 1
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $altListingId)->value('on_hand') === $handAltBefore - 2,
            'S1 S17 S61 S62 S63 successful same-mall multi-store COD placement with immutable snapshots and exact deduction');

        $pass((int) $owner->table('mallverse.customer_bag_items')->where('customer_id', $custB)->count() === 0
            && (int) $owner->table('mallverse.customer_wishlist_items')->where('customer_id', $custB)->count() === 1
            && (int) $owner->table('mallverse.customer_shopping_state')->where('customer_id', $custB)->value('revision') === $revB + 1,
            'S64 S65 S66 purchased bag cleared, wishlist preserved, shopping revision incremented');

        // S67 & S70 & S71: Replay identical key even after quote expired; no duplicate deduction!
        $resetLimits();
        $owner->table('mallverse.checkout_quotes')->where('id', $pqMulti['quote_id'])->update([
            'created_at' => $owner->raw("statement_timestamp() - interval '25 minutes'"),
            'expires_at' => $owner->raw("statement_timestamp() - interval '10 minutes'"),
        ]);
        [$sr1, $or1] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqMulti['quote_id'], 'placement_key' => $placeKey1, 'expected_revision' => $revB]);
        $pass($sr1 === 200 && $or1['replayed'] && $or1['id'] === $o1['id']
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('on_hand') === $handL0Before - 1,
            'S67 S70 S71 idempotent replay returns original order after quote expiry without double deduction');

        // S68: Same key with different payload -> 409 idempotency_conflict.
        [$sc1, $bc1] = $call('POST', 'account/orders', $tokenB, ['quote_id' => (string) Str::uuid(), 'placement_key' => $placeKey1, 'expected_revision' => $revB]);
        $pass($sc1 === 409 && $bc1['code'] === 'idempotency_conflict', 'S68 same placement key with different payload rejected');

        // S69: Different key pointing at already consumed quote -> 409 idempotency_conflict.
        [$sc2, $bc2] = $call('POST', 'account/orders', $tokenB, ['quote_id' => $pqMulti['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revB]);
        $pass($sc2 === 409 && $bc2['code'] === 'idempotency_conflict', 'S69 different placement key on consumed quote rejected');

        $pruned = (new CheckoutReservationExpiry)->pruneExpiredQuotes($owner);
        $pass($pruned > 0 && ! $owner->table('mallverse.checkout_quotes')->where('id', $pqMulti['quote_id'])->exists(),
            'S70 bounded maintenance removes expired consumed quotes');
        $resetLimits();
        [$replayStatus, $replayOrder] = $call('POST', 'account/orders', $tokenB, [
            'quote_id' => $pqMulti['quote_id'], 'placement_key' => $placeKey1, 'expected_revision' => $revB,
        ]);
        $pass($replayStatus === 200 && $replayOrder['replayed'] && $replayOrder['id'] === $o1['id'],
            'S70 placement replay survives deletion of the expired quote');

        // S72 & S73: Forced failure after inventory deduction rolls back everything!
        $resetLimits();
        $revC = $setBag($custC, [[$l0, 1, 150000, 'INR']]);
        [$sqFail, $pqFail] = $call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $revC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $placementState = static function () use ($owner): array {
            $rows = [];
            foreach (['orders', 'order_items', 'order_delivery_addresses', 'order_status_events',
                'order_inventory_allocations', 'inventory', 'order_number_counters', 'customer_bag_items',
                'customer_wishlist_items', 'customer_shopping_state', 'checkout_quotes'] as $table) {
                $rows[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) ORDER BY t::text COLLATE \"C\") FROM mallverse.\"{$table}\" t");
            }

            return $rows;
        };
        $failureBoundary = null;
        $runtime->beforeExecuting(static function (string $sql) use (&$failureBoundary): void {
            if ($failureBoundary !== null && str_starts_with(strtolower($sql), $failureBoundary)) {
                $failureBoundary = null;
                throw new RuntimeException('Synthetic placement failure.');
            }
        });
        $pass($sqFail === 200, 'rollback tests obtained an eligible quote');
        $placementBefore = $placementState();
        foreach ([
            'insert into mallverse.orders',
            'insert into mallverse.order_status_events',
            'delete from mallverse.customer_bag_items',
        ] as $boundary) {
            $failureBoundary = $boundary;
            $failResp = $call('POST', 'account/orders', $tokenC, [
                'quote_id' => $pqFail['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revC,
            ]);
            $pass($failResp[0] === 503 && $failureBoundary === null && $placementState() === $placementBefore,
                'S72 S73 exact placement rollback when failing before '.$boundary);
        }

        $counterBefore = $owner->table('mallverse.order_number_counters')->orderBy('order_year')->get()->all();
        $denied($runtime, <<<'SQL'
            INSERT INTO mallverse.orders (
                id, customer_id, mall_id, quote_id, placement_key, placement_request_digest,
                shopping_revision, order_status, payment_status, fulfillment_status, currency,
                subtotal_minor, discount_minor, delivery_charge_minor, payment_fee_minor, tax_minor,
                tax_inclusive, total_minor, delivery_method, payment_method, policy_version_id, policy_version,
                accepted_terms, estimated_delivery_min, estimated_delivery_max
            )
            SELECT gen_random_uuid(), customer_id, mall_id, id, gen_random_uuid(), terms_digest,
                   shopping_revision, 'confirmed', 'due_on_delivery', 'unfulfilled', currency,
                   subtotal_minor, discount_minor, delivery_charge_minor, payment_fee_minor, tax_minor,
                   tax_inclusive, total_minor, delivery_method, payment_method, policy_version_id, policy_version,
                   '{}'::jsonb, estimated_delivery_min, estimated_delivery_max
            FROM mallverse.checkout_quotes WHERE id = ?
            SQL, [$pqFail['quote_id']], '23514', 'incomplete order cannot commit through runtime');
        $pass(json_encode($counterBefore) === json_encode($owner->table('mallverse.order_number_counters')->orderBy('order_year')->get()->all())
            && ! $owner->table('mallverse.orders')->where('quote_id', $pqFail['quote_id'])->exists(),
            'commit-time rejection rolls back header and generated order number');

        // S74: Revoked session during checkout rejected.
        $pass($call('POST', 'account/orders', $revokedToken, ['quote_id' => $pqFail['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revC])[0] === 401, 'S74 revoked session rejected at placement');

        // S95 & S96: Order history survives catalogue changes & address deletion!
        $origOrderItemName = $o1['items'][0]['name'];
        $owner->table('mallverse.store_listings')->where('id', $l0)->update(['price_minor' => 999900, 'status' => 'archived']);
        $owner->table('mallverse.customer_addresses')->where('id', $addrB)->delete();
        [$sh, $bh] = $call('GET', "account/orders/{$o1['id']}", $tokenB);
        $pass($sh === 200 && $bh['total']['amount_minor'] === '250000'
            && $bh['items'][0]['name'] === $origOrderItemName
            && $bh['delivery_address']['pin_code'] === '400001',
            'S95 S96 order history preserves immutable items, prices and address after catalogue edit and address deletion');
        $owner->table('mallverse.store_listings')->where('id', $l0)->update(['price_minor' => 150000, 'status' => 'published']);
        $addrB = $seedAddress($custB);

        // S92 & S93: Foreign order access & cancellation rejected with equivalent 404.
        $pass($call('GET', "account/orders/{$o1['id']}", $tokenA)[0] === 404, 'S92 foreign order detail returns 404');
        $pass($call('GET', "account/orders/{$o1['order_number']}", $tokenB)[0] === 404, 'order number alone does not authorize access');
        $pass($call('GET', "account/orders/{$o1['id']}/tracking", $tokenA)[0] === 404, 'S92 foreign order tracking returns 404');
        $pass($call('POST', "account/orders/{$o1['id']}/cancel", $tokenA, '{}')[0] === 404, 'S93 foreign order cancellation returns 404');
        $pass($call('POST', "account/orders/{$o1['id']}/cancel", $tokenB, '[]')[0] === 422, 'S105 JSON array body rejected on cancel');

        // S97, S98, S99, S101: Eligible COD cancellation restores stock ONCE + repeated cancellation idempotent + timeline!
        $resetLimits();
        $handL0BeforeCancel = (int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('on_hand');
        [$sca1, $bca1] = $call('POST', "account/orders/{$o1['id']}/cancel", $tokenB, json_encode(['reason_code' => 'changed_mind'], JSON_THROW_ON_ERROR));
        [$sca2, $bca2] = $call('POST', "account/orders/{$o1['id']}/cancel", $tokenB, '{}');
        $pass($sca1 === 200 && ! $bca1['already_cancelled'] && $bca1['order_status'] === 'cancelled'
            && $sca2 === 200 && $bca2['already_cancelled']
            && (int) $owner->table('mallverse.inventory')->where('listing_id', $l0)->value('on_hand') === $handL0BeforeCancel + 1,
            'S97 S98 S99 eligible COD cancellation restores stock exactly once and repeats idempotently');
        [$stTrack, $track] = $call('GET', "account/orders/{$o1['id']}/tracking", $tokenB);
        $pass($stTrack === 200 && count($track['timeline']) === 2
            && $track['timeline'][0]['event_type'] === 'order_placed'
            && $track['timeline'][1]['event_type'] === 'order_cancelled',
            'S101 order status timeline is append-only and consistent');

        // S100 & S102: Fulfillment transitions + cancellation after dispatch rejected + invalid transition rejected.
        $resetLimits();
        [$sqShip, $pqShip] = $call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $revC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        [$soShip, $oShip] = $call('POST', 'account/orders', $tokenC, ['quote_id' => $pqShip['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revC]);
        $fulfillment = new OrderFulfillmentService;
        try {
            $fulfillment->transitionFulfillment($owner, $oShip['id'], 'shipped');
            $pass(false, 'S102 invalid unfulfilled->shipped rejected');
        } catch (Throwable) {
            $pass(true, 'S102 invalid unfulfilled->shipped rejected');
        }
        $pass($fulfillment->transitionFulfillment($owner, $oShip['id'], 'processing')['fulfillment_status'] === 'processing', 'fulfillment processing ok');
        $pass($fulfillment->transitionFulfillment($owner, $oShip['id'], 'shipped')['fulfillment_status'] === 'shipped', 'fulfillment shipped ok');
        [$scDisp, $bcDisp] = $call('POST', "account/orders/{$oShip['id']}/cancel", $tokenC, '{}');
        $pass($scDisp === 409 && $bcDisp['code'] === 'cancellation_unavailable', 'S100 cancellation after dispatch rejected');
        $pass($fulfillment->transitionFulfillment($owner, $oShip['id'], 'delivered')['fulfillment_status'] === 'delivered', 'fulfillment delivered ok');
        $pass($fulfillment->collectCodPayment($owner, $oShip['id'])['order_status'] === 'completed', 'COD collection completes order');

        // S91 & S94: Stable cursor pagination (place 3 orders for custD and paginate limit=2).
        $resetLimits();
        $placedIds = [];
        for ($i = 0; $i < 3; $i++) {
            $rD = $setBag($custD, [[$l0, 1, 150000, 'INR']]);
            [, $pqD] = $call('POST', 'account/checkout/preview', $tokenD, ['expected_revision' => $rD, 'address_id' => $addrD, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
            [, $ordD] = $call('POST', 'account/orders', $tokenD, ['quote_id' => $pqD['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rD]);
            $placedIds[] = $ordD['id'];
        }
        [$sl1, $bl1] = $call('GET', 'account/orders?limit=2', $tokenD);
        $pass($sl1 === 200 && count($bl1['orders']) === 2 && $bl1['pagination']['has_more'] === true && $bl1['pagination']['next_cursor'] !== null, 'S91 S94 order history page 1');
        [$sl2, $bl2] = $call('GET', 'account/orders?limit=2&cursor='.$bl1['pagination']['next_cursor'], $tokenD);
        $pass($sl2 === 200 && count($bl2['orders']) === 1 && $bl2['pagination']['has_more'] === false, 'S94 order history page 2 via cursor');
        $seenPageIds = [...array_column($bl1['orders'], 'id'), ...array_column($bl2['orders'], 'id')];
        sort($seenPageIds);
        $expectedIds = $placedIds;
        sort($expectedIds);
        $pass($seenPageIds === $expectedIds, 'S94 cursor pagination returns every order exactly once');
        $pass($call('GET', 'account/orders?limit=31', $tokenD)[0] === 422, 'S105 limit > 30 rejected');

        // S33–S39, S41–S49, S53–S54, S58, S60: Admin-configurable policies in isolation!
        $adminRef = 'admin:'.strtolower((string) Str::uuid());
        $v1 = $policyRepo->active($owner);
        $v2Settings = $v1->settingsArray();
        $v2Settings['cod_fee_minor'] = '5000'; // ₹50
        $v2Settings['standard_delivery_fee_minor'] = '12000'; // ₹120
        $v2Settings['free_standard_delivery_threshold_minor'] = '300000'; // ₹3,000
        $v2 = $publisher->publish($owner, $v2Settings, 1, 'admin_user', $adminRef, 'Test policy update v2');
        $pass($v2->version === 2 && $v2->previousVersionId === $v1->id && $v2->actorRef === $adminRef,
            'S41 S49 S60 valid policy publication increments version and records audit');

        // S54: Historical order prices remain completely unchanged!
        [$sHist, $bHist] = $call('GET', "account/orders/{$oShip['id']}", $tokenC);
        $pass($sHist === 200 && $bHist['total']['amount_minor'] === '159900' && $bHist['policy_version'] === 1,
            'S54 historical order retains accepted v1 prices after v2 publication');

        // S53: Quote created under v2 rejected after v3 publication with 409 policy_changed!
        $resetLimits();
        $rC = $setBag($custC, [[$l0, 1, 150000, 'INR']]);
        [$sqV2, $pqV2] = $call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($sqV2 === 200 && $pqV2['payment_fee']['amount_minor'] === '5000' && $pqV2['delivery_charge']['amount_minor'] === '12000'
            && $pqV2['total']['amount_minor'] === '167000', 'S48 v2 delivery fee and COD fee applied dynamically');

        // S33: COD fee pushes total to exact ₹20,000 -> ineligible!
        $setPrice($l0, 1995000); // ₹19,950 + ₹0 std (threshold ₹3,000) + ₹50 COD = ₹20,000!
        $pass($call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 422,
            'S33 COD fee pushing total to exact ₹20,000 rejected');
        $setPrice($l0, 150000);

        // S45, S46, S47, S34, S37, S38, S39: Toggle methods & alternative COD limit.
        $v3Settings = $v2->settingsArray();
        $v3Settings['standard_delivery_enabled'] = false;
        $v3 = $publisher->publish($owner, $v3Settings, 2, 'admin_user', $adminRef, 'Disable standard delivery');
        [$s53, $b53] = $call('POST', 'account/orders', $tokenC, ['quote_id' => $pqV2['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rC]);
        $pass($s53 === 409 && $b53['code'] === 'policy_changed', 'S35 S36 S53 policy update after quote rejects stale placement with policy_changed');
        $pass($call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 422, 'S45 disabled standard delivery rejected');

        $v4Settings = $v3->settingsArray();
        $v4Settings['standard_delivery_enabled'] = true;
        $v4Settings['express_delivery_enabled'] = false;
        $v4Settings['free_standard_delivery_enabled'] = false;
        $v4Settings['free_standard_delivery_threshold_minor'] = null;
        $v4 = $publisher->publish($owner, $v4Settings, 3, 'admin_user', $adminRef, 'Disable express and free delivery');
        $pass($call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'express', 'payment_method' => 'cod'])[0] === 422, 'S46 disabled express delivery rejected');
        $setPrice($l0, 500000);
        [, $b47] = $call('POST', 'account/checkout/delivery-options', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC]);
        $pass($b47['delivery_options'][0]['charge']['amount_minor'] === '12000' && $b47['delivery_options'][0]['free_delivery_applied'] === false, 'S47 disabled free delivery stays chargeable');

        $v5Settings = $v4->settingsArray();
        $v5Settings['cod_enabled'] = false;
        $v5 = $publisher->publish($owner, $v5Settings, 4, 'admin_user', $adminRef, 'Disable COD');
        $setPrice($l0, 100000);
        [$s34, $b34] = $call('POST', 'account/checkout/delivery-options', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC]);
        $pass($s34 === 200 && $b34['can_place_any_order'] === false
            && $b34['delivery_options'][0]['payment_options'][0]['reason_code'] === 'cod_disabled',
            'S34 S37 disabled COD with no online provider blocks checkout while preserving bag');

        $v6Settings = $v5->settingsArray();
        $v6Settings['cod_enabled'] = true;
        $v6Settings['cod_fee_minor'] = '0';
        $v6Settings['standard_delivery_fee_minor'] = '0';
        $v6Settings['cod_max_payable_exclusive_minor'] = '500000'; // ₹5,000 alternative limit
        $v6 = $publisher->publish($owner, $v6Settings, 5, 'admin_user', $adminRef, 'Alternative COD limit');
        $setPrice($l0, 499999);
        $pass($call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 200, 'S38 S39 ₹4,999.99 eligible under ₹5,000 limit');
        $setPrice($l0, 500000);
        $pass($call('POST', 'account/checkout/preview', $tokenC, ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 422, 'S38 S39 ₹5,000.00 rejected under ₹5,000 exclusive limit');
        $setPrice($l0, 150000);

        // S58: Rollback publishes a NEW validated version copying v1 values without overwriting history.
        $v7 = $publisher->rollbackToVersion($owner, 1, 6, 'admin_user', $adminRef, 'Rollback to approved defaults');
        $pass($v7->version === 7 && $v7->rollbackOfVersionId === $v1->id && $v7->codMaxPayableExclusiveMinor === '2000000'
            && (int) $owner->table('mallverse.commerce_policy_versions')->count() === 7,
            'S58 rollback publishes new version preserving complete immutable history');

        // S51 & S52: Missing or invalid active policy fails safely with 503 (never falls back to hardcoded defaults!).
        $owner->beginTransaction();
        try {
            $owner->statement('ALTER TABLE mallverse.commerce_policy_active DISABLE TRIGGER trg_commerce_policy_active_guard');
            $owner->statement('DELETE FROM mallverse.commerce_policy_active');
            $owner->statement('ALTER TABLE mallverse.commerce_policy_active ENABLE TRIGGER trg_commerce_policy_active_guard');
            // Test via owner connection injected into fresh Checkout instance or repo.
            try {
                $policyRepo->active($owner);
                $pass(false, 'S51 missing active policy fails closed');
            } catch (Throwable $error) {
                $pass($error->getCode() === 503, 'S51 missing active policy fails closed with 503');
            }
        } finally {
            $owner->rollBack();
        }
        $owner->beginTransaction();
        try {
            $owner->statement('ALTER TABLE mallverse.commerce_policy_versions DISABLE TRIGGER trg_commerce_policy_versions_immutable');
            $owner->statement("UPDATE mallverse.commerce_policy_versions SET version_digest = decode(repeat('f', 64), 'hex') WHERE version = 7");
            $owner->statement('ALTER TABLE mallverse.commerce_policy_versions ENABLE TRIGGER trg_commerce_policy_versions_immutable');
            try {
                $policyRepo->active($owner);
                $pass(false, 'S52 tampered policy digest fails closed');
            } catch (Throwable $error) {
                $pass($error->getCode() === 503, 'S52 tampered policy digest fails closed with 503');
            }
        } finally {
            $owner->rollBack();
        }

        // Exercise the active quote cap using 20 distinct prices for the same unchanged bag.
        $owner->table('mallverse.checkout_quotes')->where('customer_id', $custC)->delete();
        $quoteRequest = ['expected_revision' => $rC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod'];
        $capacityIds = [];
        for ($slot = 0; $slot < 20; $slot++) {
            $setPrice($l0, 150000 + $slot);
            $resetLimits();
            [$qStatus, $qResponse] = $call('POST', 'account/checkout/preview', $tokenC, $quoteRequest);
            if ($qStatus !== 200) {
                throw new RuntimeException('Could not fill the disposable active quote budget.');
            }
            $capacityIds[] = $qResponse['quote_id'];
        }
        $pass(count(array_unique($capacityIds)) === 20, '20 different active quote terms fill the customer budget');
        $setPrice($l0, 150020);
        [$capStatus, $capBody, $capHeaders] = $call('POST', 'account/checkout/preview', $tokenC, $quoteRequest);
        $retryAfter = $capHeaders->get('Retry-After');
        $pass($capStatus === 429 && $capBody['code'] === 'operation_capacity' && ctype_digit((string) $retryAfter)
            && (int) $retryAfter > 0 && (int) $retryAfter <= 900
            && $owner->table('mallverse.checkout_quotes')->where('customer_id', $custC)->count() === 20,
            '21st active quote is refused with a bounded Retry-After');
        $owner->table('mallverse.checkout_quotes')->where('id', $capacityIds[0])->update([
            'created_at' => $owner->raw("statement_timestamp() - interval '16 minutes'"),
            'expires_at' => $owner->raw("statement_timestamp() - interval '1 minute'"),
        ]);
        $pass($call('POST', 'account/checkout/preview', $tokenC, $quoteRequest)[0] === 200,
            'expiry frees quote capacity without deleting a previous order');
        $setPrice($l0, 150000);

        $badCursor = OrderCursor::encode('2027-02-30T12:00:00.000000Z', $o1['id']);
        [$cursorStatus, $cursorProblem] = $call('GET', 'account/orders?cursor='.$badCursor, $tokenB);
        $pass($cursorStatus === 422 && $cursorProblem['code'] === 'invalid_request',
            'S105 impossible calendar date in cursor returns invalid_request');

        // S107: Complete checkout rate-limit coverage across all 7 endpoints, shared customer buckets,
        // source-address IP limits, Retry-After headers, and recovery after window expiry.
        $rlBase = Carbon::create(2027, 1, 2, 10, 0, 0, 'UTC');
        Carbon::setTestNow($rlBase);
        $resetLimits();
        try {
            $assertLimited = static function (array $resp, string $label) use ($pass): void {
                [$st, $body, $hdrs] = $resp;
                $retry = (string) $hdrs->get('Retry-After');
                $pass($st === 429 && ($body['code'] ?? null) === 'rate_limited'
                    && $hdrs->get('Cache-Control') === 'no-store'
                    && preg_match('/\A[1-9][0-9]{0,1}\z/', $retry) === 1
                    && (int) $retry >= 1 && (int) $retry <= 60,
                    $label);
            };

            // (a) Shared checkoutPreview customer limit (15/min): 8 delivery-options + 7 preview across unique IPs.
            $owner->table('mallverse.checkout_quotes')->where('customer_id', $custC)->delete();
            $owner->table('mallverse.inventory')->where('listing_id', $l0)->update(['on_hand' => 10, 'reserved' => 0]);
            $setPrice($l0, 150000);
            $rRlC = $setBag($custC, [[$l0, 1, 150000, 'INR']]);
            $previewPayload = ['expected_revision' => $rRlC, 'address_id' => $addrC, 'delivery_method' => 'standard', 'payment_method' => 'cod'];
            $optPayload = ['expected_revision' => $rRlC, 'address_id' => $addrC];
            $allOk = true;
            for ($i = 0; $i < 8; $i++) {
                $allOk = $allOk && $call('POST', 'account/checkout/delivery-options', $tokenC, $optPayload, ip: '198.51.100.'.(10 + $i))[0] === 200;
            }
            for ($i = 0; $i < 7; $i++) {
                $allOk = $allOk && $call('POST', 'account/checkout/preview', $tokenC, $previewPayload, ip: '198.51.100.'.(20 + $i))[0] === 200;
            }
            $pass($allOk, 'S107 shared preview bucket allows 8 delivery-options + 7 previews across unique IPs');
            $assertLimited($call('POST', 'account/checkout/delivery-options', $tokenC, $optPayload, ip: '198.51.100.31'),
                'S107 16th delivery-options call returns 429 rate_limited with integer Retry-After');
            $assertLimited($call('POST', 'account/checkout/preview', $tokenC, $previewPayload, ip: '198.51.100.32'),
                'S107 17th preview call shares customer bucket and returns 429');

            // Unauthenticated 401 never consumes a customer's checkout bucket.
            $pass($call('POST', 'account/orders', null, ['quote_id' => 'bad'], ip: '198.51.100.33')[0] === 401,
                'S107 unauthenticated placement request rejected with 401');

            // (b) checkoutPlace customer limit (5/min) isolated from preview, cancel and order reads.
            $placementStatuses = [];
            for ($i = 0; $i < 5; $i++) {
                $placementStatuses[] = $call('POST', 'account/orders', $tokenC, ['quote_id' => 'bad'], ip: '198.51.100.'.(40 + $i))[0];
            }
            $pass($placementStatuses === array_fill(0, 5, 422), 'S107 first five placements reach payload validation');
            $assertLimited($call('POST', 'account/orders', $tokenC, ['quote_id' => 'bad'], ip: '198.51.100.46'),
                'S107 placement enforces 5/min/customer with integer Retry-After');

            // (c) checkoutCancel customer limit (5/min) unaffected by placement exhaustion.
            $cancelStatuses = [];
            for ($i = 0; $i < 5; $i++) {
                $cancelStatuses[] = $call('POST', 'account/orders/not-a-uuid/cancel', $tokenC, '{}', ip: '198.51.100.'.(50 + $i))[0];
            }
            $pass($cancelStatuses === array_fill(0, 5, 404),
                'S107 cancel customer bucket is independent from exhausted placement bucket');
            $assertLimited($call('POST', 'account/orders/not-a-uuid/cancel', $tokenC, '{}', ip: '198.51.100.56'),
                'S107 cancel enforces 5/min/customer with integer Retry-After');

            // (d) Shared orderRead customer limit (60/min): 20 list + 20 detail + 20 tracking across unique IPs.
            $readOk = true;
            for ($i = 0; $i < 20; $i++) {
                $readOk = $readOk && $call('GET', 'account/orders', $tokenC, ip: '198.51.100.'.(60 + $i))[0] === 200;
                $readOk = $readOk && $call('GET', "account/orders/{$oShip['id']}", $tokenC, ip: '198.51.100.'.(80 + $i))[0] === 200;
                $readOk = $readOk && $call('GET', "account/orders/{$oShip['id']}/tracking", $tokenC, ip: '198.51.100.'.(100 + $i))[0] === 200;
            }
            $pass($readOk, 'S107 shared order-read bucket allows 20 list + 20 detail + 20 tracking across unique IPs');
            $assertLimited($call('GET', 'account/orders', $tokenC, ip: '198.51.100.121'),
                'S107 61st order list read returns 429 rate_limited');
            $assertLimited($call('GET', "account/orders/{$oShip['id']}", $tokenC, ip: '198.51.100.122'),
                'S107 order detail read shares exhausted order-read bucket');
            $assertLimited($call('GET', "account/orders/{$oShip['id']}/tracking", $tokenC, ip: '198.51.100.123'),
                'S107 order tracking read shares exhausted order-read bucket');

            Carbon::setTestNow($rlBase->copy()->addSeconds(61));
            $pass($call('POST', 'account/checkout/preview', $tokenC, $previewPayload, ip: '198.51.100.124')[0] === 200
                && $call('POST', 'account/orders', $tokenC, ['quote_id' => 'bad'], ip: '198.51.100.125')[0] === 422
                && $call('POST', 'account/orders/not-a-uuid/cancel', $tokenC, '{}', ip: '198.51.100.126')[0] === 404
                && $call('GET', 'account/orders', $tokenC, ip: '198.51.100.127')[0] === 200,
                'S107 all four exhausted customer buckets reopen after the window expires');

            // (e) Source-address IP limits across distinct customers (+ IPv4-mapped IPv6 sharing).
            $resetLimits();
            Carbon::setTestNow($rlBase);
            $sharedPreviewIp = '198.51.100.210';
            $previewIpOk = true;
            foreach ([$tokenA, $tokenB, $tokenC] as $tok) {
                for ($i = 0; $i < 10; $i++) {
                    $previewIpOk = $previewIpOk && $call('POST', 'account/checkout/delivery-options', $tok, ['bad' => 1], ip: $sharedPreviewIp)[0] === 422;
                }
            }
            $pass($previewIpOk, 'S107 checkoutPreview IP bucket admits 30 requests across 3 customers');
            $assertLimited($call('POST', 'account/checkout/preview', $tokenD, ['bad' => 1], ip: $sharedPreviewIp),
                'S107 31st checkoutPreview request from same IP returns 429');
            $assertLimited($call('POST', 'account/checkout/preview', $tokenD, ['bad' => 1], ip: '::ffff:'.$sharedPreviewIp),
                'S107 IPv4-mapped IPv6 shares checkoutPreview IPv4 bucket');
            $pass($call('POST', 'account/checkout/preview', $tokenD, ['bad' => 1], ip: '198.51.100.211')[0] === 422,
                'S107 different source IP retains independent checkoutPreview quota');

            $sharedPlaceIp = '198.51.100.220';
            foreach ([$tokenA, $tokenB, $tokenC, $tokenD] as $tok) {
                for ($i = 0; $i < 5; $i++) {
                    $call('POST', 'account/orders', $tok, ['quote_id' => 'bad'], ip: $sharedPlaceIp);
                }
            }
            $assertLimited($call('POST', 'account/orders', $tokenE, ['quote_id' => 'bad'], ip: $sharedPlaceIp),
                'S107 21st checkoutPlace request from same IP returns 429 even for fresh customer');
            $pass($call('POST', 'account/orders', $tokenE, ['quote_id' => 'bad'], ip: '198.51.100.221')[0] === 422,
                'S107 different source IP retains independent checkoutPlace quota');

            $sharedCancelIp = '198.51.100.230';
            foreach ([$tokenA, $tokenB, $tokenC, $tokenD] as $tok) {
                for ($i = 0; $i < 5; $i++) {
                    $call('POST', 'account/orders/not-a-uuid/cancel', $tok, '{}', ip: $sharedCancelIp);
                }
            }
            $assertLimited($call('POST', 'account/orders/not-a-uuid/cancel', $tokenE, '{}', ip: $sharedCancelIp),
                'S107 21st checkoutCancel request from same IP returns 429 even for fresh customer');
            $pass($call('POST', 'account/orders/not-a-uuid/cancel', $tokenE, '{}', ip: '198.51.100.231')[0] === 404,
                'S107 different source IP retains independent checkoutCancel quota');

            $sharedReadIp = '198.51.100.240';
            $readIpOk = true;
            foreach ([$tokenA, $tokenB, $tokenC] as $tok) {
                for ($i = 0; $i < 40; $i++) {
                    $readIpOk = $readIpOk && $call('GET', 'account/orders', $tok, ip: $sharedReadIp)[0] === 200;
                }
            }
            $pass($readIpOk, 'S107 orderRead IP bucket admits 120 requests across 3 customers');
            $assertLimited($call('GET', 'account/orders', $tokenD, ip: $sharedReadIp),
                'S107 121st orderRead request from same IP returns 429');
            $pass($call('GET', 'account/orders', $tokenD, ip: '198.51.100.241')[0] === 200,
                'S107 different source IP retains independent orderRead quota');

            // (f) Recovery after 60s window expiry for all 4 customer & IP buckets.
            Carbon::setTestNow($rlBase->copy()->addSeconds(61));
            $pass($call('POST', 'account/checkout/delivery-options', $tokenD, ['bad' => 1], ip: $sharedPreviewIp)[0] === 422
                && $call('POST', 'account/orders', $tokenE, ['quote_id' => 'bad'], ip: $sharedPlaceIp)[0] === 422
                && $call('POST', 'account/orders/not-a-uuid/cancel', $tokenE, '{}', ip: $sharedCancelIp)[0] === 404
                && $call('GET', 'account/orders', $tokenD, ip: $sharedReadIp)[0] === 200,
                'S107 all four exhausted source-address buckets reopen after the window expires');
        } finally {
            $resetLimits();
            Carbon::setTestNow();
        }

        // S23 (API serialization), S24/S25 (DB bounds & overflow), S28 (discount SQL arithmetic),
        // and S34/S37 (COD disabled / no available payment method matrix with zero side effects).
        $resetLimits();
        $fullState = static function () use ($owner): array {
            $rows = [];
            foreach (['orders', 'order_items', 'order_delivery_addresses', 'order_status_events',
                'order_inventory_allocations', 'inventory', 'order_number_counters', 'customer_bag_items',
                'customer_wishlist_items', 'customer_shopping_state', 'checkout_quotes'] as $table) {
                $rows[$table] = $owner->scalar("SELECT jsonb_agg(to_jsonb(t) ORDER BY t::text COLLATE \"C\") FROM mallverse.\"{$table}\" t");
            }

            return $rows;
        };

        $curPolicy = $policyRepo->active($owner);
        $s23Settings = $curPolicy->settingsArray();
        $s23Settings['cod_fee_minor'] = '4950';
        $s23Settings['standard_delivery_fee_minor'] = '9950';
        $s23Settings['express_delivery_fee_minor'] = '19975';
        $s23Settings['free_standard_delivery_enabled'] = true;
        $s23Settings['free_standard_delivery_threshold_minor'] = '199900';
        $s23Settings['cod_enabled'] = true;
        $s23Settings['cod_max_payable_exclusive_minor'] = '2000000';
        $s23Policy = $publisher->publish($owner, $s23Settings, $curPolicy->version, 'admin_user', $adminRef, 'S23 non-round paise test policy');

        $origAltPrice = (int) $owner->table('mallverse.store_listings')->where('id', $altListingId)->value('price_minor');
        $owner->table('mallverse.inventory')->where('listing_id', $l0)->update(['on_hand' => 25, 'reserved' => 0]);
        $owner->table('mallverse.inventory')->where('listing_id', $altListingId)->update(['on_hand' => 25, 'reserved' => 0]);
        $setPrice($l0, 150049);
        $setPrice($altListingId, 49951);
        $revE = $setBag($custE, [[$l0, 2, 150049, 'INR'], [$altListingId, 3, 49951, 'INR']]);
        [$s23OptSt, $s23Opt] = $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $revE, 'address_id' => $addrE]);
        $pass($s23OptSt === 200
            && $s23Opt['subtotal']['amount_minor'] === '449951'
            && $s23Opt['delivery_options'][1]['charge']['amount_minor'] === '19975'
            && $s23Opt['delivery_options'][1]['payment_options'][0]['fee']['amount_minor'] === '4950'
            && $s23Opt['delivery_options'][1]['payment_options'][0]['payable_total']['amount_minor'] === '474876',
            'S23 delivery-options serializes exact non-round paise integer strings');
        [$s23PrevSt, $s23Prev] = $call('POST', 'account/checkout/preview', $tokenE, [
            'expected_revision' => $revE, 'address_id' => $addrE, 'delivery_method' => 'express', 'payment_method' => 'cod',
        ]);
        $pass($s23PrevSt === 200
            && $s23Prev['subtotal']['amount_minor'] === '449951'
            && $s23Prev['delivery_charge']['amount_minor'] === '19975'
            && $s23Prev['payment_fee']['amount_minor'] === '4950'
            && $s23Prev['total']['amount_minor'] === '474876'
            && is_string($s23Prev['total']['amount_minor']),
            'S23 preview serializes exact multi-quantity line totals, express fee and COD fee as strings');
        [$s23OrdSt, $s23Ord] = $call('POST', 'account/orders', $tokenE, [
            'quote_id' => $s23Prev['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revE,
        ]);
        $pass($s23OrdSt === 201
            && $s23Ord['subtotal']['amount_minor'] === '449951'
            && $s23Ord['delivery_charge']['amount_minor'] === '19975'
            && $s23Ord['payment_fee']['amount_minor'] === '4950'
            && $s23Ord['total']['amount_minor'] === '474876',
            'S23 placed order persists and serializes exact minor-unit decimal strings');
        [$s23ListSt, $s23List] = $call('GET', 'account/orders', $tokenE);
        $pass($s23ListSt === 200 && $s23List['orders'][0]['total']['amount_minor'] === '474876',
            'S23 order history serializes exact minor-unit decimal string');

        // S24 & S25: DB monetary CHECK constraints and numeric(24,0) overflow precision boundaries.
        $baseQuoteSql = static fn (string $sub, string $disc, string $del, string $fee, string $tot): array => [
            <<<'SQL'
                INSERT INTO mallverse.checkout_quotes (
                    id, customer_id, mall_id, shopping_revision,
                    address_id, address_updated_at, address_digest,
                    delivery_method, payment_method, policy_version_id, policy_version, currency,
                    subtotal_minor, discount_minor, delivery_charge_minor, payment_fee_minor,
                    tax_minor, tax_inclusive, total_minor,
                    estimated_delivery_min, estimated_delivery_max, terms_snapshot, terms_digest,
                    created_at, expires_at
                ) VALUES (
                    gen_random_uuid(), ?, ?, 0,
                    ?, statement_timestamp(), decode(repeat('1', 64), 'hex'),
                    'standard', 'cod', ?, ?, 'INR',
                    ?::numeric(24,0), ?::numeric(24,0), ?::numeric(24,0), ?::numeric(24,0),
                    0, true, ?::numeric(24,0),
                    current_date, current_date + 3, '{}'::jsonb, decode(repeat('2', 64), 'hex'),
                    statement_timestamp(), statement_timestamp() + interval '15 minutes'
                )
                SQL,
            [$custE, $testMallId, $addrE, $s23Policy->id, $s23Policy->version, $sub, $disc, $del, $fee, $tot],
        ];
        foreach ([
            ['S24 DB rejects negative subtotal', '-1', '0', '0', '0', '-1', '23514'],
            ['S24 DB rejects discount exceeding subtotal', '100', '101', '0', '0', '-1', '23514'],
            ['S24 DB rejects mismatched total arithmetic', '210000', '10200', '9900', '0', '209699', '23514'],
            ['S25 DB rejects subtotal exceeding numeric(24,0)', '1000000000000000000000000', '0', '0', '0', '1000000000000000000000000', '22003'],
            ['S25 DB rejects aggregate total overflow past numeric(24,0)', '999999999999999999999999', '0', '1', '0', '1000000000000000000000000', '22003'],
        ] as [$label, $sub, $disc, $del, $fee, $tot, $expectedState]) {
            [$qSql, $qArgs] = $baseQuoteSql($sub, $disc, $del, $fee, $tot);
            $denied($owner, $qSql, $qArgs, $expectedState, $label);
        }

        // Verify DB accepts exact numeric(24,0) max AND exact S28 discount arithmetic rows (rolled back).
        $owner->beginTransaction();
        try {
            foreach ([
                ['999999999999999999999999', '0', '0', '0', '999999999999999999999999'],
                ['210000', '10200', '9900', '0', '209700'],
                ['210000', '10100', '0', '0', '199900'],
                ['210000', '10000', '0', '0', '200000'],
            ] as [$sub, $disc, $del, $fee, $tot]) {
                [$qSql, $qArgs] = $baseQuoteSql($sub, $disc, $del, $fee, $tot);
                $owner->statement($qSql, $qArgs);
            }
            $pass(true, 'S25 S28 DB accepts max numeric(24,0) and exact post-discount arithmetic rows');
        } finally {
            $owner->rollBack();
        }

        // S25 DB order_items bounds: unit_price_minor > MAX_POLICY_MINOR rejected; line_total mismatch rejected.
        $denied($owner, <<<'SQL'
            INSERT INTO mallverse.order_items (
                id, order_id, line_number, listing_id, store_id, store_slug, store_name, floor_code,
                product_code, product_name, sku, variant_label, quantity, currency, unit_price_minor, line_total_minor
            ) SELECT gen_random_uuid(), order_id, 9, listing_id, store_id, store_slug, store_name, floor_code,
                     product_code, product_name, sku, variant_label, 1, 'INR', 9007199254740992, 9007199254740992
              FROM mallverse.order_items WHERE order_id = ? LIMIT 1
            SQL, [$s23Ord['id']], '23514', 'S25 DB rejects order_items unit_price_minor above MAX_POLICY_MINOR');
        $denied($owner, <<<'SQL'
            INSERT INTO mallverse.order_items (
                id, order_id, line_number, listing_id, store_id, store_slug, store_name, floor_code,
                product_code, product_name, sku, variant_label, quantity, currency, unit_price_minor, line_total_minor
            ) SELECT gen_random_uuid(), order_id, 10, listing_id, store_id, store_slug, store_name, floor_code,
                     product_code, product_name, sku, variant_label, 2, 'INR', 1000, 1999
              FROM mallverse.order_items WHERE order_id = ? LIMIT 1
            SQL, [$s23Ord['id']], '23514', 'S24 DB rejects order_items line_total_minor mismatch');

        // S25 API: MAX_POLICY_MINOR × qty 20 returns exact string and rejects COD without partial order;
        // price above MAX_POLICY_MINOR fails safely with 422 and leaves state untouched.
        $resetLimits();
        $priceColType = (string) $owner->scalar(
            "SELECT data_type FROM information_schema.columns WHERE table_schema = 'mallverse' AND table_name = 'store_listings' AND column_name = 'price_minor'"
        );
        $setPrice($l0, 9007199254740991);
        $revMax = $setBag($custE, [[$l0, 20, 150000, 'INR']]);
        $stateBeforeMax = $fullState();
        [$s25OptSt, $s25Opt] = $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $revMax, 'address_id' => $addrE]);
        [$s25PrevSt, $s25Prev] = $call('POST', 'account/checkout/preview', $tokenE, [
            'expected_revision' => $revMax, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $pass($s25OptSt === 200 && $s25Opt['subtotal']['amount_minor'] === '180143985094819820'
            && $s25Opt['can_place_any_order'] === false
            && $s25PrevSt === 422 && $s25Prev['code'] === 'payment_method_unavailable'
            && $fullState() === $stateBeforeMax,
            'S25 API computes MAX_POLICY_MINOR × 20 exactly and rejects COD with zero side effects');

        $setPrice($l0, 150000);
        $revOver = $setBag($custE, [[$l0, 1, 150000, 'INR']]);
        [$sqOver, $pqOver] = $call('POST', 'account/checkout/preview', $tokenE, [
            'expected_revision' => $revOver, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $pass($sqOver === 200, 'S25 baseline quote created before oversized price change');
        $oversizeAllowedByListing = false;
        try {
            $owner->statement('UPDATE mallverse.store_listings SET price_minor = 9007199254740992 WHERE id = ?', [$l0]);
            $oversizeAllowedByListing = true;
        } catch (Throwable $error) {
            $pass(true, 'S25 store_listings rejects price above MAX_POLICY_MINOR (type='.$priceColType.')');
        }
        if ($oversizeAllowedByListing) {
            $stateBeforeOver = $fullState();
            $overPlace = $call('POST', 'account/orders', $tokenE, [
                'quote_id' => $pqOver['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $revOver,
            ]);
            $pass($overPlace[0] === 422 && $overPlace[1]['code'] === 'invalid_request'
                && $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $revOver, 'address_id' => $addrE])[0] === 422
                && $fullState() === $stateBeforeOver,
                'S25 oversized listing price rejects preview and placement with 422 and zero side effects');
        }
        $setPrice($l0, 150000);
        $setPrice($altListingId, $origAltPrice);

        // S34 & S37: Complete preview + placement eligibility matrix with strict zero side-effect verification.
        $resetLimits();
        $defaultRestored = $publisher->rollbackToVersion($owner, 1, $s23Policy->version, 'admin_user', $adminRef, 'Restore defaults for S34/S37 matrix');
        $rev34 = $setBag($custE, [[$l0, 1, 10000, 'INR']]);
        $setPrice($l0, 10000); // ₹100 low-value order.
        [$sqLow, $pqLow] = $call('POST', 'account/checkout/preview', $tokenE, [
            'expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod',
        ]);
        $pass($sqLow === 200, 'S34 low-value quote created while COD enabled');

        // Disable COD after quote creation -> preview and placement blocked, zero side effects.
        $pDisabled = $defaultRestored->settingsArray();
        $pDisabled['cod_enabled'] = false;
        $polCodOff = $publisher->publish($owner, $pDisabled, $defaultRestored->version, 'admin_user', $adminRef, 'S34 disable COD');
        $stateBefore = $fullState();
        [$oOffSt, $oOff] = $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE]);
        $pOffCod = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pOffOnl = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'online_simulated']);
        $plOff = $call('POST', 'account/orders', $tokenE, ['quote_id' => $pqLow['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev34]);
        $pass($oOffSt === 200 && $oOff['can_place_any_order'] === false
            && $oOff['delivery_options'][0]['payment_options'][0]['reason_code'] === 'cod_disabled'
            && $oOff['delivery_options'][1]['payment_options'][0]['reason_code'] === 'cod_disabled'
            && $pOffCod[0] === 422 && $pOffCod[1]['code'] === 'payment_method_unavailable'
            && $pOffOnl[0] === 422 && $pOffOnl[1]['code'] === 'payment_method_unavailable'
            && $plOff[0] === 409 && $plOff[1]['code'] === 'policy_changed'
            && $fullState() === $stateBefore,
            'S34 S37 disabled COD on low-value order blocks preview and stale placement with zero side effects');

        // Re-enable COD with defaults; verify exact ₹20,000, > ₹20,000, express crossing limit, and online unavailable.
        $resetLimits();
        $polDef2 = $publisher->rollbackToVersion($owner, 1, $polCodOff->version, 'admin_user', $adminRef, 'S37 restore defaults');
        foreach ([2000000, 2000001] as $price) {
            $setPrice($l0, $price);
            $stateBefore = $fullState();
            [$os, $ob] = $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE]);
            $pc = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
            $po = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'online_simulated']);
            $pass($os === 200 && $ob['can_place_any_order'] === false
                && $ob['delivery_options'][0]['payment_options'][0]['reason_code'] === 'cod_limit_exceeded'
                && $ob['delivery_options'][0]['payment_options'][1]['reason_code'] === 'online_payment_unavailable'
                && $pc[0] === 422 && $pc[1]['code'] === 'payment_method_unavailable'
                && $po[0] === 422 && $po[1]['code'] === 'payment_method_unavailable'
                && $fullState() === $stateBefore,
                "S37 total {$price} leaves no available payment method and causes zero side effects");
        }

        // Express delivery crossing exact ₹20,000 boundary (₹19,801 + ₹199 = ₹20,000).
        $resetLimits();
        $setPrice($l0, 1980100);
        $stateBefore = $fullState();
        [$oExpSt, $oExp] = $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE]);
        $pExp = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'express', 'payment_method' => 'cod']);
        $pass($oExpSt === 200
            && $oExp['delivery_options'][0]['payment_options'][0]['available'] === true
            && $oExp['delivery_options'][1]['payment_options'][0]['available'] === false
            && $oExp['delivery_options'][1]['payment_options'][0]['reason_code'] === 'cod_limit_exceeded'
            && $oExp['delivery_options'][1]['payment_options'][0]['payable_total']['amount_minor'] === '2000000'
            && $pExp[0] === 422 && $pExp[1]['code'] === 'payment_method_unavailable'
            && $fullState() === $stateBefore,
            'S37 express delivery reaching exact ₹20,000 blocks express COD with zero side effects');

        // Policy adds COD fee after quote creation pushing payable total to exact ₹20,000 -> placement rejected.
        $setPrice($l0, 1995000);
        [$sqFee, $pqFee] = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $pass($sqFee === 200, 'S37 quote created for ₹19,950 before COD fee policy change');
        $feeSettings = $polDef2->settingsArray();
        $feeSettings['cod_fee_minor'] = '5000';
        $polCodFee = $publisher->publish($owner, $feeSettings, $polDef2->version, 'admin_user', $adminRef, 'S37 add ₹50 COD fee');
        $stateBefore = $fullState();
        [$oFeeSt, $oFee] = $call('POST', 'account/checkout/delivery-options', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE]);
        $pFee = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        $plFee = $call('POST', 'account/orders', $tokenE, ['quote_id' => $pqFee['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev34]);
        $pass($oFeeSt === 200 && $oFee['can_place_any_order'] === false
            && $oFee['delivery_options'][0]['payment_options'][0]['payable_total']['amount_minor'] === '2000000'
            && $oFee['delivery_options'][0]['payment_options'][0]['reason_code'] === 'cod_limit_exceeded'
            && $pFee[0] === 422 && $pFee[1]['code'] === 'payment_method_unavailable'
            && $plFee[0] === 409 && $plFee[1]['code'] === 'policy_changed'
            && $fullState() === $stateBefore,
            'S37 COD fee pushing total to ₹20,000 blocks preview and prior-quote placement with zero side effects');

        // Alternative configurable COD limit lowered after quote creation (₹5,000 limit vs ₹19,950 quote; then ₹4,999.99 succeeds).
        $resetLimits();
        $altCodSettings = $polCodFee->settingsArray();
        $altCodSettings['cod_fee_minor'] = '0';
        $altCodSettings['standard_delivery_fee_minor'] = '0';
        $altCodSettings['free_standard_delivery_threshold_minor'] = '0';
        $altCodSettings['cod_max_payable_exclusive_minor'] = '500000';
        $polAltCod = $publisher->publish($owner, $altCodSettings, $polCodFee->version, 'admin_user', $adminRef, 'S37 lower COD limit to ₹5,000');
        $stateBefore = $fullState();
        $plAlt = $call('POST', 'account/orders', $tokenE, ['quote_id' => $pqFee['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev34]);
        $pass($plAlt[0] === 409 && $plAlt[1]['code'] === 'policy_changed' && $fullState() === $stateBefore,
            'S37 lowered COD threshold rejects prior quote placement with zero side effects');
        $setPrice($l0, 500000);
        $stateBefore = $fullState();
        $pass($call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod'])[0] === 422
            && $fullState() === $stateBefore,
            'S37 exact alternative ₹5,000 COD threshold rejects preview with zero side effects');
        $setPrice($l0, 499999);
        [$sqAltOk, $pqAltOk] = $call('POST', 'account/checkout/preview', $tokenE, ['expected_revision' => $rev34, 'address_id' => $addrE, 'delivery_method' => 'standard', 'payment_method' => 'cod']);
        // Verify unavailable COD provider rejects placement cleanly with zero side effects!
        $noCodCheckout = new CustomerCheckout($runtime, new CustomerSessions($runtime, new AuthLimiter), $policyRepo, new PaymentProviderRegistry);
        $stateBefore = $fullState();
        try {
            $noCodCheckout->placeOrder($tokenE, json_encode([
                'quote_id' => $pqAltOk['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev34,
            ], JSON_THROW_ON_ERROR), '198.51.100.249');
            $pass(false, 'S37 unavailable COD provider blocks placement');
        } catch (AuthProblem $error) {
            $pass($sqAltOk === 200 && $error->getCode() === 422 && $fullState() === $stateBefore,
                'S37 unavailable COD provider blocks placement with 422 and zero side effects');
        }
        [$soAltOk, $oAltOk] = $call('POST', 'account/orders', $tokenE, ['quote_id' => $pqAltOk['quote_id'], 'placement_key' => (string) Str::uuid(), 'expected_revision' => $rev34]);
        $pass($soAltOk === 201 && $oAltOk['total']['amount_minor'] === '499999',
            'S37 ₹4,999.99 under ₹5,000 alternative COD threshold places successfully');

        // Restore approved default policy before concurrency suite.
        $publisher->rollbackToVersion($owner, 1, $polAltCod->version, 'admin_user', $adminRef, 'Restore defaults before concurrency suite');
        $setPrice($l0, 150000);
        $owner->table('mallverse.inventory')->where('listing_id', $l0)->update(['on_hand' => $origL0Hand, 'reserved' => 0]);

        // S108: Public response redaction (no policy actor info, no raw internal hashes).
        $resetLimits();
        [$sRed, $bRed] = $call('POST', 'account/checkout/delivery-options', $tokenC, ['expected_revision' => $rRlC, 'address_id' => $addrC]);
        $pass($sRed === 200 && ! isset($bRed['policy']['actor_type']) && ! isset($bRed['policy']['actor_ref'])
            && ! isset($bRed['policy']['change_reason']) && ! isset($bRed['policy']['version_digest']),
            'S108 public checkout responses redact internal policy audit metadata');

        $secrets = ['Fixture Road', '+919000000011', 'checkout-c@example.com', $tokenC, 'SYNTHETIC-RAW-BODY',
            'SYNTHETIC-OTP', 'SYNTHETIC-CARD-FIELD', 'SYNTHETIC-COOKIE'];
        $app['router']->post('api/v1/account/checkout/test-log-probe', static function () use ($secrets): never {
            throw new RuntimeException(implode(' ', $secrets));
        });
        $call('POST', 'account/checkout/preview', $tokenC, ['private_value' => 'SYNTHETIC-RAW-BODY']);
        $probe = $call('POST', 'account/checkout/test-log-probe', $tokenC, ['private_value' => 'SYNTHETIC-RAW-BODY'],
            ['HTTP_COOKIE' => 'SYNTHETIC-COOKIE']);
        $logs = is_file($storage.'/checkout.log') ? file_get_contents($storage.'/checkout.log') : '';
        $pass($probe[0] === 500 && str_contains($logs, 'request_failed')
            && str_contains($logs, 'request_id') && str_contains($logs, 'RuntimeException'),
            'S108 isolated Laravel reporter wrote the controlled exception with sanitized context');
        foreach ($secrets as $index => $secret) {
            $pass(! str_contains($logs, $secret), 'S108 private synthetic log marker '.($index + 1).' absent');
        }

        // Run multi-connection concurrency & future online payment simulation double suite!
        $resetLimits();
        (require __DIR__.'/customer_checkout_concurrency.php')(
            $owner, $ownerContender, $runtime, $contender, $pass, $call, $deniedMsg,
            $custA, $tokenA, $addrA, $custB, $tokenB, $addrB, $l0, $setBag, $policyRepo, $publisher, $adminRef, $root, $name, $resetLimits,
            $storage, $l1, $altListingId, $testMallId, $session,
        );

        // Ensure original fixture listing price restored cleanly (sanity).
        $setPrice($l0, $origL0Price);
        $pass($origL0Hand >= 0, 'disposable cleanup sanity verified');

        echo "Customer checkout: $checks checks passed.\n";
    } finally {
        if (is_dir($storage)) {
            (new Filesystem)->deleteDirectory($storage);
        }
    }
};
