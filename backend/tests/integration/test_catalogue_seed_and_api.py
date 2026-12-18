"""Integration tests for transactional seeding and read-only catalogue APIs on mallverse_test."""

from dataclasses import dataclass, field
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Connection, func, select, text
from sqlalchemy.exc import DBAPIError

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
from app.catalogue.seed import SeedConflictError, seed_catalogue
from app.catalogue.seed_data import FLOOR_SEEDS, PRODUCT_SEEDS, STORE_SEEDS
from app.config import load_settings
from app.db import CATALOGUE_TABLES, create_runtime_engine
from app.main import create_app
from app.migration_access import migration_connection

pytestmark = pytest.mark.integration


@dataclass
class FixtureCleaner:
    """Tracks committed synthetic rows on mallverse_test and deletes them in reverse FK order."""

    migrator: Connection
    malls: list[UUID] = field(default_factory=list)
    floors: list[UUID] = field(default_factory=list)
    stores: list[UUID] = field(default_factory=list)
    categories: list[UUID] = field(default_factory=list)
    products: list[UUID] = field(default_factory=list)
    variants: list[UUID] = field(default_factory=list)
    media: list[UUID] = field(default_factory=list)
    listings: list[UUID] = field(default_factory=list)
    inventories: list[UUID] = field(default_factory=list)

    def insert(self, model, **values) -> UUID:
        table = model.__table__
        record_id = self.migrator.scalar(table.insert().values(**values).returning(next(iter(table.primary_key))))
        if model is Mall:
            self.malls.append(record_id)
        elif model is Floor:
            self.floors.append(record_id)
        elif model is Store:
            self.stores.append(record_id)
        elif model is Category:
            self.categories.append(record_id)
        elif model is Product:
            self.products.append(record_id)
        elif model is ProductVariant:
            self.variants.append(record_id)
        elif model is ProductMedia:
            self.media.append(record_id)
        elif model is StoreListing:
            self.listings.append(record_id)
        elif model is Inventory:
            self.inventories.append(record_id)
        return record_id

    def cleanup(self) -> None:
        with self.migrator.begin():
            if self.inventories:
                self.migrator.execute(Inventory.__table__.delete().where(Inventory.listing_id.in_(self.inventories)))
            if self.listings:
                self.migrator.execute(StoreListing.__table__.delete().where(StoreListing.id.in_(self.listings)))
            if self.media:
                self.migrator.execute(ProductMedia.__table__.delete().where(ProductMedia.id.in_(self.media)))
            if self.variants:
                self.migrator.execute(ProductVariant.__table__.delete().where(ProductVariant.id.in_(self.variants)))
            if self.products:
                self.migrator.execute(Product.__table__.delete().where(Product.id.in_(self.products)))
            if self.categories:
                self.migrator.execute(Category.__table__.delete().where(Category.id.in_(self.categories)))
            if self.stores:
                self.migrator.execute(Store.__table__.delete().where(Store.id.in_(self.stores)))
            if self.floors:
                self.migrator.execute(Floor.__table__.delete().where(Floor.id.in_(self.floors)))
            if self.malls:
                self.migrator.execute(Mall.__table__.delete().where(Mall.id.in_(self.malls)))


@pytest.fixture(scope="module")
def migrator():
    with migration_connection("test") as connection:
        yield connection


@pytest.fixture(scope="module")
def seeded_test_db(migrator):
    seed_catalogue(migrator)
    return migrator


@pytest.fixture
def api_client(seeded_test_db):
    with TestClient(create_app(load_settings("test"))) as client:
        yield client


@pytest.fixture
def db_fixture(seeded_test_db):
    cleaner = FixtureCleaner(migrator=seeded_test_db)
    try:
        yield cleaner
    finally:
        cleaner.cleanup()


