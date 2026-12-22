"""Explicit, transactional, idempotent demonstration-data seeder.

Run manually with the environment's migration/schema-owner role:
    .venv/bin/python -m app.catalogue.seed --target {development|test}
"""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass, field
import sys
from uuid import UUID, uuid4

from sqlalchemy import Connection, and_, or_, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import SQLAlchemyError

from app.catalogue.models import (
    Category,
    Floor,
    Inventory,
    Mall,
    Product,
    ProductMedia,
    ProductVariant,
    Store,
    StoreListing,
)
from app.catalogue.seed_data import (
    CATEGORY_SEEDS,
    FLOOR_SEEDS,
    MALL_SEED,
    PRODUCT_SEEDS,
    STORE_SEEDS,
)
from app.config import SCHEMA, ConfigurationError, Environment
from app.migration_access import migration_connection

EXPECTED_SCHEMA_REVISION = "0002_customer_auth"
# Deterministic signed 64-bit integer locking concurrent catalogue seed executions.
SEED_ADVISORY_LOCK_KEY = 5572769516836245827
PREVIEW_ASSET_PREFIX = "__premium-preview/"


class SeedConflictError(RuntimeError):
    """Raised when existing catalogue records conflict with intended identity or relationships."""


@dataclass(slots=True)
class SeedReport:
    mall_slug: str
    inserted: dict[str, int] = field(default_factory=dict)
    existing: dict[str, int] = field(default_factory=dict)

    def record(self, table: str, *, created: bool) -> None:
        bucket = self.inserted if created else self.existing
        bucket[table] = bucket.get(table, 0) + 1


@contextmanager
def _seed_transaction(connection: Connection):
    if connection.in_transaction():
        with connection.begin_nested():
            yield
    else:
        with connection.begin():
            yield


def _validate_seed_definitions() -> None:
    for item in PRODUCT_SEEDS:
        if item.asset_key.startswith(PREVIEW_ASSET_PREFIX) or not item.licence_ref:
            raise SeedConflictError(f"Product {item.product_code} references an unlicensed or preview asset.")
        if item.price_minor < 0 or item.on_hand < 0 or item.reserved != 0:
            raise SeedConflictError(f"Invalid commercial demo stock/price specification for {item.product_code}.")


def _verify_schema_revision(connection: Connection) -> None:
    try:
        revision = connection.scalar(text(f"SELECT version_num FROM {SCHEMA}.alembic_version"))
    except SQLAlchemyError as exc:
        raise SeedConflictError("Catalogue schema is not initialized; run Alembic upgrade first.") from exc
    if revision != EXPECTED_SCHEMA_REVISION:
        raise SeedConflictError(
            f"Expected Alembic revision {EXPECTED_SCHEMA_REVISION!r}, found {revision!r}.",
        )


