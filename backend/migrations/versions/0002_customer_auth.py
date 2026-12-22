"""Add customer identities and revocable sessions without changing catalogue grants."""
from alembic import op

revision = "0002_customer_auth"
down_revision = "0001_catalogue"
branch_labels = None
depends_on = None


def upgrade() -> None:
    role = op.get_context().config.attributes["catalogue_app_role"]
    op.execute("""
        CREATE TABLE mallverse.customers (
            id UUID CONSTRAINT pk_customers PRIMARY KEY,
            email VARCHAR(254) COLLATE "C" NOT NULL,
            password_hash VARCHAR(256) NOT NULL,
            disabled BOOLEAN DEFAULT false NOT NULL,
            created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            CONSTRAINT uq_customers_email UNIQUE (email),
            CONSTRAINT ck_customers_email CHECK (email = lower(btrim(email)) AND position('@' in email) > 1),
            CONSTRAINT ck_customers_argon2id CHECK (password_hash LIKE '$argon2id$%')
        )
    """)
    op.execute("""
        CREATE TABLE mallverse.customer_sessions (
            id UUID CONSTRAINT pk_customer_sessions PRIMARY KEY,
            customer_id UUID NOT NULL,
            token_digest BYTEA NOT NULL,
            created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            revoked_at TIMESTAMPTZ,
            CONSTRAINT fk_customer_sessions_customer_id_customers FOREIGN KEY (customer_id)
                REFERENCES mallverse.customers(id) ON DELETE RESTRICT,
            CONSTRAINT uq_customer_sessions_token_digest UNIQUE (token_digest),
            CONSTRAINT ck_customer_sessions_digest CHECK (octet_length(token_digest) = 32),
            CONSTRAINT ck_customer_sessions_expiry CHECK (expires_at > created_at),
            CONSTRAINT ck_customer_sessions_revocation CHECK (revoked_at IS NULL OR revoked_at >= created_at)
        )
    """)
    op.execute("CREATE INDEX ix_sessions_customer ON mallverse.customer_sessions (customer_id)")
    op.execute("CREATE INDEX ix_sessions_expiry ON mallverse.customer_sessions (expires_at)")
    for table in ("customers", "customer_sessions"):
        op.execute(f"REVOKE ALL ON mallverse.{table} FROM PUBLIC, {role}")
    op.execute(f"GRANT SELECT, INSERT (id, email, password_hash) ON mallverse.customers TO {role}")
    op.execute(f"""
        GRANT SELECT, INSERT (id, customer_id, token_digest, expires_at), UPDATE (revoked_at)
        ON mallverse.customer_sessions TO {role}
    """)


def downgrade() -> None:
    # Never discard accounts or session history on a routine rollback.
    op.execute("LOCK TABLE mallverse.customers, mallverse.customer_sessions IN ACCESS EXCLUSIVE MODE")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT FROM mallverse.customers) OR EXISTS (SELECT FROM mallverse.customer_sessions)
            THEN RAISE EXCEPTION 'Cannot downgrade populated authentication tables';
            END IF;
        END $$
    """)
    op.drop_table("customer_sessions", schema="mallverse")
    op.drop_table("customers", schema="mallverse")