def test_seed_idempotency_preserves_inventory_prices_status_and_media(seeded_test_db):
    second = seed_catalogue(seeded_test_db)
    assert second.inserted == {}
    assert second.existing == {
        "malls": 1,
        "floors": 4,
        "stores": 20,
        "categories": 1,
        "products": 8,
        "product_variants": 8,
        "store_listings": 8,
        "inventory": 8,
        "product_media": 8,
    }

    with seeded_test_db.begin() as tx:
        try:
            hp_prod_id = seeded_test_db.scalar(
                select(Product.id).where(Product.product_code == "ELEC-HP-001"),
            )
            hp_listing_id = seeded_test_db.scalar(
                select(StoreListing.id)
                .join(ProductVariant, ProductVariant.id == StoreListing.variant_id)
                .where(ProductVariant.product_id == hp_prod_id),
            )
            seeded_test_db.execute(
                Inventory.__table__.update()
                .where(Inventory.listing_id == hp_listing_id)
                .values(on_hand=4, reserved=1),
            )
            seeded_test_db.execute(
                StoreListing.__table__.update()
                .where(StoreListing.id == hp_listing_id)
                .values(price_minor=123456),
            )
            seeded_test_db.execute(
                Store.__table__.update().where(Store.slug == "harvest-hall").values(status="archived"),
            )

            rerun = seed_catalogue(seeded_test_db)
            assert rerun.inserted == {}

            inv = seeded_test_db.execute(
                select(Inventory.on_hand, Inventory.reserved).where(Inventory.listing_id == hp_listing_id),
            ).one()
            assert (inv.on_hand, inv.reserved) == (4, 1)
            assert (
                seeded_test_db.scalar(select(StoreListing.price_minor).where(StoreListing.id == hp_listing_id))
                == 123456
            )
            assert seeded_test_db.scalar(select(Store.status).where(Store.slug == "harvest-hall")) == "archived"
            assert seeded_test_db.scalar(select(func.count()).select_from(ProductMedia)) == 8
        finally:
            tx.rollback()


def test_seed_conflict_detection_rolls_back(seeded_test_db):
    with seeded_test_db.begin() as tx:
        try:
            other_prod_id = seeded_test_db.scalar(select(Product.id).where(Product.product_code == "ELEC-SP-001"))
            seeded_test_db.execute(
                ProductVariant.__table__.update()
                .where(ProductVariant.sku == "ELEC-HP-001-DEFAULT")
                .values(product_id=other_prod_id),
            )
            with pytest.raises(SeedConflictError, match="ELEC-HP-001-DEFAULT"):
                seed_catalogue(seeded_test_db)
        finally:
            tx.rollback()


def test_malls_floors_and_directory_stores(api_client):
    malls_resp = api_client.get("/api/v1/malls")
    assert malls_resp.status_code == 200
    assert malls_resp.headers["X-Request-ID"]
    assert malls_resp.json()["items"] == [
        {
            "slug": "mallverse",
            "name": "MallVerse",
            "status": "active",
            "currency": "INR",
            "timezone": "Asia/Kolkata",
        },
    ]

    floors_resp = api_client.get("/api/v1/malls/mallverse/floors")
    assert floors_resp.status_code == 200
    floors = floors_resp.json()["items"]
    assert [f["code"] for f in floors] == [f.code for f in FLOOR_SEEDS]
    assert floors[0] == {
        "code": "G",
        "ordinal": 0,
        "name": "Arrival",
        "active_store_count": 1,
        "planned_store_count": 4,
    }
    for upper in floors[1:]:
        assert upper["active_store_count"] == 0
        assert upper["planned_store_count"] == 5

    stores_resp = api_client.get("/api/v1/malls/mallverse/stores")
    assert stores_resp.status_code == 200
    stores = stores_resp.json()["items"]
    assert len(stores) == 20
    assert {s["slug"] for s in stores} == {s.slug for s in STORE_SEEDS}
    active = [s for s in stores if s["status"] == "active"]
    planned = [s for s in stores if s["status"] == "planned"]
    assert len(active) == 1
    assert active[0]["slug"] == "nextech"
    assert active[0]["floor"]["code"] == "G"
    assert active[0]["published_product_count"] == 8
    assert all(s["published_product_count"] == 0 for s in planned)

    filtered = api_client.get("/api/v1/malls/mallverse/stores?status=active&floor=G")
    assert filtered.status_code == 200
    assert [s["slug"] for s in filtered.json()["items"]] == ["nextech"]


