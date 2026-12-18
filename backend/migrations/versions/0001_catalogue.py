"""Create the initial catalogue schema objects and read-only grants."""
from alembic import op

revision = "0001_catalogue"
down_revision = None
branch_labels = None
depends_on = None

# Frozen revision SQL keeps historical migrations independent of future ORM changes.
DDL = (
    """CREATE TABLE mallverse.malls (
    slug VARCHAR(100) NOT NULL,
    name VARCHAR(200) NOT NULL,
    status VARCHAR(20) DEFAULT 'planned' NOT NULL,
    currency VARCHAR(3) NOT NULL,
    timezone VARCHAR(100) NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_malls PRIMARY KEY (id),
    CONSTRAINT uq_malls_slug UNIQUE (slug),
    CONSTRAINT uq_malls_id_currency UNIQUE (id, currency),
    CONSTRAINT ck_malls_currency CHECK (currency ~ '^[A-Z]{3}$'),
    CONSTRAINT ck_malls_status CHECK (status IN ('planned', 'active', 'archived'))
)
    """,
    """CREATE TABLE mallverse.categories (
    mall_id UUID NOT NULL,
    parent_id UUID,
    slug VARCHAR(100) NOT NULL,
    name VARCHAR(200) NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_categories PRIMARY KEY (id),
    CONSTRAINT uq_categories_mall_id_id UNIQUE (mall_id, id),
    CONSTRAINT uq_categories_mall_id_slug UNIQUE (mall_id, slug),
    CONSTRAINT fk_categories_mall_id_categories FOREIGN KEY(mall_id, parent_id) REFERENCES mallverse.categories (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT ck_categories_not_own_parent CHECK (parent_id IS NULL OR id <> parent_id),
    CONSTRAINT fk_categories_mall_id_malls FOREIGN KEY(mall_id) REFERENCES mallverse.malls (id) ON DELETE RESTRICT
)
    """,
    "CREATE INDEX ix_categories_parent ON mallverse.categories (mall_id, parent_id)",
    """CREATE TABLE mallverse.floors (
    mall_id UUID NOT NULL,
    code VARCHAR(32) NOT NULL,
    ordinal SMALLINT NOT NULL,
    name VARCHAR(200) NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_floors PRIMARY KEY (id),
    CONSTRAINT uq_floors_mall_id_id UNIQUE (mall_id, id),
    CONSTRAINT uq_floors_mall_id_code UNIQUE (mall_id, code),
    CONSTRAINT uq_floors_mall_id_ordinal UNIQUE (mall_id, ordinal),
    CONSTRAINT fk_floors_mall_id_malls FOREIGN KEY(mall_id) REFERENCES mallverse.malls (id) ON DELETE RESTRICT
)
    """,
    """CREATE TABLE mallverse.products (
    category_id UUID NOT NULL,
    product_code VARCHAR(64) NOT NULL,
    name VARCHAR(200) NOT NULL,
    description TEXT,
    status VARCHAR(20) DEFAULT 'draft' NOT NULL,
    mall_id UUID NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_products PRIMARY KEY (id),
    CONSTRAINT uq_products_mall_id_id UNIQUE (mall_id, id),
    CONSTRAINT uq_products_mall_id_product_code UNIQUE (mall_id, product_code),
    CONSTRAINT fk_products_mall_id_categories FOREIGN KEY(mall_id, category_id) REFERENCES mallverse.categories (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT ck_products_status CHECK (status IN ('draft', 'published', 'archived'))
)
    """,
    "CREATE INDEX ix_products_category_status ON mallverse.products (mall_id, category_id, status)",
    """CREATE TABLE mallverse.stores (
    floor_id UUID NOT NULL,
    slug VARCHAR(100) NOT NULL,
    name VARCHAR(200) NOT NULL,
    status VARCHAR(20) DEFAULT 'planned' NOT NULL,
    mall_id UUID NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_stores PRIMARY KEY (id),
    CONSTRAINT uq_stores_mall_id_id UNIQUE (mall_id, id),
    CONSTRAINT uq_stores_mall_id_slug UNIQUE (mall_id, slug),
    CONSTRAINT fk_stores_mall_id_floors FOREIGN KEY(mall_id, floor_id) REFERENCES mallverse.floors (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT ck_stores_status CHECK (status IN ('planned', 'active', 'archived'))
)
    """,
    "CREATE INDEX ix_stores_floor_status ON mallverse.stores (mall_id, floor_id, status)",
    """CREATE TABLE mallverse.product_variants (
    product_id UUID NOT NULL,
    sku VARCHAR(100) NOT NULL,
    label VARCHAR(200) NOT NULL,
    attributes JSONB DEFAULT '{}'::jsonb NOT NULL,
    status VARCHAR(20) DEFAULT 'draft' NOT NULL,
    mall_id UUID NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_product_variants PRIMARY KEY (id),
    CONSTRAINT uq_product_variants_mall_id_id UNIQUE (mall_id, id),
    CONSTRAINT uq_product_variants_mall_id_product_id_id UNIQUE (mall_id, product_id, id),
    CONSTRAINT uq_product_variants_mall_id_sku UNIQUE (mall_id, sku),
    CONSTRAINT fk_product_variants_mall_id_products FOREIGN KEY(mall_id, product_id) REFERENCES mallverse.products (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT ck_product_variants_status CHECK (status IN ('draft', 'published', 'archived')),
    CONSTRAINT ck_product_variants_attributes_object CHECK (jsonb_typeof(attributes) = 'object')
)
    """,
    """CREATE TABLE mallverse.product_media (
    product_id UUID NOT NULL,
    variant_id UUID,
    kind VARCHAR(20) NOT NULL,
    asset_key TEXT NOT NULL,
    licence_ref TEXT,
    alt_text TEXT,
    sort_order INTEGER DEFAULT '0' NOT NULL,
    publication_status VARCHAR(20) DEFAULT 'draft' NOT NULL,
    mall_id UUID NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_product_media PRIMARY KEY (id),
    CONSTRAINT fk_product_media_mall_id_products FOREIGN KEY(mall_id, product_id) REFERENCES mallverse.products (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_product_media_mall_id_product_variants FOREIGN KEY(mall_id, product_id, variant_id) REFERENCES mallverse.product_variants (mall_id, product_id, id) ON DELETE RESTRICT,
    CONSTRAINT ck_product_media_kind CHECK (kind IN ('image', 'model_3d', 'video')),
    CONSTRAINT ck_product_media_publication_status CHECK (publication_status IN ('draft', 'published', 'archived')),
    CONSTRAINT ck_product_media_published_licence CHECK (publication_status <> 'published' OR licence_ref IS NOT NULL),
    CONSTRAINT ck_product_media_sort_order CHECK (sort_order >= 0)
)
    """,
    "CREATE INDEX ix_media_publication_order ON mallverse.product_media (mall_id, product_id, publication_status, sort_order)",
    "CREATE INDEX ix_media_variant ON mallverse.product_media (mall_id, product_id, variant_id)",
    """CREATE TABLE mallverse.store_listings (
    store_id UUID NOT NULL,
    variant_id UUID NOT NULL,
    price_minor BIGINT NOT NULL,
    currency VARCHAR(3) NOT NULL,
    status VARCHAR(20) DEFAULT 'draft' NOT NULL,
    mall_id UUID NOT NULL,
    id UUID NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_store_listings PRIMARY KEY (id),
    CONSTRAINT uq_store_listings_mall_id_id UNIQUE (mall_id, id),
    CONSTRAINT uq_store_listings_mall_id_store_id_variant_id UNIQUE (mall_id, store_id, variant_id),
    CONSTRAINT fk_store_listings_mall_id_stores FOREIGN KEY(mall_id, store_id) REFERENCES mallverse.stores (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_store_listings_mall_id_product_variants FOREIGN KEY(mall_id, variant_id) REFERENCES mallverse.product_variants (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_store_listings_mall_id_malls FOREIGN KEY(mall_id, currency) REFERENCES mallverse.malls (id, currency) ON DELETE RESTRICT,
    CONSTRAINT ck_store_listings_price_minor CHECK (price_minor BETWEEN 0 AND 9007199254740991),
    CONSTRAINT ck_store_listings_status CHECK (status IN ('draft', 'published', 'archived'))
)
    """,
    "CREATE INDEX ix_listings_currency ON mallverse.store_listings (mall_id, currency)",
    "CREATE INDEX ix_listings_store_status_price ON mallverse.store_listings (mall_id, store_id, status, price_minor, id)",
    "CREATE INDEX ix_listings_variant ON mallverse.store_listings (mall_id, variant_id)",
    """CREATE TABLE mallverse.inventory (
    listing_id UUID NOT NULL,
    mall_id UUID NOT NULL,
    on_hand INTEGER DEFAULT '0' NOT NULL,
    reserved INTEGER DEFAULT '0' NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT pk_inventory PRIMARY KEY (listing_id),
    CONSTRAINT fk_inventory_mall_id_store_listings FOREIGN KEY(mall_id, listing_id) REFERENCES mallverse.store_listings (mall_id, id) ON DELETE RESTRICT,
    CONSTRAINT ck_inventory_on_hand CHECK (on_hand >= 0),
    CONSTRAINT ck_inventory_reserved CHECK (reserved >= 0 AND reserved <= on_hand)
)
    """,
)

TABLES = (
    "malls",
    "categories",
    "floors",
    "products",
    "stores",
    "product_variants",
    "product_media",
    "store_listings",
    "inventory",
)


def upgrade() -> None:
    for statement in DDL:
        op.execute(statement)
    role = op.get_context().config.attributes["catalogue_app_role"]
    tables = ", ".join(f"mallverse.{name}" for name in TABLES)
    op.execute(f"GRANT SELECT ON TABLE {tables} TO {role}")


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table, schema="mallverse")
