<?php

// Local PostgreSQL 17 verification only. No application boot, .env, external target or user SQL.
use App\Database\PostgresBaseline;
use Illuminate\Database\PostgresConnection;
use PgSql\Connection;
use PgSql\Result;

if (PHP_SAPI !== 'cli' || $argc !== 2 || ! in_array($argv[1], ['--preflight', '--disposable', '--otp-foundation', '--otp-api', '--customer-account', '--customer-shopping', '--customer-checkout'], true)) {
    exit(2);
}

require __DIR__.'/../vendor/autoload.php';

function ensureBaseline(bool $ok): void
{
    if (! $ok) {
        throw new RuntimeException('Safety assertion failed.');
    }
}

function adminQuery(Connection $admin, string $sql): Result
{
    $result = @pg_query($admin, $sql);
    ensureBaseline($result !== false);

    return $result;
}

function adminValue(Connection $admin, string $sql): string
{
    $result = adminQuery($admin, $sql);
    ensureBaseline(pg_num_rows($result) === 1);

    return pg_fetch_result($result, 0, 0);
}

function verifyDisposable(string $mode): void
{
    $name = (string) getenv('MV_DATABASE');
    PostgresBaseline::checkTarget($name);
    $app = $name.'_app';
    $owner = $name.'_migrator';
    $root = (string) getenv('MV_ROOT');
    ensureBaseline(preg_match('~\A/private/tmp/mallverse-pg17\.[a-zA-Z0-9]{12}\z~', $root) === 1
        && realpath($root) === $root && (fileperms($root) & 0777) === 0700
        && realpath($root.'/data') === $root.'/data' && realpath($root.'/socket') === $root.'/socket');
    $peer = "host=$root/socket port=55433 connect_timeout=3 dbname=";
    $check = static function (Connection $connection, string $database) use ($root): void {
        $identity = pg_fetch_row(adminQuery($connection, <<<'SQL'
            SELECT system_identifier, current_setting('port'), current_setting('data_directory'),
                   current_setting('unix_socket_directories'), current_setting('listen_addresses'),
                   current_setting('hba_file'), current_database()
            FROM pg_control_system()
            SQL));
        ensureBaseline(array_pop($identity) === $database);
        PostgresBaseline::checkCluster($root, (string) getenv('MV_SYSTEM'), (string) getenv('MV_PROTECTED'), $identity);
    };
    $admin = @pg_connect($peer.'postgres');
    ensureBaseline($admin !== false);
    $absent = "SELECT NOT EXISTS (SELECT FROM pg_database WHERE datname='$name')
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('$app','$owner'))";
    adminQuery($admin, 'BEGIN READ ONLY');
    $check($admin, 'postgres');
    ensureBaseline(adminValue($admin, <<<'SQL'
        SELECT current_database()='postgres' AND inet_server_addr() IS NULL AND session_user=current_user
            AND rolsuper AND current_setting('server_version_num')::int / 10000=17
            AND current_setting('password_encryption')='scram-sha-256'
            AND current_setting('log_statement')='none'
            AND current_setting('log_min_duration_statement')='-1'
            AND EXISTS (SELECT FROM pg_hba_file_rules WHERE type='local' AND auth_method='peer')
            AND (SELECT count(*)=3 FROM pg_hba_file_rules)
            AND NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('postgres','template0','template1'))
            AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname LIKE 'mallverse%')
        FROM pg_roles WHERE rolname=current_user
        SQL) === 't');
    ensureBaseline(adminValue($admin, $absent) === 't');
    // Fail before provisioning when the on-disk rules cannot establish a loopback SCRAM path.
    // A matching file entry is only a prerequisite. Both actual logins still have to succeed.
    $eligible = adminValue($admin, <<<SQL
        SELECT NOT EXISTS (SELECT FROM pg_hba_file_rules WHERE error IS NOT NULL)
            AND NOT EXISTS (
                SELECT FROM (VALUES ('$owner'), ('$app')) AS expected(role_name)
                WHERE NOT EXISTS (
                    SELECT FROM pg_hba_file_rules
                    WHERE type='host' AND address='127.0.0.1' AND netmask='255.255.255.255'
                        AND auth_method='scram-sha-256'
                        AND database=ARRAY['$name']::text[]
                        AND user_name=ARRAY[role_name]::text[]
                )
            )
        SQL);
    adminQuery($admin, 'COMMIT');
    echo "PASS verified local cluster, ACLs and unused names: $name\n";
    if ($eligible !== 't') {
        fwrite(STDERR, "BLOCKED no confirmed loopback SCRAM rule for both disposable identities. Nothing provisioned.\n");
        exit(1);
    }
    if ($mode === '--preflight') {
        echo "PASS read-only prerequisites. No connections as disposable roles attempted.\n";

        return;
    }

    $databaseOid = null;
    $roles = [];
    $connections = [];
    $setup = null;
    try {
        foreach (['postgres', 'template0', 'template1'] as $system) {
            adminQuery($admin, "REVOKE CONNECT, TEMPORARY ON DATABASE $system FROM PUBLIC");
        }
        adminQuery($admin, "CREATE DATABASE $name TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' ALLOW_CONNECTIONS false");
        $databaseOid = adminValue($admin, "SELECT oid FROM pg_database WHERE datname='$name' AND datdba=current_user::regrole");
        adminQuery($admin, "REVOKE ALL ON DATABASE $name FROM PUBLIC");
        adminQuery($admin, "ALTER DATABASE $name ALLOW_CONNECTIONS true");
        $withContender = in_array($mode, ['--otp-api', '--customer-account', '--customer-shopping', '--customer-checkout'], true);
        foreach ([$owner, $app] as $role) {
            $limit = $withContender && ($role === $app || ($mode === '--customer-checkout' && $role === $owner)) ? 2 : 1;
            adminQuery($admin, "CREATE ROLE $role NOLOGIN NOINHERIT CONNECTION LIMIT $limit");
            $roles[$role] = adminValue($admin, "SELECT oid FROM pg_roles WHERE rolname='$role'");
            ensureBaseline(adminValue($admin, "SELECT NOT EXISTS (SELECT FROM pg_database
                WHERE datname <> '$name'
                AND has_database_privilege('$role',oid,'CONNECT'))") === 't');
            adminQuery($admin, "GRANT CONNECT ON DATABASE $name TO $role");
        }

        $setup = @pg_connect($peer.$name);
        ensureBaseline($setup !== false && adminValue($setup, 'SELECT oid FROM pg_database WHERE datname=current_database()') === $databaseOid);
        $check($setup, $name);
        adminQuery($setup, "CREATE SCHEMA mallverse AUTHORIZATION $owner");
        adminQuery($setup, "CREATE SCHEMA mallverse_history AUTHORIZATION $owner");
        adminQuery($setup, "GRANT USAGE ON SCHEMA mallverse TO $app");
        pg_close($setup);
        $setup = null;

        // Permit one SCRAM connection per role, then close the login window immediately.
        foreach ($roles as $role => $oid) {
            $password = bin2hex(random_bytes(32));
            ensureBaseline(@pg_change_password($admin, $role, $password));
            adminQuery($admin, "ALTER ROLE $role LOGIN");
            try {
                $connections[$role] = new PostgresConnection(
                    new PDO("pgsql:host=127.0.0.1;port=55433;dbname=$name", $role, $password), $name, '', ['name' => 'baseline']
                );
                if ($withContender && $role === $app) {
                    $connections['contender'] = new PostgresConnection(
                        new PDO("pgsql:host=127.0.0.1;port=55433;dbname=$name", $role, $password), $name, '', ['name' => 'contender']
                    );
                }
                if ($mode === '--customer-checkout' && $role === $owner) {
                    $connections['owner_contender'] = new PostgresConnection(
                        new PDO("pgsql:host=127.0.0.1;port=55433;dbname=$name", $role, $password), $name, '', ['name' => 'owner_contender']
                    );
                }
            } finally {
                unset($password);
                adminQuery($admin, "ALTER ROLE $role NOLOGIN PASSWORD NULL");
            }
            // Tie the authenticated TCP backend to this already verified cluster.
            $pid = (int) $connections[$role]->scalar('SELECT pg_backend_pid()');
            ensureBaseline(adminValue($admin, "SELECT count(*) FROM pg_stat_activity
                WHERE pid=$pid AND datid=$databaseOid AND usesysid=$oid AND client_addr='127.0.0.1'") === '1');
            ensureBaseline($connections[$role]->scalar('SELECT oid = ? AND session_user=current_user AND
                current_user::regrole::oid = ? FROM pg_database WHERE datname=current_database()', [$databaseOid, $oid]));
        }
        echo "PASS separate verified connections, no other application database access, logins disabled\n";
        if ($withContender) {
            $pid = (int) $connections['contender']->scalar('SELECT pg_backend_pid()');
            $appOid = $roles[$app];
            ensureBaseline(adminValue($admin, "SELECT count(*) FROM pg_stat_activity
                WHERE pid=$pid AND datid=$databaseOid AND usesysid=$appOid AND client_addr='127.0.0.1'") === '1');
            $verify = match ($mode) {
                '--customer-checkout' => require __DIR__.'/../tests/Baseline/verify_customer_checkout.php',
                '--customer-shopping' => require __DIR__.'/../tests/Baseline/verify_customer_shopping.php',
                '--customer-account' => require __DIR__.'/../tests/Baseline/verify_customer_account.php',
                default => require __DIR__.'/../tests/Baseline/verify_otp_api.php',
            };
            if ($mode === '--customer-checkout') {
                $ownerPid = (int) $connections['owner_contender']->scalar('SELECT pg_backend_pid()');
                $ownerOid = $roles[$owner];
                ensureBaseline(adminValue($admin, "SELECT count(*) FROM pg_stat_activity
                    WHERE pid=$ownerPid AND datid=$databaseOid AND usesysid=$ownerOid AND client_addr='127.0.0.1'") === '1');
                $verify($connections[$owner], $connections['owner_contender'], $connections[$app], $connections['contender'], $name, $root);
            } else {
                $verify($connections[$owner], $connections[$app], $connections['contender'], $name, $root);
            }

            return;
        }
        $verify = $mode === '--otp-foundation'
            ? require __DIR__.'/../tests/Baseline/verify_otp_foundation.php'
            : require __DIR__.'/../tests/Baseline/verify.php';
        $verify($connections[$owner], $connections[$app], $name);
    } finally {
        if ($setup instanceof Connection) {
            pg_close($setup);
        }
        foreach ($connections as $connection) {
            $connection->disconnect();
        }
        $check($admin, 'postgres');
        // No FORCE, no termination of other sessions, no name-only cleanup.
        if ($databaseOid !== null) {
            ensureBaseline(adminValue($admin, "SELECT oid FROM pg_database WHERE datname='$name' AND datdba=current_user::regrole") === $databaseOid);
            adminQuery($admin, "DROP DATABASE $name");
        }
        foreach ($roles as $role => $oid) {
            ensureBaseline(adminValue($admin, "SELECT oid FROM pg_roles WHERE rolname='$role'") === $oid);
            adminQuery($admin, "DROP ROLE $role");
        }
        ensureBaseline(adminValue($admin, $absent) === 't');
        echo "PASS disposable database and roles absent\n";
    }
}

try {
    verifyDisposable($argv[1]);
} catch (Throwable $e) {
    // Never emit driver messages, credentials, SQL bindings or exception traces.
    fwrite(STDERR, 'BLOCKED '.get_class($e).' at '.basename($e->getFile()).':'.$e->getLine()."\n");
    foreach ($e->getTrace() as $frame) {
        if (isset($frame['file']) && ! str_contains($frame['file'], '/vendor/')) {
            fwrite(STDERR, basename($frame['file']).':'.$frame['line']."\n");
        }
    }
    exit(1);
}
