# Controlled Laravel development database adoption

Phase 13.4B.3B.1C prepares the command and verifies its transaction against a disposable PostgreSQL restore. Adoption on the active development database requires separate owner authorization.

## Maintenance and recovery preflight

1. Reserve a maintenance window. Pause browser and API writes through Vite and direct Laravel access, and pause any queue workers, scheduled jobs, importers, console scripts and direct PostgreSQL writers. Keep write traffic paused through the post-adoption checks. Keep the database available for read-only checks.
2. Verify FileVault and the recovery archive. The recovery directory must be `0700`, and the archive and its checksum file must be `0600`. Review `RECOVERY.md` and confirm the isolated restore of this archive.

   ```sh
   /usr/bin/fdesetup status
   (cd "$HOME/mallverse-recovery/otp-pre-migration" && shasum -a 256 -c SHA256SUMS)
   ```

3. Confirm the exact target and current role metadata over the local administration socket. The expected cluster ID is `7720525215699676141`, database OID is `16859`, version major is 17, and the archive revision is `0002_customer_auth`. The authenticated operator must be the existing database owner and PostgreSQL administrator. The existing `mallverse_laravel_migrator` owns the application schema. The runtime role must have no application DDL or history access. Both the Laravel history schema and the skeleton migration table should be absent.

   ```sh
   cd ~/mallverse
   /opt/homebrew/opt/postgresql@17/bin/psql -X -w -v ON_ERROR_STOP=1 \
     -h "$PWD/backend/.pgsocket" -p 55432 -d mallverse_laravel_dev <<'SQL'
   BEGIN READ ONLY;
   SELECT current_database(), d.oid, current_setting('port'), current_setting('server_version_num'),
          pg_control_system.system_identifier,
          session_user = current_user AND d.datdba = current_user::regrole AND r.rolsuper AS approved_owner
   FROM pg_database d JOIN pg_roles r ON r.rolname = current_user
   CROSS JOIN pg_control_system() WHERE d.datname = current_database();
   SELECT nspowner::regrole FROM pg_namespace WHERE nspname = 'mallverse';
   SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
   FROM pg_roles WHERE rolname IN ('mallverse_laravel_migrator', 'mallverse_laravel_app') ORDER BY rolname;
   SELECT has_schema_privilege('mallverse_laravel_app', 'mallverse', 'CREATE') AS runtime_can_create;
   SELECT version_num FROM mallverse.alembic_version;
   SELECT to_regnamespace('mallverse_history') IS NULL AS history_absent,
          to_regclass('public.migrations') IS NULL AS skeleton_ledger_absent;
   COMMIT;
   SQL
   ```

4. Confirm freshness during the maintenance window. The command compares the current values of all 12 application tables against the state derived from the pinned recovery archive while holding write-blocking locks. A mismatch stops before ledger creation. If data changed, obtain separate authorization for a refreshed archive, verify an isolated restore, then update and retest the archive and state pins before any adoption attempt.

## Separately authorized execution

From the repository root, use a local terminal under the existing administration account. The command uses peer authentication without loading application environment files or requesting a database password.

```sh
cd ~/mallverse
env -i HOME="$HOME" PATH=/opt/homebrew/opt/php@8.4/bin:/usr/bin:/bin LC_ALL=C \
  /opt/homebrew/opt/php@8.4/bin/php backend-laravel/scripts/adopt_development_baseline.php --adopt-development
```

Enter exactly the following confirmation after verifying the preflight and obtaining approval:

```text
ADOPT mallverse_laravel_dev 16859 7720525215699676141 0002_customer_auth
```

Expected exit is `0` with this final line:

```text
Adopted 0000_00_00_000000_adopt_0002_customer_auth in batch 1. Application data verified unchanged.
```

The operator creates the private history schema inside the transaction. The command switches the session and current role to the existing migrator for ledger creation. It verifies schema and row digests again before commit.

## Verification and safe failure

- Query the ledger over the same read-only administration connection. Expect exactly one row for adoption marker `0000_00_00_000000_adopt_0002_customer_auth` in batch `1`, with the ledger owned by `mallverse_laravel_migrator`. Confirm the Alembic revision remains `0002_customer_auth`.

  ```sql
  BEGIN READ ONLY;
  SELECT migration, batch, pg_get_userbyid(c.relowner) AS owner
  FROM mallverse_history.migrations
  CROSS JOIN pg_class c WHERE c.oid = 'mallverse_history.migrations'::regclass;
  SELECT version_num FROM mallverse.alembic_version;
  COMMIT;
  ```

- Check `/api/v1/health/live` and `/api/v1/health/ready` on FastAPI `8000`, Laravel `8001` and Vite `5173`. Expect six HTTP `200` responses and the Laravel upstream header on both Vite responses. Resume writers after the ledger, data and health checks pass.
- On refusal, interruption, or lost connection, inspect the ledger read-only before retrying. A failed transaction rolls back the schema and ledger. A lost response can leave the commit outcome uncertain. If a matching marker exists, verify the committed state. If the schema or data are unexpected, keep writers paused and obtain separate recovery authorization. Rehearse any necessary restoration in a fresh isolated database using the existing recovery note.

Future authentication uses separate Email and Mobile Number options, with Email selected by default. Email OTP and email/password must coexist. Mobile OTP starts with India `+91` and E.164-compatible storage. A shared challenge architecture must support verified email-only and mobile-only customers, preserve UUIDs and sessions, and require explicit proof before linking identities.
