# MallVerse backend

The FastAPI application provides catalogue, health and customer authentication endpoints. PostgreSQL must already be running for the readiness check and migrations.

## Start locally

Use Python 3.13 and the backend virtual environment. From the repository root, run

```sh
cd backend
.venv/bin/python -m pip install --only-binary=:all: -r requirements.lock
.venv/bin/python -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --no-access-log --no-proxy-headers
```

Open [Swagger UI](http://127.0.0.1:8000/docs) or the [OpenAPI document](http://127.0.0.1:8000/openapi.json).

- `GET /api/v1/health/live` returns `200` when the API is running.
- `GET /api/v1/health/ready` returns `200` when the intended database is reachable and the runtime role can read the nine catalogue tables. It returns a sanitized `503` while those conditions are unmet.
- Both responses include a server-generated `X-Request-ID` header.

Startup uses `.env` and validates the development database and application role. Integration tests explicitly load `.env.test`. Settings come from the selected file, with interpolation disabled. See `.env.example` for the field names. Credentials belong in the private files and in hidden Terminal prompts. Application errors use a shared problem JSON format. Routine access logging is disabled in the command above to keep request values out of local logs.

The reviewed dependency pins are in `pyproject.toml`. `requirements.lock` records the resolved CPython 3.13 macOS ARM64 environment, including test dependencies.

## Review and test the migration

Run the following from `backend/`. Previewing SQL uses neither a database connection nor a password.

```sh
.venv/bin/python -m alembic -x target=test upgrade head --sql
.venv/bin/python -m pytest -q
```

Apply the migration to **mallverse_test** first. Alembic prompts for `mallverse_test_migrator` in your Terminal.

```sh
.venv/bin/python -m alembic -x target=test upgrade head
.venv/bin/python -m alembic -x target=test current
.venv/bin/python -m pytest -q -m integration -s
```

Expect revision `0002_customer_auth (head)`. The test command uses the test application settings for API and access checks. The schema and seed fixtures prompt for the test migration password. Synthetic adversarial rows use isolated transactions or deterministic cleanup in `mallverse_test` so the test database remains isolated from development.

## Apply to development after test verification

```sh
.venv/bin/python -m alembic -x target=development upgrade head
.venv/bin/python -m alembic -x target=development current
```

These commands prompt for `mallverse_dev_migrator`. The application role retains SELECT on the nine catalogue tables. The new migration grants SELECT and column-limited inserts on the two authentication tables, plus UPDATE on the session revocation timestamp. Alembic's version table stays migration-role-only. Readiness checks catalogue presence and the application grants. Use `alembic current` to inspect the exact revision.

The application and migration commands use the existing MallVerse loopback server on port 55432. If it is stopped, start the existing cluster from the repository root:

```sh
MV_PGBIN="$(/opt/homebrew/bin/brew --prefix postgresql@17)/bin"
"$MV_PGBIN/pg_ctl" -D "$PWD/backend/.pgdata" -l "$PWD/backend/.pgdata/server.log" -w start
```

Authentication requires no catalogue seed. Revision `0002_customer_auth` adds two tables and their indexes without rewriting catalogue data. The downgrade takes an exclusive lock and refuses to drop populated authentication tables. For an application rollback with live accounts, retain the additive schema and plan a forward migration.

## Demonstration catalogue & read-only APIs (Phase 12.1C)

The commercial catalogue endpoints expose curated **demonstration data** only (`INR` integer minor-unit pricing and initial stock figures for `mallverse` / `nextech` are fictional and do not represent live merchant feeds).

- `GET /api/v1/malls`
- `GET /api/v1/malls/{mall}/floors`
- `GET /api/v1/malls/{mall}/stores` (`?floor=`, `?status=active|planned`)
- `GET /api/v1/malls/{mall}/products` (`?q=`, `?category=`, `?store=`, `?in_stock=`, `?sort=`, `?limit=`, `?cursor=`)
- `GET /api/v1/malls/{mall}/stores/{store}/products/{product_code}`
- `GET /api/v1/malls/{mall}/stores/{store}/products/{product_code}/variants`

### Explicit catalogue seeding

Runtime application roles (`mallverse_dev_app`, `mallverse_test_app`) stay `SELECT`-only and FastAPI never runs database seeds on startup. Execute the repeatable, idempotent seed explicitly from `backend/` using the schema-owner role (`mallverse_test_migrator` first, then `mallverse_dev_migrator`):

```sh
.venv/bin/python -m app.catalogue.seed --target test
.venv/bin/python -m pytest -q -m integration -s
.venv/bin/python -m app.catalogue.seed --target development
```

Re-running `app.catalogue.seed` preserves existing prices, stock/reserved inventory counts, and manually updated publication statuses without creating duplicate rows or media records. Integration tests isolate synthetic records to `mallverse_test` and validate schema, constraints, role restrictions (`42501`), and API behavior cleanly.

## Customer authentication · Phase 13.4B.1

| Method | Route | Contract |
| --- | --- | --- |
| POST | `/api/v1/auth/register` | JSON fields `email` and `password`. Both new and duplicate valid requests return 204 without signing in. |
| POST | `/api/v1/auth/login` | Same fields. Success returns `id` and `email`, rotates any presented session and sets a host-only HttpOnly cookie. Invalid credentials return 401. |
| GET | `/api/v1/auth/me` | Returns the current customer's ID and email or 401. The cookie determines identity. |
| POST | `/api/v1/auth/logout` | Revokes the presented session and expires the cookie. Returns 204 even without a session. |

All POSTs require an exact allowed `Origin` and `X-MallVerse-CSRF: 1`. This fixed marker makes cross-origin browser writes require a successful preflight. The server also checks the origin on the request itself. Login and registration require `application/json` and a known body length up to 8192 bytes. Never put credentials in URLs. Use browser-managed cookies with credentials included. Keep the browser and API on the same site for SameSite=Lax. Use the same loopback hostname for both locally. Defaults allow the two Vite origins in `.env.example`. Set `AUTH_ORIGINS` to a comma-separated list of exact origins to change them.

Email identity uses trimmed lowercase ASCII addresses and IDNA domains. SMTPUTF8 local parts are unsupported. Address ownership is **unverified**. Avoid relying on email for identity proof or recovery.

Registration requires 8–128 Unicode code points after NFC normalization. The input limit before normalization is also 128. Include an uppercase letter (Lu), lowercase letter (Ll), decimal digit (Nd) and punctuation or symbol (P or S). Spaces are preserved but do not count as symbols. The server also rejects common patterns, repeated sequences and passwords based on the account email. Use a longer, unique password, generated or pasted from a password manager if preferred.

Login retains the existing normalization and Argon2id verification (64 MiB, three iterations and one lane). Existing accounts do not need to meet the new registration rules. No password or raw session value belongs in logs. The cookie contains a random 32-byte opaque value encoded as base64url. PostgreSQL stores its SHA-256 digest. Sessions have an absolute lifetime of 12 hours by default. `SESSION_SECONDS` accepts 300 through 86400. Signing in again revokes the presented session atomically with issuing the next one. Other devices remain independent.

The process limits login and registration together to 30 attempts per client address per minute, plus five per normalized email per operation per minute. Up to 4096 active keys and two simultaneous Argon2 operations are allowed per process. Limits return 429 with a Retry-After header. Limits reset on restart. Before multi-worker deployment, enforce shared limits at a trusted gateway or shared store. Configure forwarding only from a trusted proxy that replaces client-provided forwarding headers.

### Production preparation

The separate factory `app.main:create_production_app` loads ignored `.env.production` with `APP_ENV=production`, `DB_NAME=mallverse_prod`, `DB_USER=mallverse_prod_app`, a private runtime password, the same loopback PostgreSQL host and port, and explicit HTTPS `AUTH_ORIGINS`. The corresponding schema owner is `mallverse_prod_migrator`. Provision roles, database, schema ownership and runtime schema USAGE separately. The production migration target is `-x target=production`. Verify migrations in test before any rollout. Catalogue readiness alone does not check the auth revision.

Production auth requires HTTPS as seen by ASGI and uses a Secure `__Host-` cookie with path `/`. Terminate TLS at a trusted boundary. Keep access logs off or redact query strings, request bodies, cookie headers and database parameters throughout the deployment. Validate TLS, proxy forwarding, browser origins, request size limits and Argon2 capacity before launch. Arrange privileged periodic cleanup of expired and revoked sessions and a maintained compromised-password blocklist. This phase includes neither a cleanup worker nor an external breach check.

Security references include [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [OWASP CSRF prevention for APIs](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [NIST SP 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html).
