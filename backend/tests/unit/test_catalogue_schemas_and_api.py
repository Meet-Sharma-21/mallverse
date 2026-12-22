"""Offline unit tests for demonstration catalogue seed definitions, cursors, schemas, and API contracts."""

import base64
import json
from unittest.mock import MagicMock
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select, tuple_
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import OperationalError

from app.catalogue import queries
from app.catalogue import seed as seed_module
from app.catalogue.models import Product, Store
from app.catalogue.queries import (
    MAX_SEARCH_LENGTH,
    ProductCursorPayload,
    ProductListFilters,
    decode_product_cursor,
    encode_product_cursor,
    escape_like,
    normalize_search_query,
)
from app.catalogue.schemas import (
    Availability,
    CategoryRef,
    DEMO_CATALOGUE_NOTICE,
    MediaAsset,
    PaginationMeta,
    Price,
    ProductListResponse,
    ProductStoreRef,
    ProductSummary,
)
from app.catalogue.seed import SeedConflictError, SeedReport, _validate_seed_definitions, _verify_schema_revision
from app.catalogue.seed_data import (
    CATEGORY_SEEDS,
    CommercialProductSeed,
    FLOOR_SEEDS,
    MALL_SEED,
    PRODUCT_SEEDS,
    STORE_SEEDS,
)
from app.config import ConfigurationError, Settings
from app.db import get_db_session
from app.errors import ProblemError
from app.main import create_app

EXAMPLE_PASSWORD = "fixture%password@localhost"


def _test_settings() -> Settings:
    return Settings.model_validate(
        {
            "APP_ENV": "test",
            "DB_HOST": "127.0.0.1",
            "DB_PORT": "55432",
            "DB_NAME": "mallverse_test",
            "DB_USER": "mallverse_test_app",
            "DB_PASSWORD": EXAMPLE_PASSWORD,
        },
    )


@pytest.fixture
def unit_client(monkeypatch):
    engine = MagicMock()
    monkeypatch.setattr("app.main.create_runtime_engine", lambda _settings: engine)
    app = create_app(_test_settings())
    mock_session = MagicMock()
    app.dependency_overrides[get_db_session] = lambda: iter([mock_session])
    with TestClient(app) as client:
        yield client, mock_session


def test_seed_identities_match_approved_commercial_catalogue():
    _validate_seed_definitions()

    assert MALL_SEED.slug == "mallverse"
    assert MALL_SEED.status == "active"
    assert MALL_SEED.currency == "INR"
    assert MALL_SEED.timezone == "Asia/Kolkata"

    assert [(f.code, f.ordinal) for f in FLOOR_SEEDS] == [("G", 0), ("L1", 1), ("L2", 2), ("L3", 3)]
    assert [c.slug for c in CATEGORY_SEEDS] == ["electronics"]

    assert len(STORE_SEEDS) == 20
    assert len({s.slug for s in STORE_SEEDS}) == 20
    active_stores = [s for s in STORE_SEEDS if s.status == "active"]
    planned_stores = [s for s in STORE_SEEDS if s.status == "planned"]
    assert [(s.slug, s.floor_code) for s in active_stores] == [("nextech", "G")]
    assert len(planned_stores) == 19

    expected_products = [
        ("ELEC-HP-001", "White Wireless Headphones", 249900, 12),
        ("ELEC-SP-001", "Smartphone", 2499900, 8),
        ("ELEC-LP-001", "Laptop", 5999900, 5),
        ("ELEC-TAB-001", "Tablet", 1999900, 7),
        ("ELEC-SW-001", "Smartwatch", 499900, 10),
        ("ELEC-TV-001", "Television", 3999900, 3),
        ("ELEC-EB-001", "Wireless Earbuds", 349900, 15),
        ("ELEC-MON-001", "Computer Monitor", 1799900, 6),
    ]
    assert [
        (p.product_code, p.name, p.price_minor, p.on_hand) for p in PRODUCT_SEEDS
    ] == expected_products
    for item in PRODUCT_SEEDS:
        assert item.store_slug == "nextech"
        assert item.category_slug == "electronics"
        assert item.reserved == 0
        assert item.licence_ref == item.product_code
        assert item.asset_key.startswith("models/electronics/")
        assert "__premium-preview" not in item.asset_key


