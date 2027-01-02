<?php

// Isolated disposable PostgreSQL 17 concurrency worker for checkout regression tests (port 55433 only).
declare(strict_types=1);

use App\Commerce\Payments\PaymentProviderRegistry;
use App\Commerce\Policy\CommercePolicyPublisher;
use App\Commerce\Policy\CommercePolicyRepository;
use App\Commerce\Policy\PolicyConflictException;
use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\Checkout\CustomerCheckout;
use App\Customer\CustomerSessions;
use App\Customer\Shopping\CustomerShopping;
use App\Database\PostgresBaseline;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Database\PostgresConnection;
use Illuminate\Database\QueryException;

if (PHP_SAPI !== 'cli') {
    exit(2);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

$emit = static function (array $payload, int $exitCode = 0): never {
    fwrite(STDOUT, json_encode($payload, JSON_THROW_ON_ERROR)."\n");
    exit($exitCode);
};

$conn = null;
try {
    $rawPayload = stream_get_contents(STDIN);
    if (! is_string($rawPayload) || $rawPayload === '') {
        throw new RuntimeException('Missing worker request payload.');
    }
    $req = json_decode($rawPayload, true, 16, JSON_THROW_ON_ERROR);
    if (! is_array($req)) {
        throw new RuntimeException('Invalid worker request payload.');
    }

    $root = (string) ($req['root'] ?? '');
    $name = (string) ($req['database'] ?? '');
    $system = (string) ($req['system'] ?? '');
    $protected = (string) ($req['protected'] ?? '');
    $storage = (string) ($req['storage'] ?? '');
    $action = (string) ($req['action'] ?? '');
    $args = is_array($req['args'] ?? null) ? $req['args'] : [];

    PostgresBaseline::checkTarget($name);
    $storageEntry = @lstat($storage);
    $storageParent = dirname(__DIR__, 2);
    if (preg_match('~\A/private/tmp/mallverse-pg17\.[a-zA-Z0-9]{12}\z~', $root) !== 1
        || realpath($root) !== $root
        || (fileperms($root) & 0777) !== 0700
        || realpath($root.'/socket') !== $root.'/socket'
        || dirname($storage) !== $storageParent
        || preg_match('/\A\.customer-checkout-test-[a-f0-9]{16}\z/', basename($storage)) !== 1
        || realpath($storage) !== $storage
        || $storageEntry === false
        || ($storageEntry['mode'] & 0177777) !== 0040700
        || $storageEntry['uid'] !== posix_geteuid()) {
        throw new RuntimeException('Unsafe disposable worker environment.');
    }

    $roleSuffix = $action === 'publish_policy' ? '_migrator' : '_app';
    $dsn = "pgsql:host={$root}/socket;port=55433;dbname={$name};connect_timeout=3";
    $pdo = new PDO($dsn, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_STRINGIFY_FETCHES => false,
    ]);
    $conn = new PostgresConnection($pdo, $name, '', ['name' => 'checkout-concurrency-worker']);

    $identityRow = (array) $conn->selectOne(<<<'SQL'
        SELECT system_identifier::text AS sysid,
               current_setting('port') AS port,
               current_setting('data_directory') AS data_dir,
               current_setting('unix_socket_directories') AS sock_dir,
               current_setting('listen_addresses') AS listen_addr,
               current_setting('hba_file') AS hba_file,
               current_database() AS db_name
        FROM pg_control_system()
        SQL);
    $identity = array_map('strval', array_values($identityRow));
    if (array_pop($identity) !== $name) {
        throw new RuntimeException('Unexpected disposable worker database.');
    }
    PostgresBaseline::checkCluster($root, $system, $protected, $identity);

    $roleName = $name.$roleSuffix;
    $conn->statement('SET ROLE "'.$roleName.'"');
    $pid = (int) $conn->scalar('SELECT pg_backend_pid()');
    if (is_string($req['app_name'] ?? null) && preg_match('/\Amv_[a-z0-9_]{1,40}\z/', $req['app_name']) === 1) {
        $conn->statement("SELECT set_config('application_name', ?, false)", [$req['app_name']]);
    }

    putenv('APP_ENV=testing');
    $app = require dirname(__DIR__, 2).'/bootstrap/app.php';
    $app->useEnvironmentPath($root);
    $app->useStoragePath((string) realpath($storage));
    $app->make(Kernel::class)->bootstrap();
    config([
        'app.key' => (string) ($req['app_key'] ?? ('base64:'.base64_encode(random_bytes(32)))),
        'customer.secure' => false,
        'logging.default' => 'single',
        'logging.channels.single.path' => $storage.'/checkout.log',
    ]);

    $policyRepo = new CommercePolicyRepository;
    $sessions = new CustomerSessions($conn, new AuthLimiter);
    $checkout = new CustomerCheckout($conn, $sessions, $policyRepo, PaymentProviderRegistry::defaults());
    $shopping = new CustomerShopping($conn, $sessions);
    $publisher = new CommercePolicyPublisher($policyRepo);

    $barrier = $req['barrier_file'] ?? null;
    if ($barrier !== null) {
        if (! is_string($barrier) || dirname($barrier) !== $root
            || preg_match('/\As76_(?:both_barrier|race_[0-9]+)\z/', basename($barrier)) !== 1) {
            throw new RuntimeException('Unsafe disposable worker barrier.');
        }
        $ready = $barrier.'.'.getmypid().'.ready';
        $readyHandle = @fopen($ready, 'x');
        if ($readyHandle === false) {
            throw new RuntimeException('Could not signal worker readiness.');
        }
        fclose($readyHandle);
        $deadline = hrtime(true) + 4_000_000_000;
        do {
            clearstatcache(true, $barrier);
            if (is_file($barrier) && ! is_link($barrier)) {
                break;
            }
            usleep(5_000);
        } while (hrtime(true) < $deadline);
        if (hrtime(true) >= $deadline) {
            throw new RuntimeException('Disposable worker barrier timed out.');
        }
    }

    switch ($action) {
        case 'place_order':
            $res = $checkout->placeOrder(
                $args['token'] ?? null,
                json_encode($args['body'], JSON_THROW_ON_ERROR),
                $args['ip'] ?? '198.51.100.240',
            );
            $emit(['pid' => $pid, 'status' => $res['status'], 'code' => null, 'body' => $res['body']]);

        case 'publish_policy':
            $published = $publisher->publish(
                $conn,
                $args['settings'],
                (int) $args['expected_version'],
                'admin_user',
                (string) $args['actor_ref'],
                (string) $args['reason'],
            );
            $emit([
                'pid' => $pid,
                'status' => 200,
                'code' => null,
                'body' => [
                    'id' => $published->id,
                    'version' => $published->version,
                    'settings' => $published->settingsArray(),
                ],
            ]);

        case 'revoke_session':
            $conn->transaction(static function () use ($conn, $sessions, $args): void {
                $conn->statement("SET LOCAL lock_timeout = '2s'");
                $conn->statement("SET LOCAL statement_timeout = '5s'");
                $sessions->revoke($args['token'] ?? null);
            });
            $emit(['pid' => $pid, 'status' => 200, 'code' => null, 'body' => ['revoked' => true]]);

        case 'rotate_session':
            $newToken = $conn->transaction(static function () use ($conn, $sessions, $args): string {
                $conn->statement("SET LOCAL lock_timeout = '2s'");
                $conn->statement("SET LOCAL statement_timeout = '5s'");

                return $sessions->start((string) $args['customer_id'], $args['presented'] ?? null, (int) ($args['seconds'] ?? 3600));
            });
            $emit(['pid' => $pid, 'status' => 200, 'code' => null, 'body' => ['new_token' => $newToken]]);

        case 'bag_update':
            $snap = $shopping->bagUpdate(
                $args['token'] ?? null,
                (string) $args['listing_id'],
                json_encode($args['body'], JSON_THROW_ON_ERROR),
            );
            $emit(['pid' => $pid, 'status' => 200, 'code' => null, 'body' => $snap]);

        case 'bag_remove':
            $snap = $shopping->bagRemove(
                $args['token'] ?? null,
                (string) $args['listing_id'],
                (int) $args['expected_revision'],
            );
            $emit(['pid' => $pid, 'status' => 200, 'code' => null, 'body' => $snap]);

        case 'bag_add':
            $snap = $shopping->bagAdd(
                $args['token'] ?? null,
                json_encode($args['body'], JSON_THROW_ON_ERROR),
            );
            $emit(['pid' => $pid, 'status' => 200, 'code' => null, 'body' => $snap]);

        default:
            throw new RuntimeException('Unknown worker action.');
    }
} catch (AuthProblem $error) {
    $rendered = $error->render(request());
    $payload = json_decode((string) $rendered->getContent(), true);
    $emit([
        'pid' => $pid ?? null,
        'status' => $error->getCode(),
        'code' => $payload['code'] ?? null,
        'body' => $payload,
    ]);
} catch (PolicyConflictException $error) {
    $emit([
        'pid' => $pid ?? null,
        'status' => 409,
        'code' => 'policy_conflict',
        'body' => ['message' => $error->getMessage()],
    ]);
} catch (QueryException $error) {
    $emit([
        'pid' => $pid ?? null,
        'status' => 500,
        'code' => (string) ($error->errorInfo[0] ?? $error->getCode()),
        'body' => ['sqlstate' => (string) ($error->errorInfo[0] ?? $error->getCode())],
    ]);
} catch (Throwable $error) {
    $emit([
        'pid' => $pid ?? null,
        'status' => 500,
        'code' => get_class($error),
        'body' => ['error' => get_class($error), 'location' => basename($error->getFile()).':'.$error->getLine()],
    ], 1);
} finally {
    if ($conn instanceof PostgresConnection) {
        $conn->disconnect();
    }
}
