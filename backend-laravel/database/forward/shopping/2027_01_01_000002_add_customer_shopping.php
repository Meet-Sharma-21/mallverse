<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        $db = DB::connection();
        $name = $db->getDatabaseName();
        if ($db->transactionLevel() < 2 || ($name !== 'mallverse_laravel_dev'
            && ! preg_match('/\Amallverse_baseline_verify_[a-f0-9]{12}\z/', $name))) {
            throw new RuntimeException('Unexpected customer shopping database.');
        }
        $prefix = $name === 'mallverse_laravel_dev' ? 'mallverse_laravel' : $name;
        if (! $db->scalar(<<<'SQL'
            SELECT session_user = ? AND current_user = session_user
                AND nspowner = current_user::regrole
                AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
            FROM pg_namespace, pg_roles
            WHERE nspname = 'mallverse' AND rolname = current_user
            SQL, [$prefix.'_migrator'])) {
            throw new RuntimeException('Customer shopping requires the schema migrator.');
        }
        $role = $prefix.'_app';

        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.customer_shopping_state (
                customer_id uuid PRIMARY KEY
                    REFERENCES mallverse.customers (id) ON DELETE CASCADE,
                revision bigint NOT NULL DEFAULT 0
                    CHECK (revision BETWEEN 0 AND 9007199254740991),
                updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(updated_at))
            )
            SQL);

        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.customer_bag_items (
                customer_id uuid NOT NULL
                    REFERENCES mallverse.customers (id) ON DELETE CASCADE,
                listing_id uuid NOT NULL
                    REFERENCES mallverse.store_listings (id) ON DELETE RESTRICT,
                slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 50),
                quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 20),
                added_unit_price_minor bigint NOT NULL
                    CHECK (added_unit_price_minor BETWEEN 0 AND 9007199254740991),
                added_currency varchar(3) COLLATE "C" NOT NULL
                    CHECK (added_currency ~ '\A[A-Z]{3}\Z'),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(updated_at)),
                PRIMARY KEY (customer_id, listing_id),
                CONSTRAINT uq_customer_bag_slot UNIQUE (customer_id, slot)
            )
            SQL);
        $db->statement('CREATE INDEX ix_customer_bag_order ON mallverse.customer_bag_items (customer_id, created_at, listing_id)');
        $db->statement('CREATE INDEX ix_customer_bag_listing ON mallverse.customer_bag_items (listing_id)');

        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.customer_wishlist_items (
                customer_id uuid NOT NULL
                    REFERENCES mallverse.customers (id) ON DELETE CASCADE,
                listing_id uuid NOT NULL
                    REFERENCES mallverse.store_listings (id) ON DELETE RESTRICT,
                slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 100),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                PRIMARY KEY (customer_id, listing_id),
                CONSTRAINT uq_customer_wishlist_slot UNIQUE (customer_id, slot)
            )
            SQL);
        $db->statement('CREATE INDEX ix_customer_wishlist_order ON mallverse.customer_wishlist_items (customer_id, created_at, listing_id)');
        $db->statement('CREATE INDEX ix_customer_wishlist_listing ON mallverse.customer_wishlist_items (listing_id)');

        // Separate non-evictable pools: slots 1..16 protect guest_merge receipts for 3600s;
        // slots 17..144 protect bag_add/wishlist_move keys for 120s (at 60/min max rate).
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.customer_shopping_operations (
                customer_id uuid NOT NULL
                    REFERENCES mallverse.customers (id) ON DELETE CASCADE,
                slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 144),
                operation_key uuid NOT NULL,
                kind varchar(16) COLLATE "C" NOT NULL
                    CHECK (kind IN ('bag_add', 'wishlist_move', 'guest_merge')),
                request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
                result_revision bigint NOT NULL
                    CHECK (result_revision BETWEEN 0 AND 9007199254740991),
                receipt jsonb NOT NULL
                    CHECK (jsonb_typeof(receipt) = 'object' AND octet_length(receipt::text) <= 32768),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                expires_at timestamptz NOT NULL
                    CHECK (isfinite(expires_at)),
                PRIMARY KEY (customer_id, slot),
                CONSTRAINT uq_customer_shopping_op_key UNIQUE (customer_id, operation_key),
                CONSTRAINT ck_customer_shopping_op_pool CHECK (
                    (kind = 'guest_merge' AND slot BETWEEN 1 AND 16)
                    OR (kind IN ('bag_add', 'wishlist_move') AND slot BETWEEN 17 AND 144)
                ),
                CONSTRAINT ck_customer_shopping_op_expiry CHECK (
                    expires_at > created_at AND expires_at <= created_at + interval '2 hours'
                )
            )
            SQL);
        $db->statement('CREATE INDEX ix_customer_shopping_op_expiry ON mallverse.customer_shopping_operations (customer_id, expires_at)');

        $db->statement("REVOKE ALL ON mallverse.customer_shopping_state, mallverse.customer_bag_items, mallverse.customer_wishlist_items, mallverse.customer_shopping_operations FROM PUBLIC, \"{$role}\"");
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (customer_id, revision, updated_at),
                UPDATE (revision, updated_at)
            ON mallverse.customer_shopping_state TO "{$role}"
            SQL);
        $db->statement(<<<SQL
            GRANT SELECT, DELETE,
                INSERT (customer_id, listing_id, slot, quantity, added_unit_price_minor, added_currency),
                UPDATE (quantity, added_unit_price_minor, added_currency, updated_at)
            ON mallverse.customer_bag_items TO "{$role}"
            SQL);
        $db->statement(<<<SQL
            GRANT SELECT, DELETE,
                INSERT (customer_id, listing_id, slot)
            ON mallverse.customer_wishlist_items TO "{$role}"
            SQL);
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (customer_id, slot, operation_key, kind, request_hash, result_revision, receipt, created_at, expires_at),
                UPDATE (operation_key, kind, request_hash, result_revision, receipt, created_at, expires_at)
            ON mallverse.customer_shopping_operations TO "{$role}"
            SQL);
    }

    public function down(): void
    {
        throw new RuntimeException('Customer shopping is forward-only. Preserve shopping bags, wishlists and operation receipts.');
    }
};
