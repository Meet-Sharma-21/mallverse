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
            throw new RuntimeException('Unexpected account details database.');
        }
        $prefix = $name === 'mallverse_laravel_dev' ? 'mallverse_laravel' : $name;
        if (! $db->scalar(<<<'SQL'
            SELECT session_user = ? AND current_user = session_user
                AND nspowner = current_user::regrole
                AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
            FROM pg_namespace, pg_roles
            WHERE nspname = 'mallverse' AND rolname = current_user
            SQL, [$prefix.'_migrator'])) {
            throw new RuntimeException('Account details require the schema migrator.');
        }
        $role = $prefix.'_app';

        $db->statement(<<<'SQL'
            ALTER TABLE mallverse.customers
                ADD COLUMN first_name varchar(80),
                ADD COLUMN last_name varchar(80),
                ADD CONSTRAINT ck_customers_first_name CHECK (first_name <> '' AND first_name = btrim(first_name) AND first_name !~ '[[:cntrl:]]'),
                ADD CONSTRAINT ck_customers_last_name CHECK (last_name <> '' AND last_name = btrim(last_name) AND last_name !~ '[[:cntrl:]]')
            SQL);
        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.customer_addresses (
                id uuid PRIMARY KEY,
                customer_id uuid NOT NULL REFERENCES mallverse.customers (id) ON DELETE CASCADE,
                slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 20),
                recipient_name varchar(100) NOT NULL CHECK (btrim(recipient_name) <> '' AND recipient_name !~ '[[:cntrl:]]'),
                mobile varchar(16) COLLATE "C" NOT NULL CHECK (mobile ~ '\A[+][1-9][0-9]{1,14}\Z'),
                house_number varchar(120) NOT NULL CHECK (btrim(house_number) <> '' AND house_number !~ '[[:cntrl:]]'),
                street varchar(160) NOT NULL CHECK (btrim(street) <> '' AND street !~ '[[:cntrl:]]'),
                locality varchar(120) NOT NULL CHECK (btrim(locality) <> '' AND locality !~ '[[:cntrl:]]'),
                landmark varchar(120) CHECK (btrim(landmark) <> '' AND landmark !~ '[[:cntrl:]]'),
                city varchar(100) NOT NULL CHECK (btrim(city) <> '' AND city !~ '[[:cntrl:]]'),
                state varchar(40) NOT NULL,
                pin_code varchar(16) COLLATE "C" NOT NULL,
                country_code varchar(2) COLLATE "C" NOT NULL,
                is_default boolean NOT NULL DEFAULT false,
                created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
                updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
                CONSTRAINT uq_customer_address_slot UNIQUE (customer_id, slot),
                CONSTRAINT ck_customer_address_india CHECK (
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
        $db->statement('CREATE UNIQUE INDEX uq_customer_address_default ON mallverse.customer_addresses (customer_id) WHERE is_default');
        $db->statement("REVOKE ALL ON mallverse.customer_addresses FROM PUBLIC, \"{$role}\"");
        $db->statement("GRANT UPDATE (first_name, last_name) ON mallverse.customers TO \"{$role}\"");
        $db->statement(<<<SQL
            GRANT SELECT, DELETE,
                INSERT (id, customer_id, slot, recipient_name, mobile, house_number, street, locality,
                    landmark, city, state, pin_code, country_code, is_default),
                UPDATE (recipient_name, mobile, house_number, street, locality, landmark, city, state,
                    pin_code, country_code, is_default, updated_at)
            ON mallverse.customer_addresses TO "{$role}"
            SQL);
    }

    public function down(): void
    {
        throw new RuntimeException('Customer account details are forward-only. Preserve profile and address data.');
    }
};
