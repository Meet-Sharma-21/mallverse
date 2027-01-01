<?php

use Illuminate\Database\PostgresConnection;

final class ShoppingMigrationBlocked extends RuntimeException {}

function assertShoppingMigration(bool $test, string $reason): void
{
    if (! $test) {
        throw new ShoppingMigrationBlocked($reason);
    }
}

function shoppingCheckpointFile(string $path, bool $digest = false): string
{
    clearstatcache(true, $path);
    $entry = @lstat($path);
    assertShoppingMigration($entry !== false && ($entry['mode'] & 0177777) === 0100600
        && $entry['uid'] === posix_geteuid() && $entry['nlink'] === 1 && realpath($path) === $path,
        'Checkpoint file ownership, permissions or path could not be verified.');
    $stream = @fopen($path, 'rb');
    assertShoppingMigration($stream !== false, 'Cannot read a checkpoint file.');
    try {
        $opened = fstat($stream);
        assertShoppingMigration($opened !== false && $opened['ino'] === $entry['ino'] && $opened['dev'] === $entry['dev']
            && ($opened['mode'] & 0177777) === 0100600 && $opened['uid'] === posix_geteuid() && $opened['nlink'] === 1,
            'Checkpoint file changed while opening.');
        if ($digest) {
            $context = hash_init('sha256');
            assertShoppingMigration(hash_update_stream($context, $stream) === $entry['size'], 'Checkpoint file could not be hashed.');
            $result = hash_final($context);
        } else {
            assertShoppingMigration($entry['size'] < 1048576, 'Checkpoint metadata exceeds the size limit.');
            $result = stream_get_contents($stream, 1048576);
            assertShoppingMigration(is_string($result) && strlen($result) === $entry['size'], 'Checkpoint metadata could not be read.');
        }
        clearstatcache(true, $path);
        $after = @lstat($path);
        assertShoppingMigration($after === $entry || ($after !== false && $after['ino'] === $entry['ino']
            && $after['dev'] === $entry['dev'] && $after['size'] === $entry['size'] && $after['ctime'] === $entry['ctime']
            && $after['mtime'] === $entry['mtime'] && $after['mode'] === $entry['mode']
            && $after['uid'] === $entry['uid'] && $after['nlink'] === $entry['nlink']),
            'Checkpoint file changed while reading.');

        return $result;
    } finally {
        fclose($stream);
    }
}

function shoppingCheckpoint(string $path, string $manifestDigest): array
{
    $root = '/Users/meetsharma/mallverse-recovery';
    assertShoppingMigration(dirname($path) === $root
        && preg_match('/\Acustomer-shopping-pre-migration(?:-[a-zA-Z0-9_]+)?\z/', basename($path)) === 1,
        'Unexpected checkpoint location.');
    foreach ([$root, $path] as $directory) {
        clearstatcache(true, $directory);
        $info = @lstat($directory);
        assertShoppingMigration(realpath($directory) === $directory && $info !== false
            && ($info['mode'] & 0177777) === 0040700 && $info['uid'] === posix_geteuid(),
            'Checkpoint directories must be canonical, owner-owned and mode 0700.');
    }
    $manifest = shoppingCheckpointFile($path.'/SHA256SUMS');
    assertShoppingMigration(hash_equals($manifestDigest, hash('sha256', $manifest)), 'Recovery manifest checksum did not match.');
    $lines = explode("\n", $manifest);
    assertShoppingMigration(count($lines) === 4 && $lines[3] === '', 'Unexpected checkpoint manifest format.');
    foreach (['mallverse_laravel_dev.dump', 'inventory.json', 'RECOVERY.md'] as $index => $name) {
        assertShoppingMigration(preg_match('/\A[a-f0-9]{64}  '.preg_quote($name, '/').'\z/', $lines[$index]) === 1,
            'Unexpected manifest entry.');
        $contents = shoppingCheckpointFile($path.'/'.$name, digest: $index !== 1);
        assertShoppingMigration(hash_equals(substr($lines[$index], 0, 64), $index === 1 ? hash('sha256', $contents) : $contents),
            'A checkpoint file checksum did not match.');
        if ($name === 'inventory.json') {
            $inventory = json_decode($contents, true, 32, JSON_THROW_ON_ERROR);
        }
    }
    assertShoppingMigration(is_array($inventory ?? null) && $inventory['format'] === 1
        && $inventory['source'] === ['mallverse_laravel_dev', '16859', '7720525215699676141', '170012', '55432'],
        'Unexpected checkpoint source identity.');

    return $inventory;
}

