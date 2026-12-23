# MallVerse Laravel API

Laravel runs beside FastAPI and serves two health routes, six [catalogue routes](CATALOGUE.md) and four [customer routes](AUTHENTICATION.md). The React client still uses FastAPI for catalogue and customer operations.

## Local setup

The verified stack uses Homebrew PHP 8.4.29 with PDO PostgreSQL, Composer 2.11.4, Laravel 12.77.0, PHPUnit 11.5.58 and PostgreSQL 17. Use the project's locked dependencies. Run these commands from the repository root.

```sh
cd backend-laravel
export PATH="/opt/homebrew/opt/php@8.4/bin:$PATH"
php -v
composer --version
composer check-platform-reqs
```

For a fresh checkout use `composer install` with the lockfile and provision private environment files. Keep existing keys and credentials. The skeleton's automatic setup and post-create migration/key generation scripts have been removed. See the [PostgreSQL baseline and ownership procedure](database/baseline/README.md) before any schema work. The normal application connection must never run migrations.

Use the tracked `.env.example` as a template for the ignored `.env` and `.env.testing`. Provide each private application key and runtime password separately. Keep `DB_URL` empty, `DB_CONNECTION=pgsql`, `DB_HOST=127.0.0.1` and `DB_PORT=55432`. Use the following environment-specific settings.

| File | APP_ENV | DB_DATABASE | DB_USERNAME | Separate migration role |
| --- | --- | --- | --- | --- |
| .env | local | mallverse_laravel_dev | mallverse_laravel_app | mallverse_laravel_migrator |
| .env.testing | testing | mallverse_laravel_test | mallverse_laravel_test_app | mallverse_laravel_test_migrator |

Migration credentials belong exclusively to separately authorized schema work. The existing `mallverse` schema is provisioned outside Laravel. Leave the skeleton migrations unused. Both files can use the following in-memory drivers, which are mandatory for tests.

```dotenv
CACHE_STORE=array
SESSION_DRIVER=array
MAIL_MAILER=array
QUEUE_CONNECTION=sync
```

Start the local service only when port 8001 is free.

```sh
php artisan serve --host=127.0.0.1 --port=8001
```

## HTTP contract

Laravel registers `routes/api.php` under `/api` in `bootstrap/app.php`. Use the canonical paths below. The framework's separate `/up` route is outside this contract.

| GET path | HTTP 200 JSON | Dependency |
| --- | --- | --- |
| /api/v1/health/live | `{"status":"live"}` | Application only |
| /api/v1/health/ready | `{"status":"ready"}` | One read-only PostgreSQL metadata query |

Readiness verifies the database, current runtime role, existence of `mallverse.alembic_version` and SELECT privileges on all nine ordinary catalogue tables. These are malls, floors, stores, categories, products, product_variants, store_listings, inventory and product_media. Empty tables are valid. The check requires neither a specific Alembic revision nor access to version contents. Connection failures or missing prerequisites return 503.

Each API request receives a fresh lowercase UUIDv4 in 32-character hex form as `X-Request-ID`. Incoming IDs are discarded. Errors use `application/problem+json` with the same identifier in the body. For example, a readiness failure returns

```json
{
  "type": "urn:mallverse:problem:service_not_ready",
  "title": "Catalogue service is not ready.",
  "status": 503,
  "code": "service_not_ready",
  "request_id": "01f80000000040008000000000000000"
}
```

Missing routes use `404 http_404`, unsupported methods use `405 http_405` with `Allow: GET`, validation failures use `422 invalid_request`, and unexpected failures use `500 internal_error`. Health endpoints take no validated inputs. Tests exercise validation and exceptions on temporary routes. Logs for unexpected API exceptions include the generated ID and error class only.

Laravel's route list includes implicit HEAD. The browser policy returns 405 for HEAD and OPTIONS on health paths to match FastAPI. Laravel normalizes trailing slashes while FastAPI normally redirects to the canonical URL. Laravel's connection timeout depends on the installed PDO/libpq settings. FastAPI explicitly sets three-second connection and statement timeouts.

## Customer browser policy

Credentialed CORS applies only under `/api/v1/auth/`, including browser preflights. Health routes have no cross-origin grants. Local and testing defaults allow exactly `http://localhost:5173` and `http://127.0.0.1:5173`. Set `AUTH_ORIGINS` to a comma-separated list of exact origins. Production requires explicit HTTPS domain origins and `APP_DEBUG=false`. Empty or rejected entries grant no access. Wildcards are excluded.

Preflights follow FastAPI's plain-text 200 or 400 responses without a request ID. The policy allows GET and POST, the standard safelisted headers and X-MallVerse-CSRF, with a 600-second cache lifetime. No additional response headers are exposed. An unapproved origin on an ordinary auth-path request receives 403 `origin_denied`.

See [AUTHENTICATION.md](AUTHENTICATION.md) for the request contract, cookie and session lifecycle, production requirements, rate limits and isolated verification. PHP must support Argon2id, intl, mbstring and PDO PostgreSQL. The interoperability test also uses the existing Python backend virtual environment.

## Verification

Run the suite serially with uncached configuration. All application tests must extend `Tests\TestCase`. The base class checks effective settings before connecting and verifies the live database, current user and session user before test traits run. Use only the provisioned test database. Avoid parallel database creation, resets and migration hooks.

```sh
vendor/bin/phpunit
vendor/bin/pint --test
composer validate --strict
php artisan route:list --path=api
for port in 8000 8001; do
  curl -i "http://127.0.0.1:$port/api/v1/health/live"
  curl -i "http://127.0.0.1:$port/api/v1/health/ready"
done
```
