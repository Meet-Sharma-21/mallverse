# MallVerse backend

Phase 12.1B provides a FastAPI application, health checks, and the initial catalogue schema. PostgreSQL must already be running for the readiness check and migrations.

## Start locally

From the repository root, run:

```sh
cd backend
.venv/bin/python -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --no-access-log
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

Expect revision `0001_catalogue (head)`. The test command uses the test application settings for API and access checks. It prompts for the test migration password once for constraint, seed, and fixture setup checks. Synthetic adversarial rows use isolated transactions or deterministic cleanup in `mallverse_test` so the test database remains isolated from development.

## Apply to development after test verification

```sh
.venv/bin/python -m alembic -x target=development upgrade head
.venv/bin/python -m alembic -x target=development current
```

These commands prompt for `mallverse_dev_migrator`. The migration grants the matching application role SELECT on the nine catalogue tables. Alembic's version table stays migration-role-only. Readiness checks catalogue presence and the application grants. Use `alembic current` to inspect the exact revision.

The application and migration commands use the existing MallVerse loopback server on port 55432. If it is stopped, start the existing cluster from the repository root:

```sh
MV_PGBIN="$(/opt/homebrew/bin/brew --prefix postgresql@17)/bin"
"$MV_PGBIN/pg_ctl" -D "$PWD/backend/.pgdata" -l "$PWD/backend/.pgdata/server.log" -w start
```

If you are ready for Phase 12.1C, seed the explicit demonstration catalogue into `mallverse_test` first, then run integration tests, and finally seed `mallverse_dev`.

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