def test_search_normalization_and_like_escaping():
    assert normalize_search_query(None) is None
    assert normalize_search_query("  Wireless  ") == "Wireless"
    assert escape_like("100%_test\\ok") == "100\\%\\_test\\\\ok"

    for blank in ("", "   ", "\t\n"):
        with pytest.raises(ProblemError) as err:
            normalize_search_query(blank)
        assert err.value.status == 422
        assert err.value.code == "invalid_request"


@pytest.mark.parametrize(
    ("sort", "keyset"),
    [
        ("product_code_asc", ["ELEC-HP-001", "nextech"]),
        ("name_asc", ["Laptop", "nextech", "ELEC-LP-001"]),
        ("price_asc", [249900, "nextech", "ELEC-HP-001"]),
        ("price_desc", [5999900, "nextech", "ELEC-LP-001"]),
    ],
)
def test_bound_cursor_roundtrip(sort, keyset):
    token = encode_product_cursor(
        ProductCursorPayload(
            mall="mallverse",
            q="Headphones",
            category="electronics",
            store="nextech",
            in_stock=True,
            sort=sort,
            k=keyset,
        ),
    )
    decoded = decode_product_cursor(
        token,
        expected_mall="mallverse",
        expected_q="Headphones",
        expected_category="electronics",
        expected_store="nextech",
        expected_in_stock=True,
        expected_sort=sort,
    )
    assert decoded == tuple(keyset)


def test_cursor_rejects_tampering_scope_mismatch_and_bad_types():
    valid = encode_product_cursor(
        ProductCursorPayload(
            mall="mallverse",
            q="Watch",
            category="electronics",
            store="nextech",
            in_stock=True,
            sort="price_asc",
            k=[499900, "nextech", "ELEC-SW-001"],
        ),
    )

    # Mismatched mall, filter, or sort order must all return 422 invalid_cursor.
    mismatches = [
        {"expected_mall": "other-mall"},
        {"expected_q": "Headphones"},
        {"expected_category": None},
        {"expected_store": "harvest-hall"},
        {"expected_in_stock": False},
        {"expected_sort": "price_desc"},
    ]
    base_kwargs = {
        "expected_mall": "mallverse",
        "expected_q": "Watch",
        "expected_category": "electronics",
        "expected_store": "nextech",
        "expected_in_stock": True,
        "expected_sort": "price_asc",
    }
    for override in mismatches:
        with pytest.raises(ProblemError) as err:
            decode_product_cursor(valid, **(base_kwargs | override))
        assert err.value.status == 422
        assert err.value.code == "invalid_cursor"

    def b64(obj: object) -> str:
        raw = json.dumps(obj).encode("utf-8")
        return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")

    malformed_tokens = [
        "not-valid-b64!",
        "A" * 513,
        "abcde",  # length % 4 == 1
        b64([1, 2, 3]),
        b64({"v": 2, "mall": "mallverse", "sort": "price_asc", "k": [1, "nextech", "ELEC-HP-001"]}),
        b64({"v": 1, "mall": "mallverse", "sort": "price_asc", "k": [True, "nextech", "ELEC-HP-001"]}),
        b64({"v": 1, "mall": "mallverse", "sort": "price_asc", "k": [-1, "nextech", "ELEC-HP-001"]}),
        b64({"v": 1, "mall": "mallverse", "sort": "price_asc", "k": ["nextech", "ELEC-HP-001"]}),
        b64({"v": 1, "mall": "mallverse", "sort": "price_asc", "extra": 1, "k": [1, "s", "p"]}),
    ]
    for bad in malformed_tokens:
        with pytest.raises(ProblemError) as err:
            decode_product_cursor(bad, expected_mall="mallverse", expected_q=None, expected_category=None, expected_store=None, expected_in_stock=None, expected_sort="price_asc")
        assert err.value.status == 422
        assert err.value.code == "invalid_cursor"