def test_all_eight_products_variants_and_listings(api_client):
    list_resp = api_client.get("/api/v1/malls/mallverse/products")
    assert list_resp.status_code == 200
    list_body = list_resp.json()
    assert list_body["pagination"] == {"limit": 24, "has_more": False, "next_cursor": None}
    by_code = {item["product_code"]: item for item in list_body["items"]}
    assert len(by_code) == 8

    for item in PRODUCT_SEEDS:
        listed = by_code[item.product_code]
        assert UUID(listed["listing_id"])
        assert listed["name"] == item.name
        assert listed["price"] == {"amount_minor": item.price_minor, "currency": "INR"}
        assert listed["availability"] == {"in_stock": True, "available_quantity": item.on_hand}
        assert listed["primary_media"]["asset_key"] == item.asset_key
        assert listed["primary_media"]["licence_ref"] == item.licence_ref

        detail_resp = api_client.get(f"/api/v1/malls/mallverse/stores/nextech/products/{item.product_code}")
        assert detail_resp.status_code == 200
        detail = detail_resp.json()
        assert detail["price"] == listed["price"]
        assert detail["availability"] == listed["availability"]
        assert len(detail["variants"]) == 1
        assert detail["variants"][0]["listing_id"] == listed["listing_id"]
        assert detail["variants"][0]["sku"] == item.variant_sku

        var_resp = api_client.get(f"/api/v1/malls/mallverse/stores/nextech/products/{item.product_code}/variants")
        assert var_resp.status_code == 200
        assert var_resp.json()["items"] == detail["variants"]


def test_search_filtering_and_cursor_pagination(api_client):
    search = api_client.get("/api/v1/malls/mallverse/products?q=Wireless")
    assert search.status_code == 200
    assert {item["product_code"] for item in search.json()["items"]} == {"ELEC-EB-001", "ELEC-HP-001"}

    wildcard = api_client.get("/api/v1/malls/mallverse/products?q=%25")
    assert wildcard.status_code == 200
    assert wildcard.json()["items"] == []

    # Verify deterministic ordering modes and in_stock filter
    in_stock_all = api_client.get("/api/v1/malls/mallverse/products?in_stock=true&limit=24")
    assert in_stock_all.status_code == 200
    assert len(in_stock_all.json()["items"]) == 8

    by_name = api_client.get("/api/v1/malls/mallverse/products?sort=name_asc&limit=24").json()["items"]
    assert [i["name"] for i in by_name] == sorted(i["name"] for i in by_name)

    by_code = api_client.get("/api/v1/malls/mallverse/products?sort=product_code_asc&limit=24").json()["items"]
    assert [i["product_code"] for i in by_code] == sorted(i["product_code"] for i in by_code)

    by_price_asc = api_client.get("/api/v1/malls/mallverse/products?sort=price_asc&limit=24").json()["items"]
    assert [i["price"]["amount_minor"] for i in by_price_asc] == sorted(
        i["price"]["amount_minor"] for i in by_price_asc
    )

    # Traverse all 8 items across limit=3 pages deterministically by price descending.
    seen_codes: list[str] = []
    seen_prices: list[int] = []
    cursor: str | None = None
    for expected_count, expect_more in ((3, True), (3, True), (2, False)):
        url = "/api/v1/malls/mallverse/products?sort=price_desc&limit=3&category=electronics&store=nextech"
        if cursor:
            url += f"&cursor={cursor}"
        page = api_client.get(url)
        assert page.status_code == 200
        body = page.json()
        assert len(body["items"]) == expected_count
        assert body["pagination"]["has_more"] is expect_more
        for item in body["items"]:
            seen_codes.append(item["product_code"])
            seen_prices.append(item["price"]["amount_minor"])
        if cursor:
            # Cursor generated for price_desc must be rejected if caller switches sort or store filter.
            mismatch = api_client.get(f"/api/v1/malls/mallverse/products?sort=price_asc&limit=3&cursor={cursor}")
            assert mismatch.status_code == 422
            assert mismatch.json()["code"] == "invalid_cursor"
        cursor = body["pagination"]["next_cursor"]

    assert len(seen_codes) == len(set(seen_codes)) == 8
    assert seen_prices == sorted(seen_prices, reverse=True)


