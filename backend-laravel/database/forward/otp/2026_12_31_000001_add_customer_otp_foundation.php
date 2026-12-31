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
            throw new RuntimeException('Unexpected OTP foundation database.');
        }
        $prefix = $name === 'mallverse_laravel_dev' ? 'mallverse_laravel' : $name;
        $owner = $prefix.'_migrator';
        $runtime = $prefix.'_app';
        if (! $db->scalar(<<<'SQL'
            SELECT current_database() = ? AND session_user = ? AND current_user = session_user
                AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
                AND (SELECT nspowner = current_user::regrole FROM pg_namespace WHERE nspname = 'mallverse')
            FROM pg_roles WHERE rolname = session_user
            SQL, [$name, $owner])) {
            throw new RuntimeException('OTP foundation requires the schema migrator.');
        }

        $db->statement(<<<'SQL'
            ALTER TABLE mallverse.customers
                ALTER COLUMN email DROP NOT NULL,
                ALTER COLUMN password_hash DROP NOT NULL,
                ADD COLUMN email_verified_at timestamptz,
                ADD COLUMN phone_e164 varchar(16) COLLATE "C",
                ADD COLUMN phone_verified_at timestamptz,
                ADD CONSTRAINT uq_customers_phone_e164 UNIQUE (phone_e164),
                ADD CONSTRAINT ck_customers_phone_e164 CHECK (phone_e164 ~ '\A[+][1-9][0-9]{1,14}\Z'),
                ADD CONSTRAINT ck_customers_phone_verification CHECK (
                    (phone_e164 IS NULL) = (phone_verified_at IS NULL) AND isfinite(phone_verified_at)),
                ADD CONSTRAINT ck_customers_email_verification CHECK (
                    email_verified_at IS NULL OR (email IS NOT NULL AND isfinite(email_verified_at))),
                ADD CONSTRAINT ck_customers_password_identity CHECK (password_hash IS NULL OR email IS NOT NULL),
                ADD CONSTRAINT ck_customers_auth_method CHECK (
                    password_hash IS NOT NULL OR email_verified_at IS NOT NULL OR phone_verified_at IS NOT NULL)
            SQL);

        $db->statement(<<<'SQL'
            CREATE TABLE mallverse.otp_challenges (
                channel varchar(6) COLLATE "C" NOT NULL CHECK (channel IN ('email', 'mobile')),
                identity_key bytea NOT NULL CHECK (octet_length(identity_key) = 32),
                purpose varchar(24) COLLATE "C" NOT NULL CHECK (purpose IN ('authenticate', 'verify_legacy_email')),
                challenge_id uuid NOT NULL UNIQUE,
                code_digest bytea NOT NULL CHECK (octet_length(code_digest) = 32),
                key_version integer NOT NULL CHECK (key_version > 0),
                issued_at timestamptz NOT NULL CHECK (isfinite(issued_at)),
                expires_at timestamptz NOT NULL CHECK (expires_at = issued_at + interval '5 minutes'),
                resend_after timestamptz NOT NULL CHECK (resend_after = issued_at + interval '30 seconds'),
                remaining_attempts smallint NOT NULL CHECK (remaining_attempts BETWEEN 0 AND 5),
                consumed_at timestamptz,
                invalidated_at timestamptz,
                PRIMARY KEY (channel, identity_key, purpose),
                CONSTRAINT ck_otp_legacy_email_channel CHECK (purpose <> 'verify_legacy_email' OR channel = 'email'),
                CONSTRAINT ck_otp_consumption CHECK (
                    consumed_at IS NULL OR (
                        invalidated_at IS NULL AND remaining_attempts > 0
                        AND consumed_at >= issued_at AND consumed_at < expires_at)),
                CONSTRAINT ck_otp_invalidation CHECK (
                    invalidated_at IS NULL OR (isfinite(invalidated_at) AND invalidated_at >= issued_at)),
                CONSTRAINT ck_otp_exhaustion CHECK (remaining_attempts > 0 OR invalidated_at IS NOT NULL)
            )
            SQL);
        $db->statement('CREATE INDEX ix_otp_challenges_expiry ON mallverse.otp_challenges (expires_at)');

        // Identity and schema owner were verified above; the names are fixed or match the disposable fixture pattern.
        $db->statement("REVOKE ALL ON mallverse.otp_challenges FROM PUBLIC, \"{$runtime}\"");
        $db->statement("GRANT INSERT (email_verified_at, phone_e164, phone_verified_at) ON mallverse.customers TO \"{$runtime}\"");
        $db->statement(<<<SQL
            GRANT SELECT,
                  INSERT (channel, identity_key, purpose, challenge_id, code_digest, key_version,
                          issued_at, expires_at, resend_after, remaining_attempts),
                  UPDATE (challenge_id, code_digest, key_version, issued_at, expires_at, resend_after,
                          remaining_attempts, consumed_at, invalidated_at)
            ON mallverse.otp_challenges TO "{$runtime}"
            SQL);
    }

    public function down(): void
    {
        throw new RuntimeException('OTP foundation is forward-only. Review a forward repair to preserve customer identities and sessions.');
    }
};
