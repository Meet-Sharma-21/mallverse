from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger, CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Index,
    MetaData, SmallInteger, String, Text, UniqueConstraint, Uuid, func, text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.config import SCHEMA


class Base(DeclarativeBase):
    metadata = MetaData(schema=SCHEMA, naming_convention={
        "pk": "pk_%(table_name)s",
        "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
        "uq": "uq_%(table_name)s_%(column_0_N_name)s",
        "ck": "ck_%(table_name)s_%(constraint_name)s",
    })


class Record:
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(),
    )


class TenantRecord(Record):
    mall_id: Mapped[UUID] = mapped_column(Uuid)


class Mall(Record, Base):
    __tablename__ = "malls"
    __table_args__ = (
        UniqueConstraint("slug"),
        UniqueConstraint("id", "currency"),
        CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency"),
        CheckConstraint("status IN ('planned', 'active', 'archived')", name="status"),
    )
    slug: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), server_default="planned")
    currency: Mapped[str] = mapped_column(String(3))
    timezone: Mapped[str] = mapped_column(String(100))


class Floor(TenantRecord, Base):
    __tablename__ = "floors"
    __table_args__ = (
        UniqueConstraint("mall_id", "id"),
        UniqueConstraint("mall_id", "code"),
        UniqueConstraint("mall_id", "ordinal"),
    )
    mall_id: Mapped[UUID] = mapped_column(ForeignKey("malls.id", ondelete="RESTRICT"))
    code: Mapped[str] = mapped_column(String(32))
    ordinal: Mapped[int] = mapped_column(SmallInteger)
    name: Mapped[str] = mapped_column(String(200))


class Store(TenantRecord, Base):
    __tablename__ = "stores"
    __table_args__ = (
        UniqueConstraint("mall_id", "id"),
        UniqueConstraint("mall_id", "slug"),
        ForeignKeyConstraint(("mall_id", "floor_id"), ("floors.mall_id", "floors.id"), ondelete="RESTRICT"),
        CheckConstraint("status IN ('planned', 'active', 'archived')", name="status"),
        Index("ix_stores_floor_status", "mall_id", "floor_id", "status"),
    )
    floor_id: Mapped[UUID] = mapped_column(Uuid)
    slug: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20), server_default="planned")


class Category(TenantRecord, Base):
    __tablename__ = "categories"
    __table_args__ = (
        UniqueConstraint("mall_id", "id"),
        UniqueConstraint("mall_id", "slug"),
        ForeignKeyConstraint(
            ("mall_id", "parent_id"), ("categories.mall_id", "categories.id"), ondelete="RESTRICT",
        ),
        CheckConstraint("parent_id IS NULL OR id <> parent_id", name="not_own_parent"),
        Index("ix_categories_parent", "mall_id", "parent_id"),
    )
    mall_id: Mapped[UUID] = mapped_column(ForeignKey("malls.id", ondelete="RESTRICT"))
    parent_id: Mapped[UUID | None] = mapped_column(Uuid)
    slug: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(200))


class Product(TenantRecord, Base):
    __tablename__ = "products"
    __table_args__ = (
        UniqueConstraint("mall_id", "id"),
        UniqueConstraint("mall_id", "product_code"),
        ForeignKeyConstraint(
            ("mall_id", "category_id"), ("categories.mall_id", "categories.id"), ondelete="RESTRICT",
        ),
        CheckConstraint("status IN ('draft', 'published', 'archived')", name="status"),
        Index("ix_products_category_status", "mall_id", "category_id", "status"),
    )
    category_id: Mapped[UUID] = mapped_column(Uuid)
    product_code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), server_default="draft")