def test_postgresql_keyset_tuple_compilation():
    stmt = select(Product.product_code).where(
        tuple_(Product.product_code, Store.slug) > tuple_("ELEC-HP-001", "nextech"),
    )
    compiled = str(stmt.compile(dialect=postgresql.dialect()))
    assert "(mallverse.products.product_code, mallverse.stores.slug) >" in compiled


@pytest.mark.parametrize("sort", ["product_code_asc", "name_asc", "price_asc", "price_desc"])
def test_list_products_queries_execute_all_sort_variants_without_n_plus_one(sort):
    mall_id = uuid4()
    listing_id = uuid4()
    fake_mall = MagicMock(id=mall_id, slug="mallverse", currency="INR")
    fake_offer = MagicMock(
        product_id=uuid4(),
        variant_id=uuid4(),
        listing_id=listing_id,
        product_code="ELEC-HP-001",
        product_name="White Wireless Headphones",
        description=None,
        category_slug="electronics",
        category_name="Electronics",
        store_slug="nextech",
        store_name="NexTech",
        floor_code="G",
        price_minor=249900,
        currency="INR",
        default_variant_sku="ELEC-HP-001-DEFAULT",
        available_quantity=12,
        variant_count=1,
    )
    session = MagicMock()
    session.scalars.return_value.one_or_none.return_value = fake_mall
    session.execute.return_value.all.return_value = [fake_offer]
    session.scalars.return_value.all.return_value = []

    cursor = encode_product_cursor(
        ProductCursorPayload(
            mall="mallverse",
            q=None,
            category=None,
            store=None,
            in_stock=None,
            sort=sort,
            k=(
                ["ELEC-HP-001", "nextech"]
                if sort == "product_code_asc"
                else (
                    ["White Wireless Headphones", "nextech", "ELEC-HP-001"]
                    if sort == "name_asc"
                    else [249900, "nextech", "ELEC-HP-001"]
                )
            ),
        ),
    )

    response = queries.list_products(
        session,
        "mallverse",
        ProductListFilters(sort=sort, limit=1, cursor=cursor),
    )
    assert len(response.items) == 1
    assert response.items[0].listing_id == listing_id
    # Exactly 1 aggregated offer query + 1 batch media query (no per-item queries).
    assert session.execute.call_count == 1
    assert session.scalars.call_count == 2
    compiled_sql = str(session.execute.call_args.args[0].compile(dialect=postgresql.dialect()))
    assert "pg_" not in compiled_sql
    assert "__premium-preview" not in compiled_sql


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/malls/mallverse/products?limit=0",
        "/api/v1/malls/mallverse/products?limit=101",
        "/api/v1/malls/mallverse/products?sort=random",
        "/api/v1/malls/mallverse/products?category=Invalid_Upper",
        f"/api/v1/malls/mallverse/products?q={'a' * 81}",
        "/api/v1/malls/mallverse/stores?status=archived",
        "/api/v1/malls/Bad%20Mall/floors",
        "/api/v1/malls/mallverse/stores/Bad$Store/products/ELEC-HP-001",
    ],
)
def test_invalid_query_and_path_parameters_return_structured_422(unit_client, path):
    client, _ = unit_client
    resp = client.get(path)
    assert resp.status_code == 422
    assert resp.headers["Content-Type"] == "application/problem+json"
    body = resp.json()
    assert body["code"] == "invalid_request"
    assert body["request_id"] == resp.headers["X-Request-ID"]


def test_blank_search_and_bad_cursor_return_422(unit_client, monkeypatch):
    client, _ = unit_client
    monkeypatch.setattr(queries, "_get_active_mall", lambda *_args: MagicMock(slug="mallverse"))

    blank_q = client.get("/api/v1/malls/mallverse/products?q=%20%20")
    assert blank_q.status_code == 422
    assert blank_q.json()["code"] == "invalid_request"

    bad_cursor = client.get("/api/v1/malls/mallverse/products?cursor=not_valid_json_payload")
    assert bad_cursor.status_code == 422
    assert bad_cursor.json()["code"] == "invalid_cursor"
    assert bad_cursor.json()["request_id"] == bad_cursor.headers["X-Request-ID"]