def seed_catalogue(connection: Connection) -> SeedReport:
    """Populate demonstration data idempotently inside a single advisory-locked transaction."""
    _validate_seed_definitions()
    report = SeedReport(mall_slug=MALL_SEED.slug)

    with _seed_transaction(connection):
        connection.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": SEED_ADVISORY_LOCK_KEY})
        _verify_schema_revision(connection)

        # 1. Mall
        mall_stmt = (
            pg_insert(Mall.__table__)
            .values(
                id=uuid4(),
                slug=MALL_SEED.slug,
                name=MALL_SEED.name,
                status=MALL_SEED.status,
                currency=MALL_SEED.currency,
                timezone=MALL_SEED.timezone,
            )
            .on_conflict_do_nothing(constraint="uq_malls_slug")
            .returning(Mall.id)
        )
        created_mall_id = connection.scalar(mall_stmt)
        mall_row = connection.execute(
            select(Mall.id, Mall.currency).where(Mall.slug == MALL_SEED.slug),
        ).one()
        if mall_row.currency != MALL_SEED.currency:
            raise SeedConflictError(
                f"Mall {MALL_SEED.slug!r} currency mismatch: expected {MALL_SEED.currency}, found {mall_row.currency}.",
            )
        mall_id: UUID = mall_row.id
        report.record("malls", created=created_mall_id is not None)

        # 2. Floors (validate both natural code and ordinal uniqueness before insert)
        floor_ids: dict[str, UUID] = {}
        for floor in FLOOR_SEEDS:
            matches = connection.execute(
                select(Floor.id, Floor.code, Floor.ordinal).where(
                    Floor.mall_id == mall_id,
                    or_(Floor.code == floor.code, Floor.ordinal == floor.ordinal),
                ),
            ).all()
            if len(matches) > 1:
                raise SeedConflictError(f"Floor {floor.code!r} conflicts with existing floor ordinals in mall.")
            if len(matches) == 1:
                existing_floor = matches[0]
                if existing_floor.code != floor.code or existing_floor.ordinal != floor.ordinal:
                    raise SeedConflictError(
                        f"Floor conflict for {floor.code!r} (ordinal {floor.ordinal}): "
                        f"existing record has code={existing_floor.code!r}, ordinal={existing_floor.ordinal}.",
                    )
                floor_ids[floor.code] = existing_floor.id
                report.record("floors", created=False)
                continue

            inserted_floor_id = connection.scalar(
                Floor.__table__.insert()
                .values(
                    id=uuid4(),
                    mall_id=mall_id,
                    code=floor.code,
                    ordinal=floor.ordinal,
                    name=floor.name,
                )
                .returning(Floor.id),
            )
            floor_ids[floor.code] = inserted_floor_id
            report.record("floors", created=True)

        # 3. Stores (preserve manually changed status; validate floor relationship)
        store_ids: dict[str, UUID] = {}
        for store in STORE_SEEDS:
            expected_floor_id = floor_ids[store.floor_code]
            created_store_id = connection.scalar(
                pg_insert(Store.__table__)
                .values(
                    id=uuid4(),
                    mall_id=mall_id,
                    floor_id=expected_floor_id,
                    slug=store.slug,
                    name=store.name,
                    status=store.status,
                )
                .on_conflict_do_nothing(constraint="uq_stores_mall_id_slug")
                .returning(Store.id),
            )
            store_row = connection.execute(
                select(Store.id, Store.floor_id).where(
                    Store.mall_id == mall_id,
                    Store.slug == store.slug,
                ),
            ).one()
            if store_row.floor_id != expected_floor_id:
                raise SeedConflictError(f"Store {store.slug!r} belongs to an unexpected floor.")
            store_ids[store.slug] = store_row.id
            report.record("stores", created=created_store_id is not None)

        # 4. Categories (validate root parent_id relationship)
        category_ids: dict[str, UUID] = {}
        for category in CATEGORY_SEEDS:
            created_cat_id = connection.scalar(
                pg_insert(Category.__table__)
                .values(
                    id=uuid4(),
                    mall_id=mall_id,
                    parent_id=None,
                    slug=category.slug,
                    name=category.name,
                )
                .on_conflict_do_nothing(constraint="uq_categories_mall_id_slug")
                .returning(Category.id),
            )
            cat_row = connection.execute(
                select(Category.id, Category.parent_id).where(
                    Category.mall_id == mall_id,
                    Category.slug == category.slug,
                ),
            ).one()
            if cat_row.parent_id is not None:
                raise SeedConflictError(f"Category {category.slug!r} has an unexpected parent_id.")
            category_ids[category.slug] = cat_row.id
            report.record("categories", created=created_cat_id is not None)

        # 5. Products, default variants, store listings, initial inventory, and commercial 3D media
        for item in PRODUCT_SEEDS:
            expected_category_id = category_ids[item.category_slug]
            expected_store_id = store_ids[item.store_slug]

            created_prod_id = connection.scalar(
                pg_insert(Product.__table__)
                .values(
                    id=uuid4(),
                    mall_id=mall_id,
                    category_id=expected_category_id,
                    product_code=item.product_code,
                    name=item.name,
                    description=None,
                    status="published",
                )
                .on_conflict_do_nothing(constraint="uq_products_mall_id_product_code")
                .returning(Product.id),
            )
            prod_row = connection.execute(
                select(Product.id, Product.category_id)
                .where(Product.mall_id == mall_id, Product.product_code == item.product_code)
                .with_for_update(),
            ).one()
            if prod_row.category_id != expected_category_id:
                raise SeedConflictError(f"Product {item.product_code!r} belongs to a different category.")
            product_id: UUID = prod_row.id
            report.record("products", created=created_prod_id is not None)

            created_var_id = connection.scalar(
                pg_insert(ProductVariant.__table__)
                .values(
                    id=uuid4(),
                    mall_id=mall_id,
                    product_id=product_id,
                    sku=item.variant_sku,
                    label=item.variant_label,
                    attributes={"edition": "standard", "is_default": True},
                    status="published",
                )
                .on_conflict_do_nothing(constraint="uq_product_variants_mall_id_sku")
                .returning(ProductVariant.id),
            )
            var_row = connection.execute(
                select(ProductVariant.id, ProductVariant.product_id).where(
                    ProductVariant.mall_id == mall_id,
                    ProductVariant.sku == item.variant_sku,
                ),
            ).one()
            if var_row.product_id != product_id:
                raise SeedConflictError(
                    f"Variant {item.variant_sku!r} is attached to a different product than {item.product_code!r}.",
                )
            variant_id: UUID = var_row.id
            report.record("product_variants", created=created_var_id is not None)

            created_listing_id = connection.scalar(
                pg_insert(StoreListing.__table__)
                .values(
                    id=uuid4(),
                    mall_id=mall_id,
                    store_id=expected_store_id,
                    variant_id=variant_id,
                    price_minor=item.price_minor,
                    currency=MALL_SEED.currency,
                    status="published",
                )
                .on_conflict_do_nothing(constraint="uq_store_listings_mall_id_store_id_variant_id")
                .returning(StoreListing.id),
            )
            listing_row = connection.execute(
                select(StoreListing.id, StoreListing.currency).where(
                    StoreListing.mall_id == mall_id,
                    StoreListing.store_id == expected_store_id,
                    StoreListing.variant_id == variant_id,
                ),
            ).one()
            if listing_row.currency != MALL_SEED.currency:
                raise SeedConflictError(f"Listing for {item.variant_sku!r} has currency {listing_row.currency}.")
            listing_id: UUID = listing_row.id
            report.record("store_listings", created=created_listing_id is not None)

            created_inv_id = connection.scalar(
                pg_insert(Inventory.__table__)
                .values(
                    listing_id=listing_id,
                    mall_id=mall_id,
                    on_hand=item.on_hand,
                    reserved=item.reserved,
                )
                .on_conflict_do_nothing(constraint="pk_inventory")
                .returning(Inventory.listing_id),
            )
            inv_row = connection.execute(
                select(Inventory.listing_id, Inventory.mall_id).where(Inventory.listing_id == listing_id),
            ).one()
            if inv_row.mall_id != mall_id:
                raise SeedConflictError(f"Inventory record for {item.variant_sku!r} belongs to another mall.")
            report.record("inventory", created=created_inv_id is not None)

            # ProductMedia lacks a natural unique constraint in 0001_catalogue, so guard under
            # parent row FOR UPDATE + advisory lock without overwriting manually modified status.
            existing_media = connection.execute(
                select(ProductMedia.id, ProductMedia.variant_id, ProductMedia.licence_ref).where(
                    and_(
                        ProductMedia.mall_id == mall_id,
                        ProductMedia.product_id == product_id,
                        ProductMedia.kind == "model_3d",
                        ProductMedia.asset_key == item.asset_key,
                    ),
                ),
            ).all()
            if len(existing_media) > 1:
                raise SeedConflictError(f"Duplicate media rows already exist for {item.product_code!r}.")
            if len(existing_media) == 1:
                media_row = existing_media[0]
                if media_row.variant_id is not None or media_row.licence_ref != item.licence_ref:
                    raise SeedConflictError(f"Existing media record for {item.product_code!r} conflicts with seed.")
                report.record("product_media", created=False)
            else:
                connection.execute(
                    ProductMedia.__table__.insert().values(
                        id=uuid4(),
                        mall_id=mall_id,
                        product_id=product_id,
                        variant_id=None,
                        kind="model_3d",
                        asset_key=item.asset_key,
                        licence_ref=item.licence_ref,
                        alt_text=item.alt_text,
                        sort_order=0,
                        publication_status="published",
                    ),
                )
                report.record("product_media", created=True)

    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Seed MallVerse demonstration catalogue data.")
    parser.add_argument(
        "--target",
        required=True,
        choices=("development", "test"),
        help="Target database environment matching backend/.env or backend/.env.test.",
    )
    args = parser.parse_args(argv)
    target: Environment = args.target

    try:
        with migration_connection(target) as connection:
            report = seed_catalogue(connection)
    except (ConfigurationError, SeedConflictError) as exc:
        print(f"Seed aborted ({target}): {exc}", file=sys.stderr)
        return 1
    except SQLAlchemyError as exc:
        print(f"Seed failed ({target}): {type(exc).__name__}", file=sys.stderr)
        return 1

    print(
        f"Seed completed ({target}, mall={report.mall_slug}): "
        f"inserted={report.inserted}, existing={report.existing}",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