class ProductVariant(TenantRecord, Base):
    __tablename__ = "product_variants"
    __table_args__ = (
        UniqueConstraint("mall_id", "id"),
        UniqueConstraint("mall_id", "product_id", "id"),
        UniqueConstraint("mall_id", "sku"),
        ForeignKeyConstraint(
            ("mall_id", "product_id"), ("products.mall_id", "products.id"), ondelete="RESTRICT",
        ),
        CheckConstraint("status IN ('draft', 'published', 'archived')", name="status"),
        CheckConstraint("jsonb_typeof(attributes) = 'object'", name="attributes_object"),
    )
    product_id: Mapped[UUID] = mapped_column(Uuid)
    sku: Mapped[str] = mapped_column(String(100))
    label: Mapped[str] = mapped_column(String(200))
    attributes: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    status: Mapped[str] = mapped_column(String(20), server_default="draft")


class StoreListing(TenantRecord, Base):
    __tablename__ = "store_listings"
    __table_args__ = (
        UniqueConstraint("mall_id", "id"),
        UniqueConstraint("mall_id", "store_id", "variant_id"),
        ForeignKeyConstraint(("mall_id", "store_id"), ("stores.mall_id", "stores.id"), ondelete="RESTRICT"),
        ForeignKeyConstraint(
            ("mall_id", "variant_id"), ("product_variants.mall_id", "product_variants.id"), ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(("mall_id", "currency"), ("malls.id", "malls.currency"), ondelete="RESTRICT"),
        CheckConstraint("price_minor BETWEEN 0 AND 9007199254740991", name="price_minor"),
        CheckConstraint("status IN ('draft', 'published', 'archived')", name="status"),
        Index("ix_listings_store_status_price", "mall_id", "store_id", "status", "price_minor", "id"),
        Index("ix_listings_variant", "mall_id", "variant_id"),
        Index("ix_listings_currency", "mall_id", "currency"),
    )
    store_id: Mapped[UUID] = mapped_column(Uuid)
    variant_id: Mapped[UUID] = mapped_column(Uuid)
    price_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(String(3))
    status: Mapped[str] = mapped_column(String(20), server_default="draft")


class Inventory(Base):
    __tablename__ = "inventory"
    __table_args__ = (
        ForeignKeyConstraint(
            ("mall_id", "listing_id"), ("store_listings.mall_id", "store_listings.id"), ondelete="RESTRICT",
        ),
        CheckConstraint("on_hand >= 0", name="on_hand"),
        CheckConstraint("reserved >= 0 AND reserved <= on_hand", name="reserved"),
    )
    listing_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    mall_id: Mapped[UUID] = mapped_column(Uuid)
    on_hand: Mapped[int] = mapped_column(server_default="0")
    reserved: Mapped[int] = mapped_column(server_default="0")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(),
    )


class ProductMedia(TenantRecord, Base):
    __tablename__ = "product_media"
    __table_args__ = (
        ForeignKeyConstraint(
            ("mall_id", "product_id"), ("products.mall_id", "products.id"), ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ("mall_id", "product_id", "variant_id"),
            ("product_variants.mall_id", "product_variants.product_id", "product_variants.id"),
            ondelete="RESTRICT",
        ),
        CheckConstraint("kind IN ('image', 'model_3d', 'video')", name="kind"),
        CheckConstraint("publication_status IN ('draft', 'published', 'archived')", name="publication_status"),
        CheckConstraint("publication_status <> 'published' OR licence_ref IS NOT NULL", name="published_licence"),
        CheckConstraint("sort_order >= 0", name="sort_order"),
        Index("ix_media_publication_order", "mall_id", "product_id", "publication_status", "sort_order"),
        Index("ix_media_variant", "mall_id", "product_id", "variant_id"),
    )
    product_id: Mapped[UUID] = mapped_column(Uuid)
    variant_id: Mapped[UUID | None] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(20))
    asset_key: Mapped[str] = mapped_column(Text)
    licence_ref: Mapped[str | None] = mapped_column(Text)
    alt_text: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(server_default="0")
    publication_status: Mapped[str] = mapped_column(String(20), server_default="draft")