def test_catalogue_database_error_redacts_details(unit_client, monkeypatch, caplog):
    client, _ = unit_client

    def fail_db(*_args, **_kwargs):
        raise OperationalError(None, None, Exception(EXAMPLE_PASSWORD))

    monkeypatch.setattr(queries, "list_malls", fail_db)
    resp = client.get("/api/v1/malls", headers={"X-Request-ID": "forged-id"})
    assert resp.status_code == 503
    assert resp.headers["Content-Type"] == "application/problem+json"
    body = resp.json()
    assert body["code"] == "service_not_ready"
    assert body["request_id"] == resp.headers["X-Request-ID"] != "forged-id"
    assert EXAMPLE_PASSWORD not in resp.text + caplog.text


def test_openapi_documents_demo_catalogue_and_listing_id(unit_client):
    client, _ = unit_client
    schema = client.get("/openapi.json").json()

    products_get = schema["paths"]["/api/v1/malls/{mall}/products"]["get"]
    assert DEMO_CATALOGUE_NOTICE in products_get["description"]
    assert "listing_id" in schema["components"]["schemas"]["ProductSummary"]["properties"]
    assert "listing_id" in schema["components"]["schemas"]["VariantSummary"]["properties"]
    assert "category" not in schema["components"]["schemas"]["StoreSummary"]["properties"]


def test_products_endpoint_forwards_normalized_filters_and_serializes_listing_id(unit_client, monkeypatch):
    client, _ = unit_client
    sample_listing_id = uuid4()
    captured: list[ProductListFilters] = []

    def fake_list_products(_session, mall_slug: str, filters: ProductListFilters):
        captured.append(filters)
        return ProductListResponse(
            mall_slug=mall_slug,
            items=[
                ProductSummary(
                    listing_id=sample_listing_id,
                    product_code="ELEC-HP-001",
                    name="White Wireless Headphones",
                    category=CategoryRef(slug="electronics", name="Electronics"),
                    store=ProductStoreRef(slug="nextech", name="NexTech", floor_code="G"),
                    price=Price(amount_minor=249900, currency="INR"),
                    availability=Availability(in_stock=True, available_quantity=12),
                    variant_count=1,
                    default_variant_sku="ELEC-HP-001-DEFAULT",
                    primary_media=MediaAsset(
                        kind="model_3d",
                        asset_key="models/electronics/headphones/white-wireless-headphones.glb",
                        licence_ref="ELEC-HP-001",
                        alt_text="White Wireless Headphones interactive 3D model",
                        sort_order=0,
                    ),
                ),
            ],
            pagination=PaginationMeta(limit=filters.limit, has_more=False, next_cursor=None),
        )

    monkeypatch.setattr(queries, "list_products", fake_list_products)
    resp = client.get("/api/v1/malls/mallverse/products?q=Headphones&category=electronics&store=nextech&in_stock=true")
    assert resp.status_code == 200
    assert resp.headers["X-Request-ID"]
    assert captured == [
        ProductListFilters(
            q="Headphones",
            category="electronics",
            store="nextech",
            in_stock=True,
            sort="product_code_asc",
            limit=24,
            cursor=None,
        ),
    ]
    payload = resp.json()
    assert payload["items"][0]["listing_id"] == str(sample_listing_id)
    assert payload["items"][0]["price"] == {"amount_minor": 249900, "currency": "INR"}


def test_search_length_exact_boundary():
    exact_80 = "x" * MAX_SEARCH_LENGTH
    assert normalize_search_query(exact_80) == exact_80
    assert normalize_search_query(f"  {exact_80}  ") == exact_80

    with pytest.raises(ProblemError) as err:
        normalize_search_query("x" * (MAX_SEARCH_LENGTH + 1))
    assert err.value.status == 422
    assert err.value.code == "invalid_request"


