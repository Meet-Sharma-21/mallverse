# Controlled Batch-5 Development Migration (Checkout, Orders & Commerce Policy)

Phase 13.4C.2 prepares the forward-only batch-5 migration source, runner, checkpoint inventory SQL, dedicated post-migration signature SQL, and live operator wrapper. **Do not execute this migration against `mallverse_laravel_dev` or any persistent database** until after:

1. Independent review of Phase 13.4C.2 and any targeted fixes.
2. Fresh repeatable-read recovery checkpoint creation and checksum verification.
3. Isolated restore and batch-5 rehearsal on a separate PostgreSQL 17 cluster.
4. Explicit owner approval and interactive maintenance execution.

## Target & Current Baseline

- Live target (for future authorized execution only): `mallverse_laravel_dev` (OID `16859`, cluster `7720525215699676141`, port `55432`, PostgreSQL `17.12`).
- Required pre-migration ledger: Laravel batches `1`, `2`, `3`, `4` (`alembic_version = 0002_customer_auth`).
- Required pre-migration schema signature (batch 4, using `database/baseline/signature.sql.template`):
  `c300d451956e5a0a976bc1d2caf1f2e70792f071a10f02cd0d0f9a15f0af9399`
- Post-migration batch-5 signature uses a dedicated template (`backend-laravel/database/forward/checkout/signature.sql.template`) that additionally hashes PostgreSQL routines (`pg_proc`), `SECURITY DEFINER` attributes, `proconfig` (`search_path`), routine ACLs, and trigger enablement without modifying the historical `baseline/signature.sql.template` pinned by batch 4.
- Expected post-migration schema signature (batch 5):
  `e20b25969eb8621612b9b47ca034e7f0a0f0fa1996653e6a69d262ef81e9347f`
- Pinned files in [migrate_customer_checkout.php](../backend-laravel/scripts/migrate_customer_checkout.php):
  - `run_customer_checkout.php`: `3a04e68774db19f711afc4610633e9ad10ab35d080a10d0759ca52ce0289be47`
  - `2027_01_02_000003_add_customer_checkout_orders.php`: `8b89e292a84886f2d49deeb23452fe6a3939aac4578732286d050b5e8e7b28c1`
  - `checkout_checkpoint.sql.template`: `11919ee8cf4cdd97c53106e296d9a3082a92375e9db2f2da205369818797eafc`
  - `checkout/signature.sql.template`: `42d1e390d5627cef89fc72be1f8b7c295e97d7101985c9c176d665296264a270`
  - `baseline/signature.sql.template`: `7244b13cb00ebb23b5eed205faa536b182bc6dd8ec63fc7422e71aad6c72313a`

## Proposed Batch-5 Schema Changes (18 → 28 Application Tables)

Creates 10 new tables in `mallverse` without modifying any of the 18 existing batch-4 tables:

**Commerce policy (2 tables):**
- `mallverse.commerce_policy_versions` (seeded with immutable version `1`, `system:batch_5_bootstrap`)
- `mallverse.commerce_policy_active` (singleton row pointing to version `1`)

**Internal order number sequence counter (1 table):**
- `mallverse.order_number_counters`

**Core checkout & order tables (7 tables):**
- `mallverse.checkout_quotes`
- `mallverse.orders` (no FK from `quote_id` so future quote pruning never breaks historical orders)
- `mallverse.order_items`
- `mallverse.order_delivery_addresses` (no FK to `customer_addresses` so historical orders survive edits/deletes)
- `mallverse.payment_attempts`
- `mallverse.order_status_events`
- `mallverse.order_inventory_allocations`

