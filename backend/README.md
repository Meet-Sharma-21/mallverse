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

Expect revision `0001_catalogue (head)`. The test command uses the test application settings for API and access checks. It prompts for the test migration password once for constraint checks. Those checks insert synthetic rows inside a rolled-back transaction. The tests assume the dedicated test catalogue is empty.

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

This migration creates schema objects only. NexTech catalogue data is scheduled for the next approved milestone.