@pytest.mark.parametrize("target", ["test", "development"])
def test_seed_cli_valid_target_succeeds(monkeypatch, capsys, target):
    seen_targets: list[str] = []
    fake_conn = MagicMock()

    class _CM:
        def __enter__(self):
            return fake_conn

        def __exit__(self, *_exc):
            return False

    def fake_mig_conn(env: str):
        seen_targets.append(env)
        return _CM()

    monkeypatch.setattr(seed_module, "migration_connection", fake_mig_conn)
    monkeypatch.setattr(
        seed_module,
        "seed_catalogue",
        lambda _conn: SeedReport(mall_slug="mallverse", inserted={"malls": 1}, existing={"stores": 20}),
    )

    rc = seed_module.main(["--target", target])
    assert rc == 0
    assert seen_targets == [target]
    out, err = capsys.readouterr()
    assert f"Seed completed ({target}, mall=mallverse)" in out
    assert err == ""


@pytest.mark.parametrize("argv", [[], ["--target", "production"], ["--target", "staging"]])
def test_seed_cli_rejects_invalid_or_missing_target(argv):
    with pytest.raises(SystemExit) as exc:
        seed_module.main(argv)
    assert exc.value.code == 2


@pytest.mark.parametrize(
    ("exc_factory", "expected_prefix"),
    [
        (lambda: ConfigurationError("Use an interactive Terminal for the hidden migration password prompt."), "Seed aborted (test)"),
        (lambda: SeedConflictError("Expected Alembic revision '0002_customer_auth'."), "Seed aborted (test)"),
    ],
)
def test_seed_cli_handles_configuration_and_conflict_errors(monkeypatch, capsys, exc_factory, expected_prefix):
    def raise_err(_env: str):
        raise exc_factory()

    monkeypatch.setattr(seed_module, "migration_connection", raise_err)
    rc = seed_module.main(["--target", "test"])
    assert rc == 1
    out, err = capsys.readouterr()
    assert out == ""
    assert expected_prefix in err


def test_seed_cli_redacts_sqlalchemy_errors(monkeypatch, capsys):
    secret = "secret-migrator-password-do-not-leak"

    class _CM:
        def __enter__(self):
            return MagicMock()

        def __exit__(self, *_exc):
            return False

    monkeypatch.setattr(seed_module, "migration_connection", lambda _env: _CM())

    def fail_seed(_conn):
        raise OperationalError("INSERT INTO mallverse.malls", {"password": secret}, Exception(secret))

    monkeypatch.setattr(seed_module, "seed_catalogue", fail_seed)
    rc = seed_module.main(["--target", "test"])
    assert rc == 1
    out, err = capsys.readouterr()
    assert "Seed failed (test): OperationalError" in err
    assert secret not in out + err
    assert "INSERT INTO" not in out + err


@pytest.mark.parametrize(
    "bad_override",
    [
        {"asset_key": "__premium-preview/premium-laptop.glb"},
        {"licence_ref": ""},
        {"reserved": 1},
        {"price_minor": -5},
        {"on_hand": -1},
    ],
)
def test_validate_seed_definitions_rejects_unsafe_or_invalid_items(monkeypatch, bad_override):
    base = PRODUCT_SEEDS[0]
    bad_item = CommercialProductSeed(
        product_code=base.product_code,
        name=base.name,
        category_slug=base.category_slug,
        store_slug=base.store_slug,
        variant_sku=base.variant_sku,
        variant_label=base.variant_label,
        price_minor=bad_override.get("price_minor", base.price_minor),
        on_hand=bad_override.get("on_hand", base.on_hand),
        reserved=bad_override.get("reserved", base.reserved),
        asset_key=bad_override.get("asset_key", base.asset_key),
        licence_ref=bad_override.get("licence_ref", base.licence_ref),
        alt_text=base.alt_text,
    )
    monkeypatch.setattr(seed_module, "PRODUCT_SEEDS", (bad_item,))
    with pytest.raises(SeedConflictError):
        _validate_seed_definitions()


def test_verify_schema_revision_rejects_uninitialized_or_mismatched_revision():
    conn_missing = MagicMock()
    conn_missing.scalar.side_effect = OperationalError("SELECT", None, Exception("missing table"))
    with pytest.raises(SeedConflictError, match="not initialized"):
        _verify_schema_revision(conn_missing)

    conn_wrong = MagicMock()
    conn_wrong.scalar.return_value = "0002_future"
    with pytest.raises(SeedConflictError, match="0002_customer_auth"):
        _verify_schema_revision(conn_wrong)
