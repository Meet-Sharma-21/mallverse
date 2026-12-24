<?php

use Illuminate\Support\Str;
use Pdo\Mysql;

// libpq treats non-positive timeouts as unbounded. Cache only a validated integer.
$connectTimeout = env('DB_CONNECT_TIMEOUT');
$connectTimeout = is_string($connectTimeout) && preg_match('/\A(?:[2-9]|10)\z/', $connectTimeout)
    ? (int) $connectTimeout : 3;

$pgsqlLocal = in_array(env('APP_ENV'), ['local', 'testing'], true);
$pgsqlHost = env('DB_HOST', '127.0.0.1');
$pgsqlUrl = env('DB_URL');
$pgsqlSslMode = env('DB_SSLMODE');
$pgsqlSslMode = ($pgsqlSslMode === null || $pgsqlSslMode === '')
    ? ($pgsqlLocal ? 'prefer' : 'verify-full')
    : $pgsqlSslMode;

$normalizePgSslFile = static function (mixed $raw, bool $checkPrivateKeyMode = false): ?string {
    if ($raw === null || $raw === '') {
        return null;
    }
    if (! is_string($raw) || preg_match('~\A/(?:[^\x00-\x1f\x7f;\'"\\\\,\s]+)\z~D', $raw) !== 1
        || preg_match('~/(?:\.|\.\.)(?:/|$)~D', $raw) === 1
        || ! is_file($raw) || ! is_readable($raw)) {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    if ($checkPrivateKeyMode) {
        clearstatcache(true, $raw);
        $perms = @fileperms($raw);
        $owner = @fileowner($raw);
        $euid = function_exists('posix_geteuid') ? posix_geteuid() : null;
        if ($perms === false || $owner === false) {
            throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
        }
        // Match libpq fe-secure-openssl.c rules:
        // - root-owned keys may grant restricted group read (e.g. 0640/0440), never g+wx/o+rwx.
        // - runtime-owned keys must forbid all group/other and execute bits (e.g. 0600/0400).
        // - keys owned by any other user are rejected.
        if ($owner === 0) {
            if (($perms & 0137) !== 0) {
                throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
            }
        } elseif ($euid !== null && $owner !== $euid) {
            throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
        } elseif (($perms & 0177) !== 0) {
            throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
        }
    }

    return $raw;
};

$pgsqlPort = env('DB_PORT', '5432');
$pgsqlDatabase = env('DB_DATABASE', 'laravel');
$pgsqlCharset = env('DB_CHARSET', 'utf8');

$pgsqlRootCertRaw = env('DB_SSLROOTCERT');
$pgsqlSslRootCert = null;
if ($pgsqlRootCertRaw !== null && $pgsqlRootCertRaw !== '') {
    $pgsqlSslRootCert = $pgsqlRootCertRaw === 'system'
        ? 'system'
        : $normalizePgSslFile($pgsqlRootCertRaw);
}
$pgsqlSslCert = $normalizePgSslFile(env('DB_SSLCERT'));
$pgsqlSslKey = $normalizePgSslFile(env('DB_SSLKEY'), true);

if (($pgsqlSslCert === null) !== ($pgsqlSslKey === null)) {
    throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
}

if (! $pgsqlLocal) {
    if ($pgsqlUrl !== null && $pgsqlUrl !== '') {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    if (! is_string($pgsqlHost) || $pgsqlHost === ''
        || preg_match('~[\x00-\x1f\x7f;\'"\\\\\s,]~', $pgsqlHost) === 1
        || preg_match('~/(?:\.|\.\.)(?:/|$)~D', $pgsqlHost) === 1) {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    $validPort = (is_string($pgsqlPort) && preg_match('/\A[1-9][0-9]{0,4}\z/D', $pgsqlPort) === 1 && (int) $pgsqlPort <= 65535)
        || (is_int($pgsqlPort) && $pgsqlPort >= 1 && $pgsqlPort <= 65535);
    if (! $validPort) {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    if (! is_string($pgsqlDatabase) || preg_match('/\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}\z/D', $pgsqlDatabase) !== 1) {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    if (! is_string($pgsqlCharset) || preg_match('/\A[A-Za-z0-9][A-Za-z0-9_-]{0,31}\z/D', $pgsqlCharset) !== 1) {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    $pgsqlPort = (string) $pgsqlPort;
    $isUnixSocket = str_starts_with($pgsqlHost, '/');
    if ($isUnixSocket) {
        if (! in_array($pgsqlSslMode, ['disable', 'verify-full'], true)) {
            throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
        }
    } elseif ($pgsqlSslMode !== 'verify-full') {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
    if ($pgsqlSslMode === 'disable' && ($pgsqlSslCert !== null || $pgsqlSslRootCert !== null)) {
        throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
    }
} elseif (! is_string($pgsqlSslMode)
    || ! in_array($pgsqlSslMode, ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'], true)) {
    throw new RuntimeException('Invalid PostgreSQL TLS configuration.');
}

$pgsqlSslConfig = array_filter([
    'sslmode' => $pgsqlSslMode,
    'sslrootcert' => $pgsqlSslRootCert,
    'sslcert' => $pgsqlSslCert,
    'sslkey' => $pgsqlSslKey,
], static fn (?string $value): bool => $value !== null);

return [

    /*
    |--------------------------------------------------------------------------
    | Default Database Connection Name
    |--------------------------------------------------------------------------
    |
    | Here you may specify which of the database connections below you wish
    | to use as your default connection for database operations. This is
    | the connection which will be utilized unless another connection
    | is explicitly specified when you execute a query / statement.
    |
    */

    'default' => env('DB_CONNECTION', 'sqlite'),

    /*
    |--------------------------------------------------------------------------
    | Database Connections
    |--------------------------------------------------------------------------
    |
    | Below are all of the database connections defined for your application.
    | An example configuration is provided for each database system which
    | is supported by Laravel. You're free to add / remove connections.
    |
    */

    'connections' => [

        'sqlite' => [
            'driver' => 'sqlite',
            'url' => env('DB_URL'),
            'database' => env('DB_DATABASE', database_path('database.sqlite')),
            'prefix' => '',
            'foreign_key_constraints' => env('DB_FOREIGN_KEYS', true),
            'busy_timeout' => null,
            'journal_mode' => null,
            'synchronous' => null,
            'transaction_mode' => 'DEFERRED',
        ],

        'mysql' => [
            'driver' => 'mysql',
            'url' => env('DB_URL'),
            'host' => env('DB_HOST', '127.0.0.1'),
            'port' => env('DB_PORT', '3306'),
            'database' => env('DB_DATABASE', 'laravel'),
            'username' => env('DB_USERNAME', 'root'),
            'password' => env('DB_PASSWORD', ''),
            'unix_socket' => env('DB_SOCKET', ''),
            'charset' => env('DB_CHARSET', 'utf8mb4'),
            'collation' => env('DB_COLLATION', 'utf8mb4_unicode_ci'),
            'prefix' => '',
            'prefix_indexes' => true,
            'strict' => true,
            'engine' => null,
            'options' => extension_loaded('pdo_mysql') ? array_filter([
                (PHP_VERSION_ID >= 80500 ? Mysql::ATTR_SSL_CA : PDO::MYSQL_ATTR_SSL_CA) => env('MYSQL_ATTR_SSL_CA'),
            ]) : [],
        ],

        'mariadb' => [
            'driver' => 'mariadb',
            'url' => env('DB_URL'),
            'host' => env('DB_HOST', '127.0.0.1'),
            'port' => env('DB_PORT', '3306'),
            'database' => env('DB_DATABASE', 'laravel'),
            'username' => env('DB_USERNAME', 'root'),
            'password' => env('DB_PASSWORD', ''),
            'unix_socket' => env('DB_SOCKET', ''),
            'charset' => env('DB_CHARSET', 'utf8mb4'),
            'collation' => env('DB_COLLATION', 'utf8mb4_unicode_ci'),
            'prefix' => '',
            'prefix_indexes' => true,
            'strict' => true,
            'engine' => null,
            'options' => extension_loaded('pdo_mysql') ? array_filter([
                (PHP_VERSION_ID >= 80500 ? Mysql::ATTR_SSL_CA : PDO::MYSQL_ATTR_SSL_CA) => env('MYSQL_ATTR_SSL_CA'),
            ]) : [],
        ],

        'pgsql' => [
            'driver' => 'pgsql',
            'url' => $pgsqlLocal ? $pgsqlUrl : null,
            'host' => $pgsqlHost,
            'port' => $pgsqlPort,
            'database' => $pgsqlDatabase,
            'username' => env('DB_USERNAME', 'root'),
            'password' => env('DB_PASSWORD', ''),
            'charset' => $pgsqlCharset,
            'prefix' => '',
            'prefix_indexes' => true,
            'search_path' => 'public',
            ...$pgsqlSslConfig,
            'options' => [PDO::ATTR_TIMEOUT => $connectTimeout],
        ],

        'sqlsrv' => [
            'driver' => 'sqlsrv',
            'url' => env('DB_URL'),
            'host' => env('DB_HOST', 'localhost'),
            'port' => env('DB_PORT', '1433'),
            'database' => env('DB_DATABASE', 'laravel'),
            'username' => env('DB_USERNAME', 'root'),
            'password' => env('DB_PASSWORD', ''),
            'charset' => env('DB_CHARSET', 'utf8'),
            'prefix' => '',
            'prefix_indexes' => true,
            // 'encrypt' => env('DB_ENCRYPT', 'yes'),
            // 'trust_server_certificate' => env('DB_TRUST_SERVER_CERTIFICATE', 'false'),
        ],

    ],

    /*
    |--------------------------------------------------------------------------
    | Migration Repository Table
    |--------------------------------------------------------------------------
    |
    | This table keeps track of all the migrations that have already run for
    | your application. Using this information, we can determine which of
    | the migrations on disk haven't actually been run on the database.
    |
    */

    'migrations' => [
        'table' => 'migrations',
        'update_date_on_publish' => true,
    ],

    /*
    |--------------------------------------------------------------------------
    | Redis Databases
    |--------------------------------------------------------------------------
    |
    | Redis is an open source, fast, and advanced key-value store that also
    | provides a richer body of commands than a typical key-value system
    | such as Memcached. You may define your connection settings here.
    |
    */

    'redis' => [

        'client' => env('REDIS_CLIENT', 'phpredis'),

        'options' => [
            'cluster' => env('REDIS_CLUSTER', 'redis'),
            'prefix' => env('REDIS_PREFIX', Str::slug((string) env('APP_NAME', 'laravel')).'-database-'),
            'persistent' => env('REDIS_PERSISTENT', false),
        ],

        'default' => [
            'url' => env('REDIS_URL'),
            'host' => env('REDIS_HOST', '127.0.0.1'),
            'username' => env('REDIS_USERNAME'),
            'password' => env('REDIS_PASSWORD'),
            'port' => env('REDIS_PORT', '6379'),
            'database' => env('REDIS_DB', '0'),
            'max_retries' => env('REDIS_MAX_RETRIES', 3),
            'backoff_algorithm' => env('REDIS_BACKOFF_ALGORITHM', 'decorrelated_jitter'),
            'backoff_base' => env('REDIS_BACKOFF_BASE', 100),
            'backoff_cap' => env('REDIS_BACKOFF_CAP', 1000),
        ],

        'cache' => [
            'url' => env('REDIS_URL'),
            'host' => env('REDIS_HOST', '127.0.0.1'),
            'username' => env('REDIS_USERNAME'),
            'password' => env('REDIS_PASSWORD'),
            'port' => env('REDIS_PORT', '6379'),
            'database' => env('REDIS_CACHE_DB', '1'),
            'max_retries' => env('REDIS_MAX_RETRIES', 3),
            'backoff_algorithm' => env('REDIS_BACKOFF_ALGORITHM', 'decorrelated_jitter'),
            'backoff_base' => env('REDIS_BACKOFF_BASE', 100),
            'backoff_cap' => env('REDIS_BACKOFF_CAP', 1000),
        ],

    ],

];