**Triggers & routines:**
- 14 triggers cover policy and state guards, immutable snapshots and history, allocation transitions, database-assigned order numbers, and deferred COD order integrity checks.
- Two `SECURITY DEFINER` routines are granted to `mallverse_laravel_app`: `checkout_consume_cod_order` and `checkout_cancel_customer_order`. Order numbers are assigned through a trigger using a private allocator.
- Six restricted payment and fulfillment routines keep execution with the owner: `checkout_reserve_pending_order`, `checkout_confirm_online_payment`, `checkout_fail_online_payment`, `checkout_expire_pending_order`, `checkout_transition_fulfillment`, `checkout_collect_cod_payment`.

## Runtime Least-Privilege Boundary

`mallverse_laravel_app` receives:
- `SELECT` only on `commerce_policy_versions`, `commerce_policy_active`, `payment_attempts`, `order_inventory_allocations`.
- `SELECT`, column-scoped `INSERT`, and `UPDATE (consumed_at)` on `checkout_quotes` (no `DELETE`).
- `SELECT` and column-scoped `INSERT` on `orders`, `order_items`, `order_delivery_addresses`, `order_status_events` (no `UPDATE`, no `DELETE`).
- No access at all to `order_number_counters`.
- No new privileges on `inventory`, `store_listings`, `customers`, `customer_sessions`, `otp_challenges`, `customer_addresses`, shopping tables, or `mallverse_history.migrations`.

The database checks COD order completeness at commit, including the consumed quote, address snapshot, initial event, item total, currency and allocations. Laravel remains the authentication and customer-authorization boundary. The shared runtime role reads customer records for the application and supplies the validated customer UUID to transition routines. The role itself does not identify an HTTP customer.

## Recovery Checkpoint & Isolated Rehearsal (Future Approved Step)

1. Capture a repeatable-read PostgreSQL custom-format dump (`mallverse_laravel_dev.dump`), `inventory.json` (using `checkout_checkpoint.sql.template`), `RECOVERY.md`, and `SHA256SUMS` inside `/Users/meetsharma/mallverse-recovery/customer-checkout-pre-migration/` (directory `0700`, files `0600`, owner-only).
2. Verify checksums with `shasum -a 256 -c SHA256SUMS`.
3. Restore into a fresh isolated PostgreSQL 17 cluster with a distinct data directory, system identifier, private Unix socket, unused port, and TCP disabled. Match role ownership and ACLs using synthetic credentials.
4. Rehearse `run_customer_checkout.php` against the restored clone and verify replay returns `false` (verified no-op).

## Future Operator Execution (Requires Separate Owner Authorization)

1. Pause Laravel (`8001`), main Vite (`5173`), and any writers/workers targeting `mallverse_laravel_dev`. Keep PostgreSQL (`55432`) running.
2. Verify checkpoint checksums from `/Users/meetsharma/mallverse-recovery/customer-checkout-pre-migration/`.
3. Execute in an interactive maintenance terminal:

```sh
cd /Users/meetsharma/mallverse
/usr/bin/env -i HOME="$HOME" PATH=/opt/homebrew/opt/php@8.4/bin:/usr/bin:/bin LC_ALL=C \
  PGPASSFILE=/Users/meetsharma/.pgpass-mallverse-laravel-migrator \
  /opt/homebrew/opt/php@8.4/bin/php backend-laravel/scripts/migrate_customer_checkout.php \
  --apply-customer-checkout \
  /Users/meetsharma/mallverse-recovery/customer-checkout-pre-migration \
  <MANIFEST_SHA256>
```

4. Type `MIGRATE CUSTOMER CHECKOUT mallverse_laravel_dev 16859 BATCH 5` when prompted.
5. Verify batch-5 ledger, preserved row counts/digests across all 18 prior tables, empty order tables, single bootstrap policy version `1`, runtime ACLs, and health endpoints before reopening writes.

## Rollback Semantics

DDL, triggers, routines, grants, bootstrap policy seed, ledger insert, and post-migration verification execute inside one transaction under `pg_advisory_xact_lock(13801)`. Any failure before commit rolls back automatically. The migration is forward-only (`down()` throws); after commit with live order records, prefer a forward repair over restoring an older dump.
