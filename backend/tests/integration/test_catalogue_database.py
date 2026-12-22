from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import CheckConstraint, func, inspect, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.catalogue.models import Base, Category, Floor, Inventory, Mall, Product, ProductMedia, ProductVariant, Store, StoreListing
from app.config import SCHEMA, load_settings
from app.db import CATALOGUE_TABLES, create_runtime_engine
from app.main import create_app
from app.migration_access import migration_connection

pytestmark = pytest.mark.integration


@pytest.fixture
def runtime():
    engine = create_runtime_engine(load_settings("test"))
    try:
        with engine.connect() as connection:
            actual = connection.execute(text("SELECT current_database(), current_user")).one()
            assert tuple(actual) == ("mallverse_test", "mallverse_test_app")
            yield connection
    finally:
        engine.dispose()


@pytest.fixture(scope="module")
def migrator():
    with migration_connection("test") as connection:
        yield connection


def test_runtime_schema_and_ready(runtime):
    inspector = inspect(runtime)
    assert set(inspector.get_table_names(schema=SCHEMA)) == {*CATALOGUE_TABLES, "alembic_version", "customers", "customer_sessions"}
    for table in Base.metadata.sorted_tables:
        reflected = inspector.get_columns(table.name, schema=SCHEMA)
        assert {column["name"] for column in reflected} == set(table.columns.keys())
        assert inspector.get_pk_constraint(table.name, schema=SCHEMA)["constrained_columns"] == [
            column.name for column in table.primary_key
        ]
        assert {fk["name"] for fk in inspector.get_foreign_keys(table.name, schema=SCHEMA)} == {
            fk.name or f"fk_{table.name}_{list(fk.columns)[0].name}_{fk.referred_table.name}"
            for fk in table.foreign_key_constraints
        }
        assert {check["name"] for check in inspector.get_check_constraints(table.name, schema=SCHEMA)} == {
            constraint.name for constraint in table.constraints if isinstance(constraint, CheckConstraint)
        }
        assert runtime.scalar(select(func.count()).select_from(table)) >= 0

    with TestClient(create_app(load_settings("test"))) as client:
        live = client.get("/api/v1/health/live")
        assert live.status_code == 200
        assert live.json() == {"status": "live"}
        assert live.headers["X-Request-ID"]

        ready = client.get("/api/v1/health/ready")
        assert ready.status_code == 200
        assert ready.json() == {"status": "ready"}
        assert ready.headers["X-Request-ID"]


@pytest.mark.parametrize("operation", [
    "CREATE TABLE mallverse.phase_12_1b_permission_check (id int)",
    "ALTER TABLE mallverse.malls ADD COLUMN phase_12_1b_permission_check int",
    "INSERT INTO mallverse.malls (id, slug, name, currency, timezone) VALUES "
    "(gen_random_uuid(), 'phase-12-1b-permission-check', 'Temporary check', 'INR', 'UTC')",
    "UPDATE mallverse.malls SET name = name WHERE false",
    "DELETE FROM mallverse.malls WHERE false",
    "SELECT version_num FROM mallverse.alembic_version",
])
def test_application_role_denies_writes_and_migration_metadata(runtime, operation):
    # A savepoint rolls back the statement even if an unexpected grant lets it run.
    savepoint = runtime.begin_nested()
    try:
        with pytest.raises(DBAPIError) as error:
            runtime.execute(text(operation))
        assert error.value.orig.sqlstate == "42501"
    finally:
        savepoint.rollback()


def test_revision_and_database_constraints(migrator):
    with migrator.begin() as transaction:
        try:
            assert migrator.scalar(text("SELECT version_num FROM mallverse.alembic_version")) == "0002_customer_auth"
            token = uuid4().hex

            def insert(model, **values):
                table = model.__table__
                return migrator.scalar(table.insert().values(**values).returning(next(iter(table.primary_key))))

            def denied(sqlstate, model, **values):
                with pytest.raises(IntegrityError) as error, migrator.begin_nested():
                    insert(model, **values)
                assert error.value.orig.sqlstate == sqlstate

            mall = insert(Mall, slug=f"test-{token}-a", name="Temporary A", currency="INR", timezone="UTC")
            other = insert(Mall, slug=f"test-{token}-b", name="Temporary B", currency="INR", timezone="UTC")
            floor = insert(Floor, mall_id=mall, code="G", ordinal=0, name="Ground")
            denied("23503", Store, mall_id=other, floor_id=floor, slug="test", name="Temporary store")
            store = insert(Store, mall_id=mall, floor_id=floor, slug="test", name="Temporary store")
            category = insert(Category, mall_id=mall, slug="test", name="Temporary category")
            denied("23503", Category, mall_id=other, parent_id=category, slug="test", name="Temporary")
            denied("23503", Product, mall_id=other, category_id=category, product_code="P1", name="Temporary")
            product = insert(Product, mall_id=mall, category_id=category, product_code="P1", name="Temporary")
            denied("23505", Product, mall_id=mall, category_id=category, product_code="P1", name="Duplicate")
            second = insert(Product, mall_id=mall, category_id=category, product_code="P2", name="Temporary")
            denied("23503", ProductVariant, mall_id=other, product_id=product, sku="SKU", label="Temporary")
            variant = insert(ProductVariant, mall_id=mall, product_id=product, sku="SKU", label="Temporary")

            offer = {"mall_id": mall, "store_id": store, "variant_id": variant}
            denied("23503", StoreListing, **(offer | {"mall_id": other}), price_minor=100, currency="INR")
            denied("23503", StoreListing, **offer, price_minor=100, currency="USD")
            denied("23514", StoreListing, **offer, price_minor=-1, currency="INR")
            listing = insert(StoreListing, **offer, price_minor=100, currency="INR")
            denied("23503", Inventory, mall_id=other, listing_id=listing, on_hand=1, reserved=0)
            denied("23514", Inventory, mall_id=mall, listing_id=listing, on_hand=1, reserved=2)
            denied("23514", Inventory, mall_id=mall, listing_id=listing, on_hand=-1, reserved=0)
            denied("23514", Inventory, mall_id=mall, listing_id=listing, on_hand=1, reserved=-1)
            insert(Inventory, mall_id=mall, listing_id=listing, on_hand=1, reserved=1)
            media = {"mall_id": mall, "kind": "model_3d", "asset_key": "fixture.glb"}
            denied("23503", ProductMedia, **media, product_id=second, variant_id=variant)
            denied("23514", ProductMedia, **media, product_id=product, publication_status="published")
            insert(ProductMedia, **media, product_id=product, variant_id=variant)
            with pytest.raises(IntegrityError) as error, migrator.begin_nested():
                migrator.execute(Floor.__table__.delete().where(Floor.id == floor))
            assert error.value.orig.sqlstate == "23503"
        finally:
            transaction.rollback()
