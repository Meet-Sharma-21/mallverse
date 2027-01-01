# Controlled batch‑4 development migration (customer shopping)

Phase 13.4B.4B prepares the forward-only batch‑4 migration, runner, checkpoint SQL, and live operator wrapper. **Do not execute this migration against the live development database** until after:

1. Independent Codex security review of Phase 13.4B.4B and any approved fixes.
2. Fresh repeatable-read recovery checkpoint creation and checksum verification.
3. Isolated restore and batch‑4 rehearsal on a separate PostgreSQL 17 cluster.
4. Explicit owner approval and interactive maintenance execution.

## Target & pinned hashes

- Live target (for future authorized execution only): `mallverse_laravel_dev` (OID `16859`, cluster `7720525215699676141`, port `55432`, PostgreSQL `17.12`).
- Required pre-migration ledger: Laravel batches `1`, `2`, `3` (`alembic_version = 0002_customer_auth`).
- Required pre-migration schema signature (batch 3):
  `4d5fd298123a340b8e1862ab6e334036cc07fb5bba2168f3b05994ec861c2d0a`
- Expected post-migration schema signature (batch 4):
  `c300d451956e5a0a976bc1d2caf1f2e70792f071a10f02cd0d0f9a15f0af9399`
- Pinned files in [migrate_customer_shopping.php](../backend-laravel/scripts/migrate_customer_shopping.php):
  - `run_customer_shopping.php`: `0447bcc109aff211e1a76909868f072c32b0970222f3789188bdb802cd6a16bf`
  - `2027_01_01_000002_add_customer_shopping.php`: `805caa719ae154e683c1e17fd988b070dbcf0f74d8c06e3c3ddaa3efb1a53f1c`
  - `shopping_checkpoint.sql.template`: `1f03ce5cd69976dd6a2fccaf92dc5c6e8daf798a5a21e002a6e4eb00b07a335d`
  - `signature.sql.template`: `7244b13cb00ebb23b5eed205faa536b182bc6dd8ec63fc7422e71aad6c72313a`

The wrapper verifies those four source hashes before and after the interactive prompt. The sealed inventory must independently record the same inventory and signature SQL hashes.

## Schema changes

Creates four new tables in `mallverse` without modifying any of the 14 existing tables:

- `mallverse.customer_shopping_state`
- `mallverse.customer_bag_items`
- `mallverse.customer_wishlist_items`
- `mallverse.customer_shopping_operations`

Shopping grants go to `mallverse_laravel_app` and use column-level `INSERT` and `UPDATE` where applicable. Bag and wishlist removal require `DELETE` on their respective tables. The migration grants no operation or state deletion, wishlist updates, or new write access on any existing table. Laravel is responsible for customer row isolation.

## Recovery checkpoint and rehearsal

1. Capture a repeatable-read PostgreSQL custom-format dump (`mallverse_laravel_dev.dump`), `inventory.json` (using `shopping_checkpoint.sql.template`), `RECOVERY.md`, and `SHA256SUMS` inside `/Users/meetsharma/mallverse-recovery/customer-shopping-pre-migration/` (directory `0700`, files `0600`, owner-only).
2. Verify checksums with `shasum -a 256 -c SHA256SUMS`.
3. Restore into a fresh isolated PostgreSQL 17 cluster with a distinct data directory and system identifier, a private Unix socket, an unused port and TCP disabled. Match the original ownership and ACLs with synthetic role credentials. Compare the restored inventory with the sealed checkpoint.
4. Rehearse `run_customer_shopping.php` against the restored clone and confirm replay returns `false` (verified no-op).

PostgreSQL 17.12 re-parses three CHECK expressions here on restore. It moves the cast from the array to each element. Confirm that the list members and all other predicates match before recreating the reviewed definitions in the isolated clone. For `otp_challenges_channel_check` and `otp_challenges_purpose_check`, use the definitions in the [batch-3 recovery procedure](customer-account-migration.md). For `ck_customer_address_india`, use the original definition from the [account migration](../backend-laravel/database/forward/account/2027_01_01_000001_add_customer_account_details.php), including its country, mobile and PIN checks and all supported state and union territory values. Compare the exact batch-3 signature again before invoking the runner.

## Operator execution after separate owner authorization

1. Stop Laravel (`8001`), main Vite (`5173`), and any workers, schedulers, Artisan jobs, or direct clients that can write to `mallverse_laravel_dev`. Keep PostgreSQL (`55432`) running. Before executing, verify the archive with `/usr/bin/shasum -a 256 -c SHA256SUMS` from the checkpoint directory. The wrapper will also check that the live rows and ledger still match the checkpoint. If the database has changed, capture and rehearse a fresh checkpoint before migration.
2. Run in an interactive maintenance terminal with the existing private passfile:

```sh
cd /Users/meetsharma/mallverse
/usr/bin/env -i HOME="$HOME" PATH=/opt/homebrew/opt/php@8.4/bin:/usr/bin:/bin LC_ALL=C \
  PGPASSFILE=/Users/meetsharma/.pgpass-mallverse-laravel-migrator \
  /opt/homebrew/opt/php@8.4/bin/php backend-laravel/scripts/migrate_customer_shopping.php \
  --apply-customer-shopping \
  /Users/meetsharma/mallverse-recovery/customer-shopping-pre-migration \
  7d578985267ca8c5fd6e09364095fa2ced66b181ffe145109246ab364f86cbbd
```

3. Type `MIGRATE CUSTOMER SHOPPING mallverse_laravel_dev 16859 BATCH 4` when prompted.
4. Verify batch‑4 ledger, preserved row counts/digests across all 14 prior tables, empty new shopping tables, and runtime ACLs before restarting `8001` and `5173` and checking health endpoints.

## Rollback semantics

DDL, grants, ledger insert, and post-migration verification execute inside one transaction under `pg_advisory_xact_lock(13801)`. Any failure before commit rolls back automatically. The migration is forward-only (`down()` throws); once committed with live shopping data, prefer a forward repair over restoring an older dump.