function assertShoppingWritersPaused(): void
{
    foreach ([8001, 5173] as $port) {
        $process = proc_open(['/usr/sbin/lsof', '-nP', '-a', "-iTCP:$port", '-sTCP:LISTEN'],
            [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        assertShoppingMigration(is_resource($process), 'Could not verify the maintenance listener state.');
        $output = stream_get_contents($pipes[1]);
        $diagnostics = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        assertShoppingMigration(proc_close($process) === 1 && $output === '' && $diagnostics === '',
            'Stop Laravel on port 8001 and the main Vite server on port 5173 before applying batch 4.');
    }
}

function assertShoppingDatabaseQuiet(PDO $peer, int $migratorPid): void
{
    $query = $peer->prepare(<<<'SQL'
        SELECT count(*) = 1 AND coalesce(bool_and(pid = ? AND usename = 'mallverse_laravel_migrator'
            AND client_addr = '127.0.0.1'), false)
        FROM pg_catalog.pg_stat_activity WHERE datid = 16859 AND pid <> pg_backend_pid()
        SQL);
    $query->execute([$migratorPid]);
    assertShoppingMigration($query->fetchColumn() === true,
        'Another session is connected to the target or the migrator connection could not be attested.');
}

function verifyShoppingMigrationSources(string $base, array $inventory): string
{
    $inventorySql = @file_get_contents($base.'/forward/shopping_checkpoint.sql.template');
    $inventoryHash = '1f03ce5cd69976dd6a2fccaf92dc5c6e8daf798a5a21e002a6e4eb00b07a335d';
    $signatureHash = '7244b13cb00ebb23b5eed205faa536b182bc6dd8ec63fc7422e71aad6c72313a';
    assertShoppingMigration(is_string($inventorySql) && hash('sha256', $inventorySql) === $inventoryHash
        && @hash_file('sha256', $base.'/baseline/signature.sql.template') === $signatureHash
        && @hash_file('sha256', $base.'/forward/run_customer_shopping.php') === '0447bcc109aff211e1a76909868f072c32b0970222f3789188bdb802cd6a16bf'
        && @hash_file('sha256', $base.'/forward/shopping/2027_01_01_000002_add_customer_shopping.php') === '805caa719ae154e683c1e17fd988b070dbcf0f74d8c06e3c3ddaa3efb1a53f1c',
        'The verified migration or checkpoint SQL files have changed.');
    assertShoppingMigration(($inventory['inventory_sql_sha256'] ?? null) === $inventoryHash
        && ($inventory['signature_sql_sha256'] ?? null) === $signatureHash,
        'Checkpoint SQL fingerprints do not match the reviewed migration.');

    return $inventorySql;
}

// The disposable suite loads the source verifier without entering the operator workflow.
if (PHP_SAPI === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') !== __FILE__) {
    return;
}

if (PHP_SAPI !== 'cli' || count($argv) !== 4 || $argv[1] !== '--apply-customer-shopping') {
    fwrite(STDERR, "Usage: php migrate_customer_shopping.php --apply-customer-shopping CHECKPOINT_DIRECTORY MANIFEST_SHA256\n");
    exit(1);
}
if (preg_match('/\A[a-f0-9]{64}\z/', $argv[3]) !== 1) {
    fwrite(STDERR, "The manifest SHA-256 must be exactly 64 lowercase hexadecimal characters. Use the reviewed command in the runbook.\n");
    exit(1);
}
if (! stream_isatty(STDIN)) {
    fwrite(STDERR, "Run this command directly in an interactive maintenance terminal. Do not pipe or redirect standard input.\n");
    exit(1);
}

require __DIR__.'/../vendor/autoload.php';

try {
    $inventory = shoppingCheckpoint($argv[2], $argv[3]);
    $base = __DIR__.'/../database';
    $runner = $base.'/forward/run_customer_shopping.php';
    verifyShoppingMigrationSources($base, $inventory);
    assertShoppingWritersPaused();

    $passfile = '/Users/meetsharma/.pgpass-mallverse-laravel-migrator';
    $pass = @lstat($passfile);
    $socket = '/Users/meetsharma/mallverse/backend/.pgsocket';
    $user = posix_getpwuid(posix_geteuid())['name'] ?? null;
    assertShoppingMigration(getenv('PGPASSFILE') === $passfile && realpath($passfile) === $passfile && $pass !== false
        && ($pass['mode'] & 0177777) === 0100600 && $pass['uid'] === posix_geteuid() && $pass['nlink'] === 1
        && is_string($user) && realpath($socket) === $socket, 'Private credential or approved local socket could not be verified.');
    $options = [PDO::ATTR_TIMEOUT => 3, PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_STRINGIFY_FETCHES => false];
    $peer = new PDO("pgsql:host={$socket};port=55432;dbname=mallverse_laravel_dev;connect_timeout=3", $user, null, $options);
    $peer->exec('SET default_transaction_read_only = on');
    $peer->exec("SET statement_timeout = '5s'");
    $peer->exec('SET search_path = pg_catalog');
    assertShoppingMigration($peer->query(<<<'SQL'
        SELECT system_identifier::text = '7720525215699676141' AND current_database() = 'mallverse_laravel_dev'
            AND current_setting('port') = '55432' AND inet_server_addr() IS NULL
            AND current_setting('server_version_num') = '170012' AND current_setting('transaction_read_only') = 'on'
            AND current_user = session_user
            AND EXISTS (SELECT FROM pg_database WHERE oid = 16859 AND datname = current_database() AND datdba = current_user::regrole)
        FROM pg_control_system()
        SQL)->fetchColumn() === true, 'Unexpected PostgreSQL target or peer identity.');
    $expectedLedger = [
        '0000_00_00_000000_adopt_0002_customer_auth|1',
        '2026_12_31_000001_add_customer_otp_foundation|2',
        '2027_01_01_000001_add_customer_account_details|3',
    ];
    $readLedger = static fn () => $peer->query("SELECT migration || '|' || batch FROM mallverse_history.migrations ORDER BY id")->fetchAll(PDO::FETCH_COLUMN);
    assertShoppingMigration($readLedger() === $expectedLedger, 'Live ledger is not the approved batch-3 state.');
    assertShoppingMigration($peer->query('SELECT version_num FROM mallverse.alembic_version')->fetchAll(PDO::FETCH_COLUMN) === ['0002_customer_auth'],
        'Unexpected historical Alembic revision.');
    try {
        $pdo = new PDO('pgsql:host=127.0.0.1;port=55432;dbname=mallverse_laravel_dev;connect_timeout=3',
            'mallverse_laravel_migrator', null, $options);
    } catch (PDOException) {
        throw new ShoppingMigrationBlocked('Migrator authentication failed. No retry was attempted.');
    }
    $db = new PostgresConnection($pdo, 'mallverse_laravel_dev', '', ['name' => 'customer-shopping']);
    $pid = (int) $db->scalar('SELECT pg_backend_pid()', [], false);
    assertShoppingDatabaseQuiet($peer, $pid);

    $confirmation = 'MIGRATE CUSTOMER SHOPPING mallverse_laravel_dev 16859 BATCH 4';
    fwrite(STDOUT, "After the owner approves this maintenance operation, type {$confirmation}:\n");
    assertShoppingMigration(rtrim((string) fgets(STDIN, 160), "\r\n") === $confirmation, 'Interactive confirmation did not match.');
    assertShoppingWritersPaused();
    assertShoppingMigration(shoppingCheckpoint($argv[2], $argv[3]) === $inventory, 'The checkpoint changed while awaiting confirmation.');
    $inventorySql = verifyShoppingMigrationSources($base, $inventory);

    $tables = ['alembic_version', 'categories', 'customer_addresses', 'customer_sessions', 'customers', 'floors', 'inventory',
        'malls', 'otp_challenges', 'product_media', 'product_variants', 'products', 'store_listings', 'stores'];
    $before = $inventory['state'];
    assertShoppingMigration($before['application_tables'] === $tables, 'Unexpected checkpoint table inventory.');
    $run = require $runner;

    $db->transaction(static function () use ($db, $peer, $pid, $tables, $before, $inventorySql, $run): void {
        $db->statement('SET LOCAL search_path = pg_catalog');
        $db->statement("SET LOCAL lock_timeout = '3s'");
        $db->statement("SET LOCAL statement_timeout = '15s'");
        $db->statement("SET LOCAL timezone = 'UTC'");
        $db->statement("SET LOCAL datestyle = 'ISO,YMD'");
        $db->statement("SET LOCAL bytea_output = 'hex'");
        $db->scalar('SELECT pg_advisory_xact_lock(13801)');
        $locked = implode(', ', array_map(static fn (string $table): string => 'mallverse.'.$table, $tables));
        $db->statement('LOCK TABLE '.$locked.', mallverse_history.migrations IN SHARE ROW EXCLUSIVE MODE');
        assertShoppingDatabaseQuiet($peer, $pid);
        $current = json_decode($db->scalar($inventorySql), true, 32, JSON_THROW_ON_ERROR);
        assertShoppingMigration($current == $before, 'Live inventory differs from the checkpoint. Capture and rehearse a fresh checkpoint.');
        assertShoppingMigration($run($db, $peer) === true, 'The batch-4 migration did not apply.');
        $post = json_decode($db->scalar($inventorySql), true, 32, JSON_THROW_ON_ERROR);
        $history = $post['ledger'];
        $batch4 = array_pop($history);
        assertShoppingMigration($post['rows'] === $current['rows'] && $post['alembic_revision'] === $current['alembic_revision']
            && $history === $current['ledger'] && ($batch4['batch'] ?? null) === 4
            && ($batch4['migration'] ?? null) === '2027_01_01_000002_add_customer_shopping'
            && $db->scalar('SELECT NOT EXISTS (SELECT FROM mallverse.customer_shopping_state)
                AND NOT EXISTS (SELECT FROM mallverse.customer_bag_items)
                AND NOT EXISTS (SELECT FROM mallverse.customer_wishlist_items)
                AND NOT EXISTS (SELECT FROM mallverse.customer_shopping_operations)') === true,
            'Post-migration preservation or ledger verification failed.');
    });
    fwrite(STDOUT, "Customer shopping applied in Laravel batch 4. Transaction committed.\n");
} catch (ShoppingMigrationBlocked $error) {
    fwrite(STDERR, $error->getMessage()." Inspect the qualified ledger read-only before retrying.\n");
    exit(1);
} catch (Throwable) {
    fwrite(STDERR, "Batch 4 did not report a successful commit. Inspect the qualified ledger read-only before retrying.\n");
    exit(1);
}