def test_unknown_and_planned_identifiers_return_404(api_client):
    for path, code in (
        ("/api/v1/malls/unknown-mall/floors", "mall_not_found"),
        ("/api/v1/malls/unknown-mall/stores", "mall_not_found"),
        ("/api/v1/malls/unknown-mall/products", "mall_not_found"),
        ("/api/v1/malls/mallverse/stores/harvest-hall/products/ELEC-HP-001", "store_not_found"),
        ("/api/v1/malls/mallverse/stores/no-such-store/products/ELEC-HP-001", "store_not_found"),
        ("/api/v1/malls/mallverse/stores/nextech/products/ELEC-DOES-NOT-EXIST", "product_not_found"),
        ("/api/v1/malls/mallverse/stores/nextech/products/ELEC-DOES-NOT-EXIST/variants", "product_not_found"),
    ):
        resp = api_client.get(path)
        assert resp.status_code == 404
        assert resp.headers["Content-Type"] == "application/problem+json"
        body = resp.json()
        assert body["code"] == code
        assert body["request_id"] == resp.headers["X-Request-ID"]


def test_unpublished_preview_media_and_availability_guards(seeded_test_db, db_fixture, api_client):
    token = uuid4().hex[:8]
    oos_code = f"ELEC-OOS-{token}"
    draft_code = f"ELEC-DRF-{token}"

    with seeded_test_db.begin():
        mall_id = seeded_test_db.scalar(select(Mall.id).where(Mall.slug == "mallverse"))
        floor_g_id = seeded_test_db.scalar(select(Floor.id).where(Floor.mall_id == mall_id, Floor.code == "G"))
        nextech_id = seeded_test_db.scalar(select(Store.id).where(Store.mall_id == mall_id, Store.slug == "nextech"))
        cat_id = seeded_test_db.scalar(select(Category.id).where(Category.mall_id == mall_id, Category.slug == "electronics"))
        sp_prod_id = seeded_test_db.scalar(select(Product.id).where(Product.mall_id == mall_id, Product.product_code == "ELEC-SP-001"))

        # 1. Draft preview media on ELEC-SP-001 + unrelated draft variant media must stay hidden
        db_fixture.insert(
            ProductMedia,
            mall_id=mall_id,
            product_id=sp_prod_id,
            variant_id=None,
            kind="model_3d",
            asset_key="__premium-preview/premium-smartphone.glb",
            licence_ref=None,
            alt_text="Internal preview",
            sort_order=0,
            publication_status="draft",
        )
        draft_sp_var = db_fixture.insert(
            ProductVariant,
            mall_id=mall_id,
            product_id=sp_prod_id,
            sku=f"ELEC-SP-DRAFT-{token}",
            label="Prototype",
            attributes={},
            status="draft",
        )
        db_fixture.insert(
            ProductMedia,
            mall_id=mall_id,
            product_id=sp_prod_id,
            variant_id=draft_sp_var,
            kind="image",
            asset_key=f"models/electronics/smartphones/proto-{token}.png",
            licence_ref="ELEC-SP-001",
            sort_order=1,
            publication_status="published",
        )
        # Published variant NOT sold in Nextech (draft listing) must also never leak media
        unlisted_pub_var = db_fixture.insert(
            ProductVariant,
            mall_id=mall_id,
            product_id=sp_prod_id,
            sku=f"ELEC-SP-UNLISTED-{token}",
            label="Unlisted Edition",
            attributes={},
            status="published",
        )
        unlisted_listing = db_fixture.insert(
            StoreListing,
            mall_id=mall_id,
            store_id=nextech_id,
            variant_id=unlisted_pub_var,
            price_minor=2999900,
            currency="INR",
            status="draft",
        )
        db_fixture.insert(Inventory, mall_id=mall_id, listing_id=unlisted_listing, on_hand=4, reserved=0)
        db_fixture.insert(
            ProductMedia,
            mall_id=mall_id,
            product_id=sp_prod_id,
            variant_id=unlisted_pub_var,
            kind="image",
            asset_key=f"models/electronics/smartphones/unlisted-{token}.png",
            licence_ref="ELEC-SP-001",
            sort_order=0,
            publication_status="published",
        )

        # 2. Published product with reserved == on_hand + extra media row must report 0 stock (not multiplied!)
        oos_prod = db_fixture.insert(
            Product,
            mall_id=mall_id,
            category_id=cat_id,
            product_code=oos_code,
            name="Reserved Stock Item",
            status="published",
        )
        oos_var = db_fixture.insert(
            ProductVariant,
            mall_id=mall_id,
            product_id=oos_prod,
            sku=f"{oos_code}-V1",
            label="Reserved",
            attributes={"edition": "demo"},
            status="published",
        )
        oos_listing = db_fixture.insert(
            StoreListing,
            mall_id=mall_id,
            store_id=nextech_id,
            variant_id=oos_var,
            price_minor=150000,
            currency="INR",
            status="published",
        )
        db_fixture.insert(Inventory, mall_id=mall_id, listing_id=oos_listing, on_hand=5, reserved=5)
        for idx in range(2):
            db_fixture.insert(
                ProductMedia,
                mall_id=mall_id,
                product_id=oos_prod,
                variant_id=None,
                kind="image",
                asset_key=f"models/electronics/demo-{token}-{idx}.png",
                licence_ref=f"DEMO-{idx}",
                sort_order=idx,
                publication_status="published",
            )

        # 3. Draft product and archived store must never appear anywhere
        draft_prod = db_fixture.insert(
            Product,
            mall_id=mall_id,
            category_id=cat_id,
            product_code=draft_code,
            name="Hidden Draft Item",
            status="draft",
        )
        draft_var = db_fixture.insert(
            ProductVariant,
            mall_id=mall_id,
            product_id=draft_prod,
            sku=f"{draft_code}-V1",
            label="Hidden",
            attributes={},
            status="published",
        )
        draft_listing = db_fixture.insert(
            StoreListing,
            mall_id=mall_id,
            store_id=nextech_id,
            variant_id=draft_var,
            price_minor=99900,
            currency="INR",
            status="published",
        )
        db_fixture.insert(Inventory, mall_id=mall_id, listing_id=draft_listing, on_hand=10, reserved=0)
        archived_store = db_fixture.insert(
            Store,
            mall_id=mall_id,
            floor_id=floor_g_id,
            slug=f"archived-{token}",
            name="Archived Tenant",
            status="archived",
        )
        assert archived_store

    sp_detail = api_client.get("/api/v1/malls/mallverse/stores/nextech/products/ELEC-SP-001").json()
    asset_keys = [m["asset_key"] for m in sp_detail["media"]]
    assert asset_keys == ["models/electronics/smartphones/nextech-smartphone-silver.glb"]
    assert all("__premium-preview" not in k for k in asset_keys)

    oos_list = api_client.get("/api/v1/malls/mallverse/products?in_stock=false").json()
    assert [i["product_code"] for i in oos_list["items"]] == [oos_code]
    assert oos_list["items"][0]["availability"] == {"in_stock": False, "available_quantity": 0}

    assert api_client.get(f"/api/v1/malls/mallverse/stores/nextech/products/{draft_code}").status_code == 404
    all_codes = {i["product_code"] for i in api_client.get("/api/v1/malls/mallverse/products").json()["items"]}
    assert draft_code not in all_codes

    store_slugs = {s["slug"] for s in api_client.get("/api/v1/malls/mallverse/stores").json()["items"]}
    assert f"archived-{token}" not in store_slugs


