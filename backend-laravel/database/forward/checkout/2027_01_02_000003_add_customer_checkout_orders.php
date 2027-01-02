<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public const BOOTSTRAP_POLICY_ID = '10000000-0000-4000-8000-000000000001';

    public function up(): void
    {
        $db = DB::connection();
        $name = $db->getDatabaseName();
        if ($db->transactionLevel() < 2 || ($name !== 'mallverse_laravel_dev'
            && ! preg_match('/\Amallverse_baseline_verify_[a-f0-9]{12}\z/', $name))) {
            throw new RuntimeException('Unexpected customer checkout database.');
        }
        $prefix = $name === 'mallverse_laravel_dev' ? 'mallverse_laravel' : $name;
        if (! $db->scalar(<<<'SQL'
            SELECT session_user = ? AND current_user = session_user
                AND nspowner = current_user::regrole
                AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
            FROM pg_namespace, pg_roles
            WHERE nspname = 'mallverse' AND rolname = current_user
            SQL, [$prefix.'_migrator'])) {
            throw new RuntimeException('Customer checkout requires the schema migrator.');
        }
        $role = $prefix.'_app';

        // 1. Versioned, immutable commerce policy configuration tables (H).
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.commerce_policy_versions (
                id uuid PRIMARY KEY,
                version bigint NOT NULL UNIQUE
                    CHECK (version BETWEEN 1 AND 9007199254740991),
                previous_version_id uuid NULL
                    REFERENCES mallverse.commerce_policy_versions (id) ON DELETE RESTRICT,
                rollback_of_version_id uuid NULL
                    REFERENCES mallverse.commerce_policy_versions (id) ON DELETE RESTRICT,
                currency varchar(3) COLLATE "C" NOT NULL
                    CHECK (currency ~ '\A[A-Z]{3}\Z'),
                cod_enabled boolean NOT NULL,
                cod_max_payable_exclusive_minor numeric(24,0) NOT NULL
                    CHECK (cod_max_payable_exclusive_minor BETWEEN 1 AND 9007199254740991),
                cod_fee_minor numeric(24,0) NOT NULL
                    CHECK (cod_fee_minor BETWEEN 0 AND 9007199254740991),
                standard_delivery_enabled boolean NOT NULL,
                standard_delivery_fee_minor numeric(24,0) NOT NULL
                    CHECK (standard_delivery_fee_minor BETWEEN 0 AND 9007199254740991),
                free_standard_delivery_enabled boolean NOT NULL,
                free_standard_delivery_threshold_minor numeric(24,0) NULL
                    CHECK (free_standard_delivery_threshold_minor IS NULL OR free_standard_delivery_threshold_minor BETWEEN 0 AND 9007199254740991),
                express_delivery_enabled boolean NOT NULL,
                express_delivery_fee_minor numeric(24,0) NOT NULL
                    CHECK (express_delivery_fee_minor BETWEEN 0 AND 9007199254740991),
                standard_delivery_min_days smallint NOT NULL
                    CHECK (standard_delivery_min_days BETWEEN 0 AND 60),
                standard_delivery_max_days smallint NOT NULL
                    CHECK (standard_delivery_max_days BETWEEN 0 AND 60),
                express_delivery_min_days smallint NOT NULL
                    CHECK (express_delivery_min_days BETWEEN 0 AND 60),
                express_delivery_max_days smallint NOT NULL
                    CHECK (express_delivery_max_days BETWEEN 0 AND 60),
                quote_validity_seconds integer NOT NULL DEFAULT 900
                    CHECK (quote_validity_seconds BETWEEN 60 AND 86400),
                payment_reservation_seconds integer NOT NULL DEFAULT 900
                    CHECK (payment_reservation_seconds BETWEEN 60 AND 86400),
                actor_type varchar(24) COLLATE "C" NOT NULL
                    CHECK (actor_type IN ('system_bootstrap', 'admin_user')),
                actor_ref varchar(120) COLLATE "C" NOT NULL,
                change_reason varchar(300) NOT NULL
                    CHECK (btrim(change_reason) <> '' AND change_reason !~ '[[:cntrl:]]'),
                version_digest bytea NOT NULL
                    CHECK (octet_length(version_digest) = 32),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                CONSTRAINT uq_commerce_policy_versions_id_version UNIQUE (id, version),
                CONSTRAINT ck_commerce_policy_chain CHECK (
                    (version = 1 AND previous_version_id IS NULL)
                    OR (version > 1 AND previous_version_id IS NOT NULL AND previous_version_id <> id)
                ),
                CONSTRAINT ck_commerce_policy_rollback CHECK (
                    rollback_of_version_id IS NULL OR (version > 1 AND rollback_of_version_id <> id)
                ),
                CONSTRAINT ck_commerce_policy_free_delivery CHECK (
                    (NOT free_standard_delivery_enabled) OR free_standard_delivery_threshold_minor IS NOT NULL
                ),
                CONSTRAINT ck_commerce_policy_delivery_method CHECK (
                    standard_delivery_enabled OR express_delivery_enabled
                ),
                CONSTRAINT ck_commerce_policy_std_days CHECK (standard_delivery_min_days <= standard_delivery_max_days),
                CONSTRAINT ck_commerce_policy_exp_days CHECK (express_delivery_min_days <= express_delivery_max_days),
                CONSTRAINT ck_commerce_policy_actor_ref CHECK (
                    (actor_type = 'system_bootstrap' AND actor_ref ~ '\Asystem:[a-z0-9_:-]{3,64}\Z')
                    OR (actor_type = 'admin_user' AND actor_ref ~ '\Aadmin:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z')
                )
            )
            SQL);
        $db->statement('CREATE INDEX ix_commerce_policy_versions_created ON mallverse.commerce_policy_versions (created_at DESC, version DESC)');

        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.commerce_policy_active (
                singleton_id smallint PRIMARY KEY CHECK (singleton_id = 1),
                policy_version_id uuid NOT NULL,
                policy_version bigint NOT NULL CHECK (policy_version BETWEEN 1 AND 9007199254740991),
                activated_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(activated_at)),
                activated_by_type varchar(24) COLLATE "C" NOT NULL
                    CHECK (activated_by_type IN ('system_bootstrap', 'admin_user')),
                activated_by_ref varchar(120) COLLATE "C" NOT NULL,
                CONSTRAINT fk_commerce_policy_active_version FOREIGN KEY (policy_version_id, policy_version)
                    REFERENCES mallverse.commerce_policy_versions (id, version) ON DELETE RESTRICT,
                CONSTRAINT ck_commerce_policy_active_actor_ref CHECK (
                    (activated_by_type = 'system_bootstrap' AND activated_by_ref ~ '\Asystem:[a-z0-9_:-]{3,64}\Z')
                    OR (activated_by_type = 'admin_user' AND activated_by_ref ~ '\Aadmin:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z')
                )
            )
            SQL);

        // 2. Order number annual sequence counter (internal, no direct runtime grant).
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.order_number_counters (
                order_year smallint PRIMARY KEY CHECK (order_year BETWEEN 2025 AND 2100),
                last_value bigint NOT NULL CHECK (last_value BETWEEN 0 AND 999999999999),
                updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(updated_at))
            )
            SQL);

        // 3. Core order tables (A–G).
        // A. checkout_quotes
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.checkout_quotes (
                id uuid PRIMARY KEY,
                customer_id uuid NOT NULL
                    REFERENCES mallverse.customers (id) ON DELETE RESTRICT,
                mall_id uuid NOT NULL
                    REFERENCES mallverse.malls (id) ON DELETE RESTRICT,
                shopping_revision bigint NOT NULL
                    CHECK (shopping_revision BETWEEN 0 AND 9007199254740991),
                address_id uuid NOT NULL,
                address_updated_at timestamptz NOT NULL CHECK (isfinite(address_updated_at)),
                address_digest bytea NOT NULL CHECK (octet_length(address_digest) = 32),
                delivery_method varchar(16) COLLATE "C" NOT NULL
                    CHECK (delivery_method IN ('standard', 'express')),
                payment_method varchar(24) COLLATE "C" NOT NULL
                    CHECK (payment_method IN ('cod', 'online_simulated')),
                policy_version_id uuid NOT NULL,
                policy_version bigint NOT NULL
                    CHECK (policy_version BETWEEN 1 AND 9007199254740991),
                currency varchar(3) COLLATE "C" NOT NULL
                    CHECK (currency ~ '\A[A-Z]{3}\Z'),
                subtotal_minor numeric(24,0) NOT NULL CHECK (subtotal_minor BETWEEN 0 AND 999999999999999999999999),
                discount_minor numeric(24,0) NOT NULL DEFAULT 0
                    CHECK (discount_minor >= 0 AND discount_minor <= subtotal_minor),
                delivery_charge_minor numeric(24,0) NOT NULL CHECK (delivery_charge_minor BETWEEN 0 AND 999999999999999999999999),
                payment_fee_minor numeric(24,0) NOT NULL CHECK (payment_fee_minor BETWEEN 0 AND 999999999999999999999999),
                tax_minor numeric(24,0) NOT NULL DEFAULT 0 CHECK (tax_minor = 0),
                tax_inclusive boolean NOT NULL DEFAULT true CHECK (tax_inclusive = true),
                total_minor numeric(24,0) NOT NULL
                    CHECK (total_minor = subtotal_minor - discount_minor + delivery_charge_minor + payment_fee_minor + tax_minor),
                estimated_delivery_min date NOT NULL CHECK (isfinite(estimated_delivery_min)),
                estimated_delivery_max date NOT NULL
                    CHECK (isfinite(estimated_delivery_max) AND estimated_delivery_max >= estimated_delivery_min),
                terms_snapshot jsonb NOT NULL
                    CHECK (jsonb_typeof(terms_snapshot) = 'object' AND octet_length(terms_snapshot::text) <= 65536),
                terms_digest bytea NOT NULL CHECK (octet_length(terms_digest) = 32),
                consumed_at timestamptz NULL
                    CHECK (consumed_at IS NULL OR isfinite(consumed_at)),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
                CONSTRAINT fk_checkout_quotes_policy FOREIGN KEY (policy_version_id, policy_version)
                    REFERENCES mallverse.commerce_policy_versions (id, version) ON DELETE RESTRICT,
                CONSTRAINT ck_checkout_quotes_expiry CHECK (
                    expires_at > created_at AND expires_at <= created_at + interval '24 hours'
                ),
                CONSTRAINT ck_checkout_quotes_consumed CHECK (
                    consumed_at IS NULL OR consumed_at >= created_at
                )
            )
            SQL);
        $db->statement('CREATE INDEX ix_checkout_quotes_customer_active ON mallverse.checkout_quotes (customer_id, terms_digest, expires_at DESC) WHERE consumed_at IS NULL');
        $db->statement('CREATE INDEX ix_checkout_quotes_customer_created ON mallverse.checkout_quotes (customer_id, created_at)');
        $db->statement('CREATE INDEX ix_checkout_quotes_expiry ON mallverse.checkout_quotes (expires_at, id)');

        // B. orders (quote_id has no FK so future quote pruning never invalidates historical orders).
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.orders (
                id uuid PRIMARY KEY,
                order_number varchar(32) COLLATE "C" NOT NULL UNIQUE
                    CHECK (order_number ~ '\AMV-[0-9]{4}-[0-9]{6,12}\Z'),
                customer_id uuid NOT NULL
                    REFERENCES mallverse.customers (id) ON DELETE RESTRICT,
                mall_id uuid NOT NULL
                    REFERENCES mallverse.malls (id) ON DELETE RESTRICT,
                quote_id uuid NOT NULL UNIQUE,
                placement_key uuid NOT NULL,
                placement_request_digest bytea NOT NULL
                    CHECK (octet_length(placement_request_digest) = 32),
                shopping_revision bigint NOT NULL
                    CHECK (shopping_revision BETWEEN 0 AND 9007199254740991),
                order_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (order_status IN ('awaiting_payment', 'confirmed', 'cancelled', 'expired', 'completed')),
                payment_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (payment_status IN ('due_on_delivery', 'unpaid', 'pending', 'paid', 'failed', 'cancelled', 'expired')),
                fulfillment_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (fulfillment_status IN ('unfulfilled', 'processing', 'shipped', 'delivered', 'cancelled')),
                currency varchar(3) COLLATE "C" NOT NULL
                    CHECK (currency ~ '\A[A-Z]{3}\Z'),
                subtotal_minor numeric(24,0) NOT NULL CHECK (subtotal_minor BETWEEN 0 AND 999999999999999999999999),
                discount_minor numeric(24,0) NOT NULL DEFAULT 0
                    CHECK (discount_minor >= 0 AND discount_minor <= subtotal_minor),
                delivery_charge_minor numeric(24,0) NOT NULL CHECK (delivery_charge_minor BETWEEN 0 AND 999999999999999999999999),
                payment_fee_minor numeric(24,0) NOT NULL CHECK (payment_fee_minor BETWEEN 0 AND 999999999999999999999999),
                tax_minor numeric(24,0) NOT NULL DEFAULT 0 CHECK (tax_minor = 0),
                tax_inclusive boolean NOT NULL DEFAULT true CHECK (tax_inclusive = true),
                total_minor numeric(24,0) NOT NULL
                    CHECK (total_minor = subtotal_minor - discount_minor + delivery_charge_minor + payment_fee_minor + tax_minor),
                delivery_method varchar(16) COLLATE "C" NOT NULL
                    CHECK (delivery_method IN ('standard', 'express')),
                payment_method varchar(24) COLLATE "C" NOT NULL
                    CHECK (payment_method IN ('cod', 'online_simulated')),
                policy_version_id uuid NOT NULL,
                policy_version bigint NOT NULL
                    CHECK (policy_version BETWEEN 1 AND 9007199254740991),
                accepted_terms jsonb NOT NULL
                    CHECK (jsonb_typeof(accepted_terms) = 'object' AND octet_length(accepted_terms::text) <= 16384),
                estimated_delivery_min date NOT NULL CHECK (isfinite(estimated_delivery_min)),
                estimated_delivery_max date NOT NULL
                    CHECK (isfinite(estimated_delivery_max) AND estimated_delivery_max >= estimated_delivery_min),
                payment_due_at timestamptz NULL CHECK (payment_due_at IS NULL OR isfinite(payment_due_at)),
                placed_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(placed_at)),
                updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(updated_at) AND updated_at >= placed_at),
                cancelled_at timestamptz NULL
                    CHECK (cancelled_at IS NULL OR (isfinite(cancelled_at) AND cancelled_at >= placed_at)),
                expired_at timestamptz NULL
                    CHECK (expired_at IS NULL OR (isfinite(expired_at) AND expired_at >= placed_at)),
                completed_at timestamptz NULL
                    CHECK (completed_at IS NULL OR (isfinite(completed_at) AND completed_at >= placed_at)),
                CONSTRAINT uq_orders_customer_placement_key UNIQUE (customer_id, placement_key),
                CONSTRAINT fk_orders_policy FOREIGN KEY (policy_version_id, policy_version)
                    REFERENCES mallverse.commerce_policy_versions (id, version) ON DELETE RESTRICT,
                CONSTRAINT ck_orders_state_combination CHECK (
                    (
                        order_status = 'awaiting_payment'
                        AND payment_method <> 'cod'
                        AND payment_status IN ('unpaid', 'pending')
                        AND fulfillment_status = 'unfulfilled'
                        AND payment_due_at IS NOT NULL
                        AND cancelled_at IS NULL AND expired_at IS NULL AND completed_at IS NULL
                    )
                    OR (
                        order_status = 'confirmed'
                        AND (
                            (payment_method = 'cod' AND payment_status = 'due_on_delivery' AND payment_due_at IS NULL)
                            OR (payment_status = 'paid')
                        )
                        AND fulfillment_status IN ('unfulfilled', 'processing', 'shipped', 'delivered')
                        AND cancelled_at IS NULL AND expired_at IS NULL AND completed_at IS NULL
                    )
                    OR (
                        order_status = 'cancelled'
                        AND (
                            (payment_method = 'cod' AND payment_status = 'cancelled')
                            OR (payment_method <> 'cod' AND payment_status IN ('cancelled', 'failed'))
                        )
                        AND fulfillment_status = 'cancelled'
                        AND cancelled_at IS NOT NULL AND expired_at IS NULL AND completed_at IS NULL
                    )
                    OR (
                        order_status = 'expired'
                        AND payment_method <> 'cod'
                        AND payment_status IN ('expired', 'failed')
                        AND fulfillment_status = 'cancelled'
                        AND expired_at IS NOT NULL AND cancelled_at IS NULL AND completed_at IS NULL
                    )
                    OR (
                        order_status = 'completed'
                        AND payment_status = 'paid'
                        AND fulfillment_status = 'delivered'
                        AND completed_at IS NOT NULL AND cancelled_at IS NULL AND expired_at IS NULL
                    )
                )
            )
            SQL);
        $db->statement("CREATE UNIQUE INDEX uq_orders_one_active_pending_online ON mallverse.orders (customer_id) WHERE order_status = 'awaiting_payment'");
        $db->statement('CREATE INDEX ix_orders_customer_history ON mallverse.orders (customer_id, placed_at DESC, id DESC)');
        $db->statement("CREATE INDEX ix_orders_pending_due ON mallverse.orders (payment_due_at, id) WHERE order_status = 'awaiting_payment'");
        $db->statement('CREATE INDEX ix_orders_policy_version ON mallverse.orders (policy_version_id)');

        // C. order_items
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.order_items (
                id uuid PRIMARY KEY,
                order_id uuid NOT NULL
                    REFERENCES mallverse.orders (id) ON DELETE RESTRICT,
                line_number smallint NOT NULL CHECK (line_number BETWEEN 1 AND 50),
                listing_id uuid NOT NULL
                    REFERENCES mallverse.store_listings (id) ON DELETE RESTRICT,
                store_id uuid NOT NULL
                    REFERENCES mallverse.stores (id) ON DELETE RESTRICT,
                store_slug varchar(100) NOT NULL CHECK (btrim(store_slug) <> '' AND store_slug !~ '[[:cntrl:]]'),
                store_name varchar(200) NOT NULL CHECK (btrim(store_name) <> '' AND store_name !~ '[[:cntrl:]]'),
                floor_code varchar(32) NULL CHECK (floor_code IS NULL OR (btrim(floor_code) <> '' AND floor_code !~ '[[:cntrl:]]')),
                product_code varchar(64) NOT NULL CHECK (btrim(product_code) <> '' AND product_code !~ '[[:cntrl:]]'),
                product_name varchar(200) NOT NULL CHECK (btrim(product_name) <> '' AND product_name !~ '[[:cntrl:]]'),
                sku varchar(100) NOT NULL CHECK (btrim(sku) <> '' AND sku !~ '[[:cntrl:]]'),
                variant_label varchar(200) NOT NULL CHECK (btrim(variant_label) <> '' AND variant_label !~ '[[:cntrl:]]'),
                primary_media jsonb NULL
                    CHECK (primary_media IS NULL OR (jsonb_typeof(primary_media) = 'object' AND octet_length(primary_media::text) <= 4096)),
                quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 20),
                currency varchar(3) COLLATE "C" NOT NULL
                    CHECK (currency ~ '\A[A-Z]{3}\Z'),
                unit_price_minor numeric(24,0) NOT NULL
                    CHECK (unit_price_minor BETWEEN 0 AND 9007199254740991),
                line_total_minor numeric(24,0) NOT NULL
                    CHECK (line_total_minor = unit_price_minor * quantity),
                CONSTRAINT uq_order_items_order_line UNIQUE (order_id, line_number),
                CONSTRAINT uq_order_items_order_listing UNIQUE (order_id, listing_id)
            )
            SQL);
        $db->statement('CREATE INDEX ix_order_items_listing ON mallverse.order_items (listing_id)');
        $db->statement('CREATE INDEX ix_order_items_store ON mallverse.order_items (store_id)');

        // D. order_delivery_addresses (no FK to customer_addresses so historical records survive edits/deletes).
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.order_delivery_addresses (
                order_id uuid PRIMARY KEY
                    REFERENCES mallverse.orders (id) ON DELETE RESTRICT,
                recipient_name varchar(100) NOT NULL CHECK (btrim(recipient_name) <> '' AND recipient_name !~ '[[:cntrl:]]'),
                mobile varchar(16) COLLATE "C" NOT NULL CHECK (mobile ~ '\A[+]91[6-9][0-9]{9}\Z'),
                house_number varchar(120) NOT NULL CHECK (btrim(house_number) <> '' AND house_number !~ '[[:cntrl:]]'),
                street varchar(160) NOT NULL CHECK (btrim(street) <> '' AND street !~ '[[:cntrl:]]'),
                locality varchar(120) NOT NULL CHECK (btrim(locality) <> '' AND locality !~ '[[:cntrl:]]'),
                landmark varchar(120) NULL CHECK (landmark IS NULL OR (btrim(landmark) <> '' AND landmark !~ '[[:cntrl:]]')),
                city varchar(100) NOT NULL CHECK (btrim(city) <> '' AND city !~ '[[:cntrl:]]'),
                state varchar(40) NOT NULL,
                pin_code varchar(16) COLLATE "C" NOT NULL CHECK (pin_code ~ '\A[1-9][0-9]{5}\Z'),
                country_code varchar(2) COLLATE "C" NOT NULL CHECK (country_code = 'IN'),
                CONSTRAINT ck_order_delivery_address_india CHECK (
                    country_code = 'IN' AND mobile ~ '\A[+]91[6-9][0-9]{9}\Z' AND pin_code ~ '\A[1-9][0-9]{5}\Z'
                    AND state IN (
                        'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
                        'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
                        'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
                        'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand',
                        'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu',
                        'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'
                    )
                )
            )
            SQL);

        // E. payment_attempts
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.payment_attempts (
                id uuid PRIMARY KEY,
                order_id uuid NOT NULL
                    REFERENCES mallverse.orders (id) ON DELETE RESTRICT,
                initiation_key uuid NOT NULL,
                request_digest bytea NOT NULL CHECK (octet_length(request_digest) = 32),
                provider varchar(32) COLLATE "C" NOT NULL
                    CHECK (provider IN ('cod', 'simulator', 'razorpay', 'upi', 'card')),
                payment_method varchar(24) COLLATE "C" NOT NULL
                    CHECK (payment_method IN ('cod', 'online_simulated')),
                attempt_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (attempt_status IN ('initiated', 'pending', 'succeeded', 'failed', 'cancelled', 'expired')),
                amount_minor numeric(24,0) NOT NULL CHECK (amount_minor BETWEEN 0 AND 999999999999999999999999),
                currency varchar(3) COLLATE "C" NOT NULL
                    CHECK (currency ~ '\A[A-Z]{3}\Z'),
                provider_reference varchar(128) COLLATE "C" NULL
                    CHECK (provider_reference IS NULL OR (btrim(provider_reference) <> '' AND provider_reference !~ '[[:cntrl:]]')),
                failure_code varchar(64) COLLATE "C" NULL
                    CHECK (failure_code IS NULL OR failure_code ~ '\A[a-z0-9_]{2,64}\Z'),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                resolved_at timestamptz NULL
                    CHECK (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= created_at)),
                CONSTRAINT uq_payment_attempts_order_key UNIQUE (order_id, initiation_key),
                CONSTRAINT ck_payment_attempt_resolution CHECK (
                    (attempt_status IN ('initiated', 'pending') AND resolved_at IS NULL)
                    OR (attempt_status IN ('succeeded', 'failed', 'cancelled', 'expired') AND resolved_at IS NOT NULL)
                )
            )
            SQL);
        $db->statement("CREATE UNIQUE INDEX uq_payment_attempts_one_active ON mallverse.payment_attempts (order_id) WHERE attempt_status IN ('initiated', 'pending')");
        $db->statement("CREATE UNIQUE INDEX uq_payment_attempts_one_succeeded ON mallverse.payment_attempts (order_id) WHERE attempt_status = 'succeeded'");
        $db->statement('CREATE INDEX ix_payment_attempts_order_created ON mallverse.payment_attempts (order_id, created_at DESC, id DESC)');

        // F. order_status_events (append-only)
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.order_status_events (
                id uuid PRIMARY KEY,
                order_id uuid NOT NULL
                    REFERENCES mallverse.orders (id) ON DELETE RESTRICT,
                sequence_no bigint NOT NULL CHECK (sequence_no >= 1),
                event_type varchar(40) COLLATE "C" NOT NULL
                    CHECK (event_type ~ '\A[a-z][a-z0-9_]{2,39}\Z'),
                order_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (order_status IN ('awaiting_payment', 'confirmed', 'cancelled', 'expired', 'completed')),
                payment_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (payment_status IN ('due_on_delivery', 'unpaid', 'pending', 'paid', 'failed', 'cancelled', 'expired')),
                fulfillment_status varchar(24) COLLATE "C" NOT NULL
                    CHECK (fulfillment_status IN ('unfulfilled', 'processing', 'shipped', 'delivered', 'cancelled')),
                reason_code varchar(64) COLLATE "C" NULL
                    CHECK (reason_code IS NULL OR reason_code ~ '\A[a-z0-9_]{2,64}\Z'),
                actor_category varchar(24) COLLATE "C" NOT NULL
                    CHECK (actor_category IN ('customer', 'system', 'admin', 'payment_provider')),
                created_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(created_at)),
                CONSTRAINT uq_order_status_events_order_seq UNIQUE (order_id, sequence_no)
            )
            SQL);
        $db->statement('CREATE INDEX ix_order_status_events_order_created ON mallverse.order_status_events (order_id, created_at ASC, sequence_no ASC)');

        // G. order_inventory_allocations (listing and quantity derived from immutable order_items)
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.order_inventory_allocations (
                order_item_id uuid PRIMARY KEY
                    REFERENCES mallverse.order_items (id) ON DELETE RESTRICT,
                state varchar(16) COLLATE "C" NOT NULL
                    CHECK (state IN ('reserved', 'consumed', 'released', 'restored')),
                reservation_expires_at timestamptz NULL
                    CHECK (reservation_expires_at IS NULL OR isfinite(reservation_expires_at)),
                reserved_at timestamptz NULL
                    CHECK (reserved_at IS NULL OR isfinite(reserved_at)),
                consumed_at timestamptz NULL
                    CHECK (consumed_at IS NULL OR isfinite(consumed_at)),
                released_at timestamptz NULL
                    CHECK (released_at IS NULL OR isfinite(released_at)),
                restored_at timestamptz NULL
                    CHECK (restored_at IS NULL OR isfinite(restored_at)),
                updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
                    CHECK (isfinite(updated_at)),
                CONSTRAINT ck_order_allocation_timestamps CHECK (
                    (
                        state = 'reserved'
                        AND reserved_at IS NOT NULL AND reservation_expires_at IS NOT NULL
                        AND reservation_expires_at > reserved_at
                        AND consumed_at IS NULL AND released_at IS NULL AND restored_at IS NULL
                    )
                    OR (
                        state = 'consumed'
                        AND consumed_at IS NOT NULL
                        AND released_at IS NULL AND restored_at IS NULL
                    )
                    OR (
                        state = 'released'
                        AND reserved_at IS NOT NULL AND released_at IS NOT NULL
                        AND consumed_at IS NULL AND restored_at IS NULL
                    )
                    OR (
                        state = 'restored'
                        AND consumed_at IS NOT NULL AND restored_at IS NOT NULL
                        AND released_at IS NULL
                    )
                )
            )
            SQL);
        $db->statement("CREATE INDEX ix_order_allocations_reserved_expiry ON mallverse.order_inventory_allocations (reservation_expires_at) WHERE state = 'reserved'");

        // 4. Guard triggers (no hardcoded role names; owner checked dynamically against mallverse namespace owner).
        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_immutable_record() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            BEGIN
                RAISE EXCEPTION 'immutable_record' USING ERRCODE = '55000';
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_commerce_policy_versions_insert() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            DECLARE
                v_prev_version bigint;
            BEGIN
                IF NEW.version = 1 THEN
                    IF NEW.previous_version_id IS NOT NULL THEN
                        RAISE EXCEPTION 'invalid_policy_chain' USING ERRCODE = '23514';
                    END IF;
                ELSE
                    SELECT v.version INTO v_prev_version
                    FROM mallverse.commerce_policy_versions v
                    WHERE v.id = NEW.previous_version_id;
                    IF v_prev_version IS NULL OR v_prev_version <> NEW.version - 1 THEN
                        RAISE EXCEPTION 'invalid_policy_chain' USING ERRCODE = '23514';
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_commerce_policy_active_guard() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            BEGIN
                IF TG_OP = 'DELETE' THEN
                    RAISE EXCEPTION 'immutable_record' USING ERRCODE = '55000';
                END IF;
                IF NEW.singleton_id <> OLD.singleton_id OR NEW.policy_version <> OLD.policy_version + 1 THEN
                    RAISE EXCEPTION 'invalid_policy_transition' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_orders_before_insert() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            DECLARE
                v_is_owner boolean;
            BEGIN
                SELECT n.nspowner = current_user::regrole INTO v_is_owner
                FROM pg_catalog.pg_namespace n WHERE n.nspname = 'mallverse';

                IF NEW.payment_method = 'cod' THEN
                    IF NEW.order_status <> 'confirmed' OR NEW.payment_status <> 'due_on_delivery'
                        OR NEW.fulfillment_status <> 'unfulfilled' OR NEW.payment_due_at IS NOT NULL THEN
                        RAISE EXCEPTION 'invalid_initial_order_state' USING ERRCODE = '23514';
                    END IF;
                ELSE
                    IF NOT coalesce(v_is_owner, false) THEN
                        RAISE EXCEPTION 'payment_method_unavailable' USING ERRCODE = '42501';
                    END IF;
                    IF NEW.order_status <> 'awaiting_payment' OR NEW.payment_status NOT IN ('unpaid', 'pending')
                        OR NEW.fulfillment_status <> 'unfulfilled' OR NEW.payment_due_at IS NULL THEN
                        RAISE EXCEPTION 'invalid_initial_order_state' USING ERRCODE = '23514';
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_orders_before_update() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            BEGIN
                IF NEW.id IS DISTINCT FROM OLD.id
                    OR NEW.order_number IS DISTINCT FROM OLD.order_number
                    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
                    OR NEW.mall_id IS DISTINCT FROM OLD.mall_id
                    OR NEW.quote_id IS DISTINCT FROM OLD.quote_id
                    OR NEW.placement_key IS DISTINCT FROM OLD.placement_key
                    OR NEW.placement_request_digest IS DISTINCT FROM OLD.placement_request_digest
                    OR NEW.shopping_revision IS DISTINCT FROM OLD.shopping_revision
                    OR NEW.currency IS DISTINCT FROM OLD.currency
                    OR NEW.subtotal_minor IS DISTINCT FROM OLD.subtotal_minor
                    OR NEW.discount_minor IS DISTINCT FROM OLD.discount_minor
                    OR NEW.delivery_charge_minor IS DISTINCT FROM OLD.delivery_charge_minor
                    OR NEW.payment_fee_minor IS DISTINCT FROM OLD.payment_fee_minor
                    OR NEW.tax_minor IS DISTINCT FROM OLD.tax_minor
                    OR NEW.tax_inclusive IS DISTINCT FROM OLD.tax_inclusive
                    OR NEW.total_minor IS DISTINCT FROM OLD.total_minor
                    OR NEW.delivery_method IS DISTINCT FROM OLD.delivery_method
                    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
                    OR NEW.policy_version_id IS DISTINCT FROM OLD.policy_version_id
                    OR NEW.policy_version IS DISTINCT FROM OLD.policy_version
                    OR NEW.accepted_terms IS DISTINCT FROM OLD.accepted_terms
                    OR NEW.estimated_delivery_min IS DISTINCT FROM OLD.estimated_delivery_min
                    OR NEW.estimated_delivery_max IS DISTINCT FROM OLD.estimated_delivery_max
                    OR NEW.payment_due_at IS DISTINCT FROM OLD.payment_due_at
                    OR NEW.placed_at IS DISTINCT FROM OLD.placed_at THEN
                    RAISE EXCEPTION 'immutable_order_terms' USING ERRCODE = '55000';
                END IF;
                RETURN NEW;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_order_status_events_insert() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            DECLARE
                v_is_owner boolean;
                v_order mallverse.orders%ROWTYPE;
            BEGIN
                SELECT n.nspowner = current_user::regrole INTO v_is_owner
                FROM pg_catalog.pg_namespace n WHERE n.nspname = 'mallverse';
                IF NOT coalesce(v_is_owner, false) THEN
                    IF NEW.sequence_no <> 1 OR NEW.event_type <> 'order_placed' OR NEW.actor_category <> 'customer' THEN
                        RAISE EXCEPTION 'unauthorized_order_event' USING ERRCODE = '42501';
                    END IF;
                    SELECT * INTO v_order FROM mallverse.orders WHERE id = NEW.order_id;
                    IF NOT FOUND OR v_order.order_status <> NEW.order_status
                        OR v_order.payment_status <> NEW.payment_status
                        OR v_order.fulfillment_status <> NEW.fulfillment_status THEN
                        RAISE EXCEPTION 'invalid_order_event_state' USING ERRCODE = '23514';
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_order_allocations_transition() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            BEGIN
                IF TG_OP = 'DELETE' THEN
                    RAISE EXCEPTION 'immutable_record' USING ERRCODE = '55000';
                END IF;
                IF NEW.order_item_id IS DISTINCT FROM OLD.order_item_id THEN
                    RAISE EXCEPTION 'invalid_allocation_transition' USING ERRCODE = '23514';
                END IF;
                IF NOT (
                    (OLD.state = 'reserved' AND NEW.state IN ('consumed', 'released'))
                    OR (OLD.state = 'consumed' AND NEW.state = 'restored')
                ) THEN
                    RAISE EXCEPTION 'invalid_allocation_transition' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END;
            $$
            SQL);

        $db->statement('CREATE TRIGGER trg_commerce_policy_versions_insert BEFORE INSERT ON mallverse.commerce_policy_versions FOR EACH ROW EXECUTE FUNCTION mallverse.tg_commerce_policy_versions_insert()');
        $db->statement('CREATE TRIGGER trg_commerce_policy_versions_immutable BEFORE UPDATE OR DELETE ON mallverse.commerce_policy_versions FOR EACH ROW EXECUTE FUNCTION mallverse.tg_immutable_record()');
        $db->statement('CREATE TRIGGER trg_commerce_policy_active_guard BEFORE UPDATE OR DELETE ON mallverse.commerce_policy_active FOR EACH ROW EXECUTE FUNCTION mallverse.tg_commerce_policy_active_guard()');
        $db->statement('CREATE TRIGGER trg_orders_before_insert BEFORE INSERT ON mallverse.orders FOR EACH ROW EXECUTE FUNCTION mallverse.tg_orders_before_insert()');
        $db->statement('CREATE TRIGGER trg_orders_before_update BEFORE UPDATE ON mallverse.orders FOR EACH ROW EXECUTE FUNCTION mallverse.tg_orders_before_update()');
        $db->statement('CREATE TRIGGER trg_orders_no_delete BEFORE DELETE ON mallverse.orders FOR EACH ROW EXECUTE FUNCTION mallverse.tg_immutable_record()');
        $db->statement('CREATE TRIGGER trg_order_items_immutable BEFORE UPDATE OR DELETE ON mallverse.order_items FOR EACH ROW EXECUTE FUNCTION mallverse.tg_immutable_record()');
        $db->statement('CREATE TRIGGER trg_order_delivery_addresses_immutable BEFORE UPDATE OR DELETE ON mallverse.order_delivery_addresses FOR EACH ROW EXECUTE FUNCTION mallverse.tg_immutable_record()');
        $db->statement('CREATE TRIGGER trg_order_status_events_insert BEFORE INSERT ON mallverse.order_status_events FOR EACH ROW EXECUTE FUNCTION mallverse.tg_order_status_events_insert()');
        $db->statement('CREATE TRIGGER trg_order_status_events_immutable BEFORE UPDATE OR DELETE ON mallverse.order_status_events FOR EACH ROW EXECUTE FUNCTION mallverse.tg_immutable_record()');
        $db->statement('CREATE TRIGGER trg_order_allocations_transition BEFORE UPDATE OR DELETE ON mallverse.order_inventory_allocations FOR EACH ROW EXECUTE FUNCTION mallverse.tg_order_allocations_transition()');

        // 5. Narrowly scoped transactional routines (SECURITY DEFINER, search_path = pg_catalog).
        // Runtime-callable: consume COD order stock and cancel customer order.
        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_allocate_order_number(p_year integer) RETURNS text
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_next bigint;
            BEGIN
                IF p_year IS NULL OR p_year < 2025 OR p_year > 2100 THEN
                    RAISE EXCEPTION 'invalid_order_year' USING ERRCODE = '22023';
                END IF;
                INSERT INTO mallverse.order_number_counters (order_year, last_value, updated_at)
                VALUES (p_year::smallint, 1, pg_catalog.statement_timestamp())
                ON CONFLICT (order_year) DO UPDATE
                    SET last_value = mallverse.order_number_counters.last_value + 1,
                        updated_at = pg_catalog.statement_timestamp()
                RETURNING last_value INTO v_next;
                IF v_next > 999999999999 THEN
                    RAISE EXCEPTION 'order_number_exhausted' USING ERRCODE = '22003';
                END IF;
                RETURN 'MV-' || p_year::text || '-' || pg_catalog.lpad(v_next::text, greatest(6, length(v_next::text)), '0');
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_checkout_assign_order_number() RETURNS trigger
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            BEGIN
                NEW.order_number := mallverse.checkout_allocate_order_number(
                    extract(year FROM NEW.placed_at AT TIME ZONE 'Asia/Kolkata')::integer
                );
                RETURN NEW;
            END;
            $$
            SQL);
        $db->statement('CREATE TRIGGER trg_orders_number BEFORE INSERT ON mallverse.orders FOR EACH ROW EXECUTE FUNCTION mallverse.tg_checkout_assign_order_number()');

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.tg_verify_cod_order_complete() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
            BEGIN
                IF TG_TABLE_NAME = 'orders' THEN
                    SELECT * INTO STRICT v_order FROM mallverse.orders WHERE id = NEW.id;
                ELSE
                    SELECT * INTO STRICT v_order FROM mallverse.orders WHERE id = NEW.order_id;
                END IF;
                IF v_order.payment_method <> 'cod' THEN
                    RETURN NULL;
                END IF;
                IF NOT EXISTS (SELECT 1 FROM mallverse.order_delivery_addresses WHERE order_id = v_order.id)
                    OR NOT EXISTS (SELECT 1 FROM mallverse.order_status_events
                        WHERE order_id = v_order.id AND sequence_no = 1 AND event_type = 'order_placed')
                    OR (SELECT sum(line_total_minor) FROM mallverse.order_items
                        WHERE order_id = v_order.id) IS DISTINCT FROM v_order.subtotal_minor
                    OR EXISTS (
                        SELECT 1 FROM mallverse.order_items i
                        LEFT JOIN mallverse.order_inventory_allocations a ON a.order_item_id = i.id
                        WHERE i.order_id = v_order.id AND (
                            i.currency <> v_order.currency OR a.state IS DISTINCT FROM
                                CASE WHEN v_order.order_status = 'cancelled' THEN 'restored' ELSE 'consumed' END
                        )
                    )
                    OR (TG_TABLE_NAME = 'orders' AND NOT EXISTS (
                        SELECT 1 FROM mallverse.checkout_quotes q
                        WHERE q.id = v_order.quote_id AND q.consumed_at IS NOT NULL
                            AND (q.customer_id, q.mall_id, q.shopping_revision, q.policy_version_id, q.policy_version,
                                 q.delivery_method, q.payment_method, q.currency, q.subtotal_minor, q.discount_minor,
                                 q.delivery_charge_minor, q.payment_fee_minor, q.total_minor,
                                 q.estimated_delivery_min, q.estimated_delivery_max)
                                = (v_order.customer_id, v_order.mall_id, v_order.shopping_revision,
                                   v_order.policy_version_id, v_order.policy_version,
                                   v_order.delivery_method, v_order.payment_method, v_order.currency,
                                   v_order.subtotal_minor, v_order.discount_minor, v_order.delivery_charge_minor,
                                   v_order.payment_fee_minor, v_order.total_minor,
                                   v_order.estimated_delivery_min, v_order.estimated_delivery_max)
                    )) THEN
                    RAISE EXCEPTION 'incomplete_cod_order' USING ERRCODE = '23514';
                END IF;
                RETURN NULL;
            END;
            $$
            SQL);
        $db->statement('CREATE CONSTRAINT TRIGGER trg_orders_cod_complete AFTER INSERT ON mallverse.orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mallverse.tg_verify_cod_order_complete()');
        $db->statement('CREATE CONSTRAINT TRIGGER trg_order_items_cod_complete AFTER INSERT ON mallverse.order_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mallverse.tg_verify_cod_order_complete()');

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_consume_cod_order(p_order_id uuid, p_customer_id uuid) RETURNS integer
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_item record;
                v_listing record;
                v_inv mallverse.inventory%ROWTYPE;
                v_count integer := 0;
            BEGIN
                SELECT * INTO v_order
                FROM mallverse.orders
                WHERE id = p_order_id AND customer_id = p_customer_id
                FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;
                IF v_order.payment_method <> 'cod' OR v_order.order_status <> 'confirmed'
                    OR v_order.payment_status <> 'due_on_delivery' OR v_order.fulfillment_status <> 'unfulfilled' THEN
                    RAISE EXCEPTION 'invalid_order_state' USING ERRCODE = 'P0001';
                END IF;
                IF EXISTS (
                    SELECT 1 FROM mallverse.order_inventory_allocations a
                    JOIN mallverse.order_items oi ON oi.id = a.order_item_id
                    WHERE oi.order_id = p_order_id
                ) THEN
                    RAISE EXCEPTION 'allocation_already_exists' USING ERRCODE = '23505';
                END IF;

                -- Deterministic listing_id ASC lock order: catalogue rows FOR SHARE, then inventory FOR UPDATE.
                FOR v_item IN
                    SELECT id, listing_id, quantity, unit_price_minor, currency
                    FROM mallverse.order_items
                    WHERE order_id = p_order_id
                    ORDER BY listing_id ASC
                LOOP
                    SELECT l.id, l.mall_id, l.price_minor, l.currency, l.status AS listing_status,
                           m.status AS mall_status, m.currency AS mall_currency,
                           s.status AS store_status, v.status AS variant_status, p.status AS product_status
                    INTO v_listing
                    FROM mallverse.store_listings l
                    JOIN mallverse.malls m ON m.id = l.mall_id
                    JOIN mallverse.stores s ON s.mall_id = l.mall_id AND s.id = l.store_id
                    JOIN mallverse.product_variants v ON v.mall_id = l.mall_id AND v.id = l.variant_id
                    JOIN mallverse.products p ON p.mall_id = v.mall_id AND p.id = v.product_id
                    WHERE l.id = v_item.listing_id
                    FOR SHARE OF l, m, s, v, p;
                    IF NOT FOUND OR v_listing.mall_status <> 'active' OR v_listing.store_status <> 'active'
                        OR v_listing.listing_status <> 'published' OR v_listing.variant_status <> 'published'
                        OR v_listing.product_status <> 'published' OR v_listing.currency <> v_listing.mall_currency
                        OR v_listing.mall_id <> v_order.mall_id OR v_listing.currency <> v_order.currency THEN
                        RAISE EXCEPTION 'listing_unavailable' USING ERRCODE = 'P0001';
                    END IF;
                    IF v_listing.price_minor::numeric(24,0) <> v_item.unit_price_minor
                        OR v_item.currency <> v_order.currency THEN
                        RAISE EXCEPTION 'quote_changed' USING ERRCODE = 'P0001';
                    END IF;

                    SELECT * INTO v_inv
                    FROM mallverse.inventory
                    WHERE listing_id = v_item.listing_id AND mall_id = v_order.mall_id
                    FOR UPDATE;
                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'listing_unavailable' USING ERRCODE = 'P0001';
                    END IF;
                    IF (v_inv.on_hand - v_inv.reserved) < v_item.quantity THEN
                        RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'P0001';
                    END IF;

                    INSERT INTO mallverse.order_inventory_allocations (
                        order_item_id, state, consumed_at, updated_at
                    ) VALUES (
                        v_item.id, 'consumed', pg_catalog.statement_timestamp(), pg_catalog.statement_timestamp()
                    );
                    UPDATE mallverse.inventory
                    SET on_hand = on_hand - v_item.quantity,
                        updated_at = pg_catalog.statement_timestamp()
                    WHERE listing_id = v_item.listing_id AND mall_id = v_order.mall_id;
                    v_count := v_count + 1;
                END LOOP;

                IF v_count < 1 THEN
                    RAISE EXCEPTION 'bag_empty' USING ERRCODE = 'P0001';
                END IF;
                RETURN v_count;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_cancel_customer_order(
                p_order_id uuid,
                p_customer_id uuid,
                p_reason_code text
            ) RETURNS jsonb
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_rec record;
                v_state text;
                v_item_count integer := 0;
                v_changed_count integer := 0;
                v_seq bigint;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                IF p_reason_code IS NULL OR p_reason_code !~ '\A[a-z0-9_]{2,64}\Z' THEN
                    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
                END IF;
                SELECT * INTO v_order
                FROM mallverse.orders
                WHERE id = p_order_id AND customer_id = p_customer_id
                FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;

                IF v_order.order_status = 'cancelled' THEN
                    RETURN pg_catalog.jsonb_build_object(
                        'already_cancelled', true,
                        'order_status', v_order.order_status,
                        'payment_status', v_order.payment_status,
                        'fulfillment_status', v_order.fulfillment_status
                    );
                END IF;

                IF v_order.order_status = 'awaiting_payment'
                    AND v_order.payment_status IN ('unpaid', 'pending')
                    AND v_order.fulfillment_status = 'unfulfilled' THEN
                    UPDATE mallverse.payment_attempts
                    SET attempt_status = 'cancelled', resolved_at = v_now
                    WHERE order_id = p_order_id AND attempt_status IN ('initiated', 'pending');

                    FOR v_rec IN
                        SELECT oi.id AS item_id, oi.listing_id, oi.quantity
                        FROM mallverse.order_items oi
                        WHERE oi.order_id = p_order_id
                        ORDER BY oi.listing_id ASC
                    LOOP
                        v_item_count := v_item_count + 1;
                        v_state := NULL;
                        SELECT a.state INTO v_state
                        FROM mallverse.order_inventory_allocations a
                        WHERE a.order_item_id = v_rec.item_id
                        FOR UPDATE;
                        IF v_state = 'reserved' THEN
                            PERFORM 1 FROM mallverse.inventory
                            WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                            FOR UPDATE;
                            UPDATE mallverse.order_inventory_allocations
                            SET state = 'released', released_at = v_now, updated_at = v_now
                            WHERE order_item_id = v_rec.item_id AND state = 'reserved';
                            UPDATE mallverse.inventory
                            SET reserved = reserved - v_rec.quantity, updated_at = v_now
                            WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                                AND reserved >= v_rec.quantity;
                            IF NOT FOUND THEN
                                RAISE EXCEPTION 'inventory_consistency_error' USING ERRCODE = 'P0001';
                            END IF;
                            v_changed_count := v_changed_count + 1;
                        ELSIF v_state IS NOT NULL THEN
                            RAISE EXCEPTION 'cancellation_unavailable' USING ERRCODE = 'P0001';
                        END IF;
                    END LOOP;

                    UPDATE mallverse.orders
                    SET order_status = 'cancelled',
                        payment_status = 'cancelled',
                        fulfillment_status = 'cancelled',
                        cancelled_at = v_now,
                        updated_at = v_now
                    WHERE id = p_order_id;
                ELSIF v_order.payment_method = 'cod'
                    AND v_order.order_status = 'confirmed'
                    AND v_order.payment_status = 'due_on_delivery'
                    AND v_order.fulfillment_status IN ('unfulfilled', 'processing') THEN
                    FOR v_rec IN
                        SELECT oi.id AS item_id, oi.listing_id, oi.quantity, a.state
                        FROM mallverse.order_items oi
                        JOIN mallverse.order_inventory_allocations a ON a.order_item_id = oi.id
                        WHERE oi.order_id = p_order_id
                        ORDER BY oi.listing_id ASC
                        FOR UPDATE OF a
                    LOOP
                        v_item_count := v_item_count + 1;
                        IF v_rec.state <> 'consumed' THEN
                            RAISE EXCEPTION 'cancellation_unavailable' USING ERRCODE = 'P0001';
                        END IF;
                        PERFORM 1 FROM mallverse.inventory
                        WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                        FOR UPDATE;
                        UPDATE mallverse.order_inventory_allocations
                        SET state = 'restored', restored_at = v_now, updated_at = v_now
                        WHERE order_item_id = v_rec.item_id AND state = 'consumed';
                        UPDATE mallverse.inventory
                        SET on_hand = on_hand + v_rec.quantity, updated_at = v_now
                        WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id;
                        v_changed_count := v_changed_count + 1;
                    END LOOP;

                    IF v_item_count < 1 OR v_changed_count <> v_item_count THEN
                        RAISE EXCEPTION 'inventory_consistency_error' USING ERRCODE = 'P0001';
                    END IF;

                    UPDATE mallverse.orders
                    SET order_status = 'cancelled',
                        payment_status = 'cancelled',
                        fulfillment_status = 'cancelled',
                        cancelled_at = v_now,
                        updated_at = v_now
                    WHERE id = p_order_id;
                ELSE
                    RAISE EXCEPTION 'cancellation_unavailable' USING ERRCODE = 'P0001';
                END IF;

                SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                FROM mallverse.order_status_events WHERE order_id = p_order_id;
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type,
                    order_status, payment_status, fulfillment_status,
                    reason_code, actor_category, created_at
                ) VALUES (
                    pg_catalog.gen_random_uuid(), p_order_id, v_seq, 'order_cancelled',
                    'cancelled', 'cancelled', 'cancelled',
                    p_reason_code, 'customer', v_now
                );

                RETURN pg_catalog.jsonb_build_object(
                    'already_cancelled', false,
                    'order_status', 'cancelled',
                    'payment_status', 'cancelled',
                    'fulfillment_status', 'cancelled',
                    'adjusted_items', v_changed_count
                );
            END;
            $$
            SQL);

        // Restricted owner/admin/worker-only routines (NOT granted to runtime app role).
        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_reserve_pending_order(
                p_order_id uuid,
                p_customer_id uuid,
                p_expires_at timestamptz
            ) RETURNS integer
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_item record;
                v_inv mallverse.inventory%ROWTYPE;
                v_count integer := 0;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                IF p_expires_at IS NULL OR NOT pg_catalog.isfinite(p_expires_at) OR p_expires_at <= v_now THEN
                    RAISE EXCEPTION 'invalid_reservation_expiry' USING ERRCODE = '22023';
                END IF;
                SELECT * INTO v_order
                FROM mallverse.orders
                WHERE id = p_order_id AND customer_id = p_customer_id
                FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;
                IF v_order.payment_method = 'cod' OR v_order.order_status <> 'awaiting_payment'
                    OR v_order.payment_status NOT IN ('unpaid', 'pending') THEN
                    RAISE EXCEPTION 'invalid_order_state' USING ERRCODE = 'P0001';
                END IF;
                IF EXISTS (
                    SELECT 1 FROM mallverse.order_inventory_allocations a
                    JOIN mallverse.order_items oi ON oi.id = a.order_item_id
                    WHERE oi.order_id = p_order_id
                ) THEN
                    RAISE EXCEPTION 'allocation_already_exists' USING ERRCODE = '23505';
                END IF;

                FOR v_item IN
                    SELECT id, listing_id, quantity
                    FROM mallverse.order_items
                    WHERE order_id = p_order_id
                    ORDER BY listing_id ASC
                LOOP
                    SELECT * INTO v_inv
                    FROM mallverse.inventory
                    WHERE listing_id = v_item.listing_id AND mall_id = v_order.mall_id
                    FOR UPDATE;
                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'listing_unavailable' USING ERRCODE = 'P0001';
                    END IF;
                    IF (v_inv.on_hand - v_inv.reserved) < v_item.quantity THEN
                        RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'P0001';
                    END IF;
                    INSERT INTO mallverse.order_inventory_allocations (
                        order_item_id, state, reservation_expires_at, reserved_at, updated_at
                    ) VALUES (
                        v_item.id, 'reserved', p_expires_at, v_now, v_now
                    );
                    UPDATE mallverse.inventory
                    SET reserved = reserved + v_item.quantity, updated_at = v_now
                    WHERE listing_id = v_item.listing_id AND mall_id = v_order.mall_id;
                    v_count := v_count + 1;
                END LOOP;

                IF v_count < 1 THEN
                    RAISE EXCEPTION 'bag_empty' USING ERRCODE = 'P0001';
                END IF;
                RETURN v_count;
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_confirm_online_payment(
                p_order_id uuid,
                p_attempt_id uuid,
                p_provider_ref text
            ) RETURNS jsonb
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_attempt mallverse.payment_attempts%ROWTYPE;
                v_rec record;
                v_item_count integer := 0;
                v_consumed integer := 0;
                v_seq bigint;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                SELECT * INTO v_order FROM mallverse.orders WHERE id = p_order_id FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;
                SELECT * INTO v_attempt
                FROM mallverse.payment_attempts
                WHERE id = p_attempt_id AND order_id = p_order_id
                FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'payment_attempt_not_found' USING ERRCODE = 'P0002';
                END IF;

                IF v_order.order_status = 'confirmed' AND v_order.payment_status = 'paid' THEN
                    IF v_attempt.attempt_status = 'succeeded' THEN
                        RETURN pg_catalog.jsonb_build_object('idempotent', true, 'outcome', 'already_paid');
                    END IF;
                    RAISE EXCEPTION 'payment_already_captured' USING ERRCODE = 'P0001';
                END IF;

                IF v_order.order_status IN ('expired', 'cancelled') THEN
                    SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                    FROM mallverse.order_status_events WHERE order_id = p_order_id;
                    INSERT INTO mallverse.order_status_events (
                        id, order_id, sequence_no, event_type,
                        order_status, payment_status, fulfillment_status,
                        reason_code, actor_category, created_at
                    ) VALUES (
                        pg_catalog.gen_random_uuid(), p_order_id, v_seq, 'payment_late_received',
                        v_order.order_status, v_order.payment_status, v_order.fulfillment_status,
                        'late_confirmation_reconciliation', 'payment_provider', v_now
                    );
                    RETURN pg_catalog.jsonb_build_object('idempotent', false, 'outcome', 'late_payment_needs_reconciliation');
                END IF;

                IF v_order.order_status <> 'awaiting_payment' OR v_attempt.attempt_status NOT IN ('initiated', 'pending')
                    OR v_attempt.amount_minor <> v_order.total_minor OR v_attempt.currency <> v_order.currency THEN
                    RAISE EXCEPTION 'invalid_payment_state' USING ERRCODE = 'P0001';
                END IF;

                FOR v_rec IN
                    SELECT oi.id AS item_id, oi.listing_id, oi.quantity, a.state
                    FROM mallverse.order_items oi
                    JOIN mallverse.order_inventory_allocations a ON a.order_item_id = oi.id
                    WHERE oi.order_id = p_order_id
                    ORDER BY oi.listing_id ASC
                    FOR UPDATE OF a
                LOOP
                    v_item_count := v_item_count + 1;
                    IF v_rec.state <> 'reserved' THEN
                        RAISE EXCEPTION 'invalid_allocation_transition' USING ERRCODE = 'P0001';
                    END IF;
                    PERFORM 1 FROM mallverse.inventory
                    WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                    FOR UPDATE;
                    UPDATE mallverse.order_inventory_allocations
                    SET state = 'consumed', consumed_at = v_now, updated_at = v_now
                    WHERE order_item_id = v_rec.item_id AND state = 'reserved';
                    UPDATE mallverse.inventory
                    SET reserved = reserved - v_rec.quantity,
                        on_hand = on_hand - v_rec.quantity,
                        updated_at = v_now
                    WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                        AND reserved >= v_rec.quantity AND on_hand >= v_rec.quantity;
                    IF NOT FOUND THEN
                        RAISE EXCEPTION 'inventory_consistency_error' USING ERRCODE = 'P0001';
                    END IF;
                    v_consumed := v_consumed + 1;
                END LOOP;

                IF v_item_count < 1 OR v_consumed <> v_item_count THEN
                    RAISE EXCEPTION 'inventory_consistency_error' USING ERRCODE = 'P0001';
                END IF;

                UPDATE mallverse.payment_attempts
                SET attempt_status = 'succeeded', provider_reference = p_provider_ref, resolved_at = v_now
                WHERE id = p_attempt_id;
                UPDATE mallverse.orders
                SET order_status = 'confirmed', payment_status = 'paid', updated_at = v_now
                WHERE id = p_order_id;
                SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                FROM mallverse.order_status_events WHERE order_id = p_order_id;
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type,
                    order_status, payment_status, fulfillment_status,
                    reason_code, actor_category, created_at
                ) VALUES (
                    pg_catalog.gen_random_uuid(), p_order_id, v_seq, 'payment_succeeded',
                    'confirmed', 'paid', 'unfulfilled',
                    'payment_captured', 'payment_provider', v_now
                );

                RETURN pg_catalog.jsonb_build_object('idempotent', false, 'outcome', 'confirmed', 'consumed_items', v_consumed);
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_fail_online_payment(
                p_order_id uuid,
                p_attempt_id uuid,
                p_failure_code text
            ) RETURNS jsonb
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_attempt mallverse.payment_attempts%ROWTYPE;
                v_rec record;
                v_state text;
                v_released integer := 0;
                v_seq bigint;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                IF p_failure_code IS NULL OR p_failure_code !~ '\A[a-z0-9_]{2,64}\Z' THEN
                    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
                END IF;
                SELECT * INTO v_order FROM mallverse.orders WHERE id = p_order_id FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;
                SELECT * INTO v_attempt
                FROM mallverse.payment_attempts
                WHERE id = p_attempt_id AND order_id = p_order_id
                FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'payment_attempt_not_found' USING ERRCODE = 'P0002';
                END IF;
                IF v_order.order_status IN ('cancelled', 'expired') THEN
                    RETURN pg_catalog.jsonb_build_object('idempotent', true, 'outcome', v_order.order_status);
                END IF;
                IF v_order.order_status <> 'awaiting_payment' OR v_attempt.attempt_status NOT IN ('initiated', 'pending') THEN
                    RAISE EXCEPTION 'invalid_payment_state' USING ERRCODE = 'P0001';
                END IF;

                FOR v_rec IN
                    SELECT oi.id AS item_id, oi.listing_id, oi.quantity
                    FROM mallverse.order_items oi
                    WHERE oi.order_id = p_order_id
                    ORDER BY oi.listing_id ASC
                LOOP
                    v_state := NULL;
                    SELECT a.state INTO v_state
                    FROM mallverse.order_inventory_allocations a
                    WHERE a.order_item_id = v_rec.item_id
                    FOR UPDATE;
                    IF v_state = 'reserved' THEN
                        PERFORM 1 FROM mallverse.inventory
                        WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                        FOR UPDATE;
                        UPDATE mallverse.order_inventory_allocations
                        SET state = 'released', released_at = v_now, updated_at = v_now
                        WHERE order_item_id = v_rec.item_id AND state = 'reserved';
                        UPDATE mallverse.inventory
                        SET reserved = reserved - v_rec.quantity, updated_at = v_now
                        WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                            AND reserved >= v_rec.quantity;
                        IF NOT FOUND THEN
                            RAISE EXCEPTION 'inventory_consistency_error' USING ERRCODE = 'P0001';
                        END IF;
                        v_released := v_released + 1;
                    END IF;
                END LOOP;

                UPDATE mallverse.payment_attempts
                SET attempt_status = 'failed', failure_code = p_failure_code, resolved_at = v_now
                WHERE id = p_attempt_id;
                UPDATE mallverse.orders
                SET order_status = 'cancelled', payment_status = 'failed', fulfillment_status = 'cancelled',
                    cancelled_at = v_now, updated_at = v_now
                WHERE id = p_order_id;
                SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                FROM mallverse.order_status_events WHERE order_id = p_order_id;
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type,
                    order_status, payment_status, fulfillment_status,
                    reason_code, actor_category, created_at
                ) VALUES (
                    pg_catalog.gen_random_uuid(), p_order_id, v_seq, 'payment_failed',
                    'cancelled', 'failed', 'cancelled',
                    p_failure_code, 'payment_provider', v_now
                );

                RETURN pg_catalog.jsonb_build_object('idempotent', false, 'outcome', 'failed', 'released_items', v_released);
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_expire_pending_order(p_order_id uuid) RETURNS jsonb
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_rec record;
                v_state text;
                v_released integer := 0;
                v_seq bigint;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                SELECT * INTO v_order FROM mallverse.orders WHERE id = p_order_id FOR UPDATE;
                IF NOT FOUND THEN
                    RETURN pg_catalog.jsonb_build_object('expired', false, 'reason', 'not_found');
                END IF;
                IF v_order.order_status = 'expired' THEN
                    RETURN pg_catalog.jsonb_build_object('expired', false, 'reason', 'already_expired');
                END IF;
                IF v_order.order_status <> 'awaiting_payment' THEN
                    RETURN pg_catalog.jsonb_build_object('expired', false, 'reason', 'not_awaiting_payment');
                END IF;
                IF v_order.payment_due_at IS NULL OR v_order.payment_due_at > v_now THEN
                    RETURN pg_catalog.jsonb_build_object('expired', false, 'reason', 'not_due');
                END IF;

                UPDATE mallverse.payment_attempts
                SET attempt_status = 'expired', failure_code = 'payment_timeout', resolved_at = v_now
                WHERE order_id = p_order_id AND attempt_status IN ('initiated', 'pending');

                FOR v_rec IN
                    SELECT oi.id AS item_id, oi.listing_id, oi.quantity
                    FROM mallverse.order_items oi
                    WHERE oi.order_id = p_order_id
                    ORDER BY oi.listing_id ASC
                LOOP
                    v_state := NULL;
                    SELECT a.state INTO v_state
                    FROM mallverse.order_inventory_allocations a
                    WHERE a.order_item_id = v_rec.item_id
                    FOR UPDATE;
                    IF v_state = 'reserved' THEN
                        PERFORM 1 FROM mallverse.inventory
                        WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                        FOR UPDATE;
                        UPDATE mallverse.order_inventory_allocations
                        SET state = 'released', released_at = v_now, updated_at = v_now
                        WHERE order_item_id = v_rec.item_id AND state = 'reserved';
                        UPDATE mallverse.inventory
                        SET reserved = reserved - v_rec.quantity, updated_at = v_now
                        WHERE listing_id = v_rec.listing_id AND mall_id = v_order.mall_id
                            AND reserved >= v_rec.quantity;
                        IF NOT FOUND THEN
                            RAISE EXCEPTION 'inventory_consistency_error' USING ERRCODE = 'P0001';
                        END IF;
                        v_released := v_released + 1;
                    END IF;
                END LOOP;

                UPDATE mallverse.orders
                SET order_status = 'expired', payment_status = 'expired', fulfillment_status = 'cancelled',
                    expired_at = v_now, updated_at = v_now
                WHERE id = p_order_id;
                SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                FROM mallverse.order_status_events WHERE order_id = p_order_id;
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type,
                    order_status, payment_status, fulfillment_status,
                    reason_code, actor_category, created_at
                ) VALUES (
                    pg_catalog.gen_random_uuid(), p_order_id, v_seq, 'order_expired',
                    'expired', 'expired', 'cancelled',
                    'payment_window_elapsed', 'system', v_now
                );

                RETURN pg_catalog.jsonb_build_object('expired', true, 'released_items', v_released);
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_transition_fulfillment(
                p_order_id uuid,
                p_target_fulfillment text,
                p_reason_code text
            ) RETURNS jsonb
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_event_type text;
                v_new_order_status text;
                v_seq bigint;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                IF p_reason_code IS NULL OR p_reason_code !~ '\A[a-z0-9_]{2,64}\Z' THEN
                    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
                END IF;
                SELECT * INTO v_order FROM mallverse.orders WHERE id = p_order_id FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;
                IF v_order.order_status <> 'confirmed' THEN
                    RAISE EXCEPTION 'invalid_fulfillment_transition' USING ERRCODE = 'P0001';
                END IF;
                IF NOT (
                    (v_order.fulfillment_status = 'unfulfilled' AND p_target_fulfillment = 'processing')
                    OR (v_order.fulfillment_status = 'processing' AND p_target_fulfillment = 'shipped')
                    OR (v_order.fulfillment_status = 'shipped' AND p_target_fulfillment = 'delivered')
                ) THEN
                    RAISE EXCEPTION 'invalid_fulfillment_transition' USING ERRCODE = 'P0001';
                END IF;

                v_event_type := 'fulfillment_' || p_target_fulfillment;
                v_new_order_status := CASE
                    WHEN p_target_fulfillment = 'delivered' AND v_order.payment_status = 'paid' THEN 'completed'
                    ELSE 'confirmed'
                END;

                UPDATE mallverse.orders
                SET order_status = v_new_order_status,
                    fulfillment_status = p_target_fulfillment,
                    completed_at = CASE WHEN v_new_order_status = 'completed' THEN v_now ELSE NULL END,
                    updated_at = v_now
                WHERE id = p_order_id;
                SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                FROM mallverse.order_status_events WHERE order_id = p_order_id;
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type,
                    order_status, payment_status, fulfillment_status,
                    reason_code, actor_category, created_at
                ) VALUES (
                    pg_catalog.gen_random_uuid(), p_order_id, v_seq, v_event_type,
                    v_new_order_status, v_order.payment_status, p_target_fulfillment,
                    p_reason_code, 'admin', v_now
                );

                RETURN pg_catalog.jsonb_build_object(
                    'order_status', v_new_order_status,
                    'payment_status', v_order.payment_status,
                    'fulfillment_status', p_target_fulfillment
                );
            END;
            $$
            SQL);

        $db->statement(<<<'SQL'
            CREATE FUNCTION mallverse.checkout_collect_cod_payment(
                p_order_id uuid,
                p_reason_code text
            ) RETURNS jsonb
            LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
            DECLARE
                v_order mallverse.orders%ROWTYPE;
                v_seq bigint;
                v_now timestamptz := pg_catalog.statement_timestamp();
            BEGIN
                IF p_reason_code IS NULL OR p_reason_code !~ '\A[a-z0-9_]{2,64}\Z' THEN
                    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
                END IF;
                SELECT * INTO v_order FROM mallverse.orders WHERE id = p_order_id FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
                END IF;
                IF v_order.order_status = 'completed' AND v_order.payment_status = 'paid' THEN
                    RETURN pg_catalog.jsonb_build_object('idempotent', true, 'order_status', 'completed', 'payment_status', 'paid', 'fulfillment_status', 'delivered');
                END IF;
                IF v_order.payment_method <> 'cod' OR v_order.order_status <> 'confirmed'
                    OR v_order.payment_status <> 'due_on_delivery' OR v_order.fulfillment_status <> 'delivered' THEN
                    RAISE EXCEPTION 'invalid_payment_state' USING ERRCODE = 'P0001';
                END IF;
                UPDATE mallverse.orders
                SET order_status = 'completed',
                    payment_status = 'paid',
                    completed_at = v_now,
                    updated_at = v_now
                WHERE id = p_order_id;
                SELECT coalesce(max(sequence_no), 0) + 1 INTO v_seq
                FROM mallverse.order_status_events WHERE order_id = p_order_id;
                INSERT INTO mallverse.order_status_events (
                    id, order_id, sequence_no, event_type,
                    order_status, payment_status, fulfillment_status,
                    reason_code, actor_category, created_at
                ) VALUES (
                    pg_catalog.gen_random_uuid(), p_order_id, v_seq, 'cod_payment_collected',
                    'completed', 'paid', 'delivered',
                    p_reason_code, 'admin', v_now
                );
                RETURN pg_catalog.jsonb_build_object('idempotent', false, 'order_status', 'completed', 'payment_status', 'paid', 'fulfillment_status', 'delivered');
            END;
            $$
            SQL);

        // 6. Seed initial approved commercial development policy (version 1, system bootstrap actor).
        $canonicalBootstrap = json_encode([
            'cod_enabled' => true,
            'cod_fee_minor' => '0',
            'cod_max_payable_exclusive_minor' => '2000000',
            'currency' => 'INR',
            'express_delivery_enabled' => true,
            'express_delivery_fee_minor' => '19900',
            'express_delivery_max_days' => 2,
            'express_delivery_min_days' => 1,
            'free_standard_delivery_enabled' => true,
            'free_standard_delivery_threshold_minor' => '199900',
            'payment_reservation_seconds' => 900,
            'quote_validity_seconds' => 900,
            'standard_delivery_enabled' => true,
            'standard_delivery_fee_minor' => '9900',
            'standard_delivery_max_days' => 5,
            'standard_delivery_min_days' => 3,
        ], JSON_THROW_ON_ERROR);
        $bootstrapDigestHex = hash('sha256', $canonicalBootstrap);

        $db->statement(<<<'SQL'
            INSERT INTO mallverse.commerce_policy_versions (
                id, version, previous_version_id, rollback_of_version_id,
                currency, cod_enabled, cod_max_payable_exclusive_minor, cod_fee_minor,
                standard_delivery_enabled, standard_delivery_fee_minor,
                free_standard_delivery_enabled, free_standard_delivery_threshold_minor,
                express_delivery_enabled, express_delivery_fee_minor,
                standard_delivery_min_days, standard_delivery_max_days,
                express_delivery_min_days, express_delivery_max_days,
                quote_validity_seconds, payment_reservation_seconds,
                actor_type, actor_ref, change_reason, version_digest
            ) VALUES (
                ?, 1, NULL, NULL,
                'INR', true, 2000000, 0,
                true, 9900,
                true, 199900,
                true, 19900,
                3, 5,
                1, 2,
                900, 900,
                'system_bootstrap', 'system:batch_5_bootstrap',
                'Initial approved MallVerse commercial development defaults.',
                decode(?, 'hex')
            )
            SQL, [self::BOOTSTRAP_POLICY_ID, $bootstrapDigestHex]);

        $db->statement(<<<'SQL'
            INSERT INTO mallverse.commerce_policy_active (
                singleton_id, policy_version_id, policy_version,
                activated_by_type, activated_by_ref
            ) VALUES (
                1, ?, 1, 'system_bootstrap', 'system:batch_5_bootstrap'
            )
            SQL, [self::BOOTSTRAP_POLICY_ID]);

        // 7. Strict least-privilege runtime grants.
        $allTables = implode(', ', [
            'mallverse.commerce_policy_versions',
            'mallverse.commerce_policy_active',
            'mallverse.order_number_counters',
            'mallverse.checkout_quotes',
            'mallverse.orders',
            'mallverse.order_items',
            'mallverse.order_delivery_addresses',
            'mallverse.payment_attempts',
            'mallverse.order_status_events',
            'mallverse.order_inventory_allocations',
        ]);
        $db->statement("REVOKE ALL ON {$allTables} FROM PUBLIC, \"{$role}\"");

        // Read-only policy & order support tables for runtime.
        $db->statement("GRANT SELECT ON mallverse.commerce_policy_versions, mallverse.commerce_policy_active, mallverse.payment_attempts, mallverse.order_inventory_allocations TO \"{$role}\"");

        // Quotes: read, insert, mark consumed_at only. No DELETE.
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (id, customer_id, mall_id, shopping_revision, address_id, address_updated_at, address_digest,
                    delivery_method, payment_method, policy_version_id, policy_version, currency,
                    subtotal_minor, discount_minor, delivery_charge_minor, payment_fee_minor, tax_minor, tax_inclusive, total_minor,
                    estimated_delivery_min, estimated_delivery_max, terms_snapshot, terms_digest, created_at, expires_at),
                UPDATE (consumed_at)
            ON mallverse.checkout_quotes TO "{$role}"
            SQL);

        // Orders: read + insert only (state transitions happen exclusively via SECURITY DEFINER routines).
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (id, customer_id, mall_id, quote_id, placement_key, placement_request_digest,
                    shopping_revision, order_status, payment_status, fulfillment_status, currency,
                    subtotal_minor, discount_minor, delivery_charge_minor, payment_fee_minor, tax_minor, tax_inclusive, total_minor,
                    delivery_method, payment_method, policy_version_id, policy_version, accepted_terms,
                    estimated_delivery_min, estimated_delivery_max, payment_due_at, placed_at, updated_at)
            ON mallverse.orders TO "{$role}"
            SQL);

        // Immutable snapshots and append-only initial event: read + insert only.
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (id, order_id, line_number, listing_id, store_id, store_slug, store_name, floor_code,
                    product_code, product_name, sku, variant_label, primary_media,
                    quantity, currency, unit_price_minor, line_total_minor)
            ON mallverse.order_items TO "{$role}"
            SQL);
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (order_id, recipient_name, mobile, house_number, street, locality, landmark, city, state, pin_code, country_code)
            ON mallverse.order_delivery_addresses TO "{$role}"
            SQL);
        $db->statement(<<<SQL
            GRANT SELECT,
                INSERT (id, order_id, sequence_no, event_type, order_status, payment_status, fulfillment_status, reason_code, actor_category, created_at)
            ON mallverse.order_status_events TO "{$role}"
            SQL);

        // Revoke EXECUTE on all batch-5 functions and grant only the two customer routines.
        $allFunctions = [
            'mallverse.tg_immutable_record()',
            'mallverse.tg_commerce_policy_versions_insert()',
            'mallverse.tg_commerce_policy_active_guard()',
            'mallverse.tg_orders_before_insert()',
            'mallverse.tg_orders_before_update()',
            'mallverse.tg_order_status_events_insert()',
            'mallverse.tg_order_allocations_transition()',
            'mallverse.checkout_allocate_order_number(integer)',
            'mallverse.tg_checkout_assign_order_number()',
            'mallverse.tg_verify_cod_order_complete()',
            'mallverse.checkout_consume_cod_order(uuid, uuid)',
            'mallverse.checkout_cancel_customer_order(uuid, uuid, text)',
            'mallverse.checkout_reserve_pending_order(uuid, uuid, timestamptz)',
            'mallverse.checkout_confirm_online_payment(uuid, uuid, text)',
            'mallverse.checkout_fail_online_payment(uuid, uuid, text)',
            'mallverse.checkout_expire_pending_order(uuid)',
            'mallverse.checkout_transition_fulfillment(uuid, text, text)',
            'mallverse.checkout_collect_cod_payment(uuid, text)',
        ];
        foreach ($allFunctions as $fn) {
            $db->statement("REVOKE ALL ON FUNCTION {$fn} FROM PUBLIC, \"{$role}\"");
        }
        $db->statement("GRANT EXECUTE ON FUNCTION mallverse.checkout_consume_cod_order(uuid, uuid) TO \"{$role}\"");
        $db->statement("GRANT EXECUTE ON FUNCTION mallverse.checkout_cancel_customer_order(uuid, uuid, text) TO \"{$role}\"");
    }

    public function down(): void
    {
        throw new RuntimeException('Customer checkout and orders are forward-only. Preserve orders, snapshots, allocations and policy history.');
    }
};
