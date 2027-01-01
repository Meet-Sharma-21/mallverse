# Controlled batch‑3 development migration

Phase 13.4B.3C.3B.1 prepares and rehearses the migration. Execution requires separate owner approval and a quiescent development database.

## Recovery checkpoint

The checkpoint is `/Users/meetsharma/mallverse-recovery/customer-account-pre-migration/`. PostgreSQL exported one repeatable-read snapshot for both the inventory and the custom-format archive. The development servers can stay running for this checkpoint. The eventual migration requires them to stop as described below.

The directory is owner-only `0700`. The archive, inventory, manifest, and local recovery note are owner-only `0600`. The checkpoint is on the FileVault-protected local Data volume. It contains private database content including auth records. Keep it outside Git and use synthetic isolated credentials for restoration.

```sh
cd /Users/meetsharma/mallverse-recovery/customer-account-pre-migration
shasum -a 256 -c SHA256SUMS
```

To restore for a rehearsal, initialize a **fresh PostgreSQL 17 cluster** with a distinct data directory, a separate private Unix socket and non-live port, and TCP disabled. Verify that its system identifier differs from the development cluster before connecting. Create an empty disposable database, a synthetic isolated administrator, and role definitions named `mallverse_laravel_migrator` and `mallverse_laravel_app` so the original ownership and ACLs can be restored. Use isolated SCRAM credentials. The checkpoint contains no cluster-wide role exports or local credential files.

With the isolated socket, port, owner, and database set and verified, restore without cleaning an existing database.

```sh
/opt/homebrew/opt/postgresql@17/bin/pg_restore \
  --exit-on-error --single-transaction --no-password \
  --host "$ISOLATED_SOCKET" --port "$ISOLATED_PORT" \
  --username "$ISOLATED_ADMIN" --dbname "$ISOLATED_DB" \
  /Users/meetsharma/mallverse-recovery/customer-account-pre-migration/mallverse_laravel_dev.dump
```

Run `backend-laravel/database/forward/account_checkpoint.sql.template` with `search_path=pg_catalog`, time zone UTC, date style ISO/YMD, and hex bytea output. Compare its result with the `state` in the private inventory and verify the normalized application schema signature. Compare internally. Inventory hashes and role or schema metadata can stay with the private archive. Keep actual row values out of logs and reports.

PostgreSQL 17.12 re-parses two OTP checks on restore into equivalent expressions with casts on each array element. The pinned ledger runner requires the source catalog representation. In this **isolated rehearsal only**, check that these are the sole differences and that both checks still allow exactly the recorded values. Re-create the original reviewed expressions as the disposable schema owner or isolated administrator. Recheck exact schema and row parity before migrating.

```sql
ALTER TABLE mallverse.otp_challenges
    DROP CONSTRAINT otp_challenges_channel_check,
    ADD CONSTRAINT otp_challenges_channel_check CHECK (channel IN ('email', 'mobile')),
    DROP CONSTRAINT otp_challenges_purpose_check,
    ADD CONSTRAINT otp_challenges_purpose_check CHECK (purpose IN ('authenticate', 'verify_legacy_email'));
```

The rehearsal renames only the synthetic roles in the restored clone to match its disposable target name. It calls the same reviewed runner as live execution. The live wrapper additionally pins the real cluster and OID, uses the existing local peer and migrator credentials, requires the stopped writer listeners and interactive confirmation, and checks the original live inventory under relation locks. The two-constraint normalization is for restored clones only.

## Owner execution after approval

1. Ask everyone using this local site to pause. Stop the Laravel development server and the main Vite server gracefully, then verify ports `8001` and `5173` have no listeners. Pause any queue workers, schedulers, Artisan jobs, or direct clients that can write to `mallverse_laravel_dev`. Keep PostgreSQL on `55432`. FastAPI and the synthetic account preview may remain up while they remain separate.
2. Verify the approved branch, HEAD and pending-file inventory. Run the exact command below in the maintenance terminal. The wrapper authenticates once with the existing private passfile. It checks the owner socket, cluster, database OID, PostgreSQL version, batch‑2 ledger, archive checksum, and writer state. After confirmation, it takes write-blocking relation locks and verifies the database still matches the checkpoint. If it reports newer or different records, stop and create and rehearse a fresh checkpoint under separate authorization.
3. At the prompt, type `MIGRATE CUSTOMER ACCOUNT mallverse_laravel_dev 16859 BATCH 3` yourself. Keep other writers stopped through post-execution verification.

```sh
cd /Users/meetsharma/mallverse
/usr/bin/env -i HOME="$HOME" PATH=/opt/homebrew/opt/php@8.4/bin:/usr/bin:/bin LC_ALL=C \
  PGPASSFILE=/Users/meetsharma/.pgpass-mallverse-laravel-migrator \
  /opt/homebrew/opt/php@8.4/bin/php backend-laravel/scripts/migrate_customer_account_details.php \
  --apply-customer-account \
  /Users/meetsharma/mallverse-recovery/customer-account-pre-migration \
  2eb107af721d45478c75305cd4b3b824ddab16815d72cf6fc531d73d6a2f03ae
```

The wrapper reports success after its transaction commits. Recheck the qualified Laravel ledger, preserved customer data, new table and grants before reopening writers. Restart Laravel on `127.0.0.1:8001` with PHP 8.4 and restart main Vite in `premium-preview` mode on `localhost:5173`, with `VITE_API_PROXY_TARGET=http://127.0.0.1:8001` and a strict port. Verify all six health endpoints and Vite's Laravel proxy afterwards.

DDL, grants, the ledger insert and preservation checks are in one transaction. If an error occurs before commit, PostgreSQL rolls back the transaction. If the connection drops or the outcome is uncertain, inspect the ledger and schema read-only before considering any retry. A forward repair is preferable once the migration has committed and application data may have changed. Restoring an older dump over development loses changes made after that checkpoint and requires separate approval.