def test_cross_mall_isolation(seeded_test_db, db_fixture, api_client):
    token = uuid4().hex[:8]
    other_mall_slug = f"other-mall-{token}"
    other_store_slug = f"other-store-{token}"
    other_prod_code = f"OTH-{token}"

    with seeded_test_db.begin():
        other_mall = db_fixture.insert(
            Mall,
            slug=other_mall_slug,
            name="Other Mall",
            status="active",
            currency="USD",
            timezone="UTC",
        )
        other_floor = db_fixture.insert(Floor, mall_id=other_mall, code="G", ordinal=0, name="Ground")
        other_store = db_fixture.insert(
            Store,
            mall_id=other_mall,
            floor_id=other_floor,
            slug=other_store_slug,
            name="Other Store",
            status="active",
        )
        other_cat = db_fixture.insert(Category, mall_id=other_mall, slug="electronics", name="Electronics")
        other_prod = db_fixture.insert(
            Product,
            mall_id=other_mall,
            category_id=other_cat,
            product_code=other_prod_code,
            name="Cross Mall Item",
            status="published",
        )
        other_var = db_fixture.insert(
            ProductVariant,
            mall_id=other_mall,
            product_id=other_prod,
            sku=f"{other_prod_code}-DEFAULT",
            label="Standard",
            attributes={},
            status="published",
        )
        other_listing = db_fixture.insert(
            StoreListing,
            mall_id=other_mall,
            store_id=other_store,
            variant_id=other_var,
            price_minor=1999,
            currency="USD",
            status="published",
        )
        db_fixture.insert(Inventory, mall_id=other_mall, listing_id=other_listing, on_hand=4, reserved=0)

    mv_products = api_client.get("/api/v1/malls/mallverse/products").json()["items"]
    assert all(item["product_code"] != other_prod_code for item in mv_products)
    assert api_client.get(f"/api/v1/malls/mallverse/stores/{other_store_slug}/products/{other_prod_code}").status_code == 404
    assert api_client.get(f"/api/v1/malls/{other_mall_slug}/stores/nextech/products/ELEC-HP-001").status_code == 404

    other_detail = api_client.get(
        f"/api/v1/malls/{other_mall_slug}/stores/{other_store_slug}/products/{other_prod_code}",
    )
    assert other_detail.status_code == 200
    assert other_detail.json()["price"] == {"amount_minor": 1999, "currency": "USD"}


def test_seeded_runtime_role_denies_mutations_and_health_passes(api_client):
    assert api_client.get("/api/v1/health/live").json() == {"status": "live"}
    assert api_client.get("/api/v1/health/ready").json() == {"status": "ready"}
    assert len(CATALOGUE_TABLES) == 9

    engine = create_runtime_engine(load_settings("test"))
    try:
        with engine.connect() as conn:
            for sql in (
                "UPDATE mallverse.inventory SET on_hand = 0 WHERE false",
                "DELETE FROM mallverse.store_listings WHERE false",
                "UPDATE mallverse.store_listings SET price_minor = 1 WHERE false",
            ):
                sp = conn.begin_nested()
                try:
                    with pytest.raises(DBAPIError) as err:
                        conn.execute(text(sql))
                    assert err.value.orig.sqlstate == "42501"
                finally:
                    sp.rollback()
    finally:
        engine.dispose()
