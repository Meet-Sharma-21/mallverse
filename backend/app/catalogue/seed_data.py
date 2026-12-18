"""Curated demonstration catalogue seed definitions for Phase 12.1C."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class MallSeed:
    slug: str
    name: str
    status: str
    currency: str
    timezone: str


@dataclass(frozen=True, slots=True)
class FloorSeed:
    code: str
    ordinal: int
    name: str


@dataclass(frozen=True, slots=True)
class StoreSeed:
    slug: str
    name: str
    floor_code: str
    status: str


@dataclass(frozen=True, slots=True)
class CategorySeed:
    slug: str
    name: str


@dataclass(frozen=True, slots=True)
class CommercialProductSeed:
    product_code: str
    name: str
    category_slug: str
    store_slug: str
    variant_sku: str
    variant_label: str
    price_minor: int
    on_hand: int
    reserved: int
    asset_key: str
    licence_ref: str
    alt_text: str


MALL_SEED = MallSeed(
    slug="mallverse",
    name="MallVerse",
    status="active",
    currency="INR",
    timezone="Asia/Kolkata",
)

FLOOR_SEEDS: tuple[FloorSeed, ...] = (
    FloorSeed(code="G", ordinal=0, name="Arrival"),
    FloorSeed(code="L1", ordinal=1, name="Style"),
    FloorSeed(code="L2", ordinal=2, name="Design and Technology"),
    FloorSeed(code="L3", ordinal=3, name="Dining and Living"),
)

STORE_SEEDS: tuple[StoreSeed, ...] = (
    # Ground floor (G): NexTech is the sole active commercial store; four others remain planned.
    StoreSeed(slug="nextech", name="NexTech", floor_code="G", status="active"),
    StoreSeed(slug="harvest-hall", name="Harvest Hall", floor_code="G", status="planned"),
    StoreSeed(slug="aurel-atelier", name="Aurel Atelier", floor_code="G", status="planned"),
    StoreSeed(slug="vector-motor-gallery", name="Vector Motor Gallery", floor_code="G", status="planned"),
    StoreSeed(slug="lumen-jewels", name="Lumen Jewels", floor_code="G", status="planned"),
    # Level 1 (L1)
    StoreSeed(slug="meridian-time", name="Meridian Time", floor_code="L1", status="planned"),
    StoreSeed(slug="vela-jewellery", name="Vela Jewellery", floor_code="L1", status="planned"),
    StoreSeed(slug="silhouette-house", name="Silhouette House", floor_code="L1", status="planned"),
    StoreSeed(slug="stride-studio", name="Stride Studio", floor_code="L1", status="planned"),
    StoreSeed(slug="calibre-gallery", name="Calibre Gallery", floor_code="L1", status="planned"),
    # Level 2 (L2)
    StoreSeed(slug="orbit-arcade", name="Orbit Arcade", floor_code="L2", status="planned"),
    StoreSeed(slug="signal-lab", name="Signal Lab", floor_code="L2", status="planned"),
    StoreSeed(slug="form-and-grain", name="Form & Grain", floor_code="L2", status="planned"),
    StoreSeed(slug="tread-collective", name="Tread Collective", floor_code="L2", status="planned"),
    StoreSeed(slug="iris-collective", name="Iris Collective", floor_code="L2", status="planned"),
    # Level 3 (L3)
    StoreSeed(slug="saffron-table", name="Saffron Table", floor_code="L3", status="planned"),
    StoreSeed(slug="ember-kitchen", name="Ember Kitchen", floor_code="L3", status="planned"),
    StoreSeed(slug="velvet-crumb", name="Velvet Crumb", floor_code="L3", status="planned"),
    StoreSeed(slug="citrus-and-steam", name="Citrus & Steam", floor_code="L3", status="planned"),
    StoreSeed(slug="stillroom-living", name="Stillroom Living", floor_code="L3", status="planned"),
)

CATEGORY_SEEDS: tuple[CategorySeed, ...] = (
    CategorySeed(slug="electronics", name="Electronics"),
)

# Fictional commercial demonstration data aligned verbatim with frontend/src/products/catalog.ts
# and verified CC0 entries in docs/asset-licenses.md. Development-only __premium-preview/ paths are excluded.
PRODUCT_SEEDS: tuple[CommercialProductSeed, ...] = (
    CommercialProductSeed(
        product_code="ELEC-HP-001",
        name="White Wireless Headphones",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-HP-001-DEFAULT",
        variant_label="Standard",
        price_minor=249900,
        on_hand=12,
        reserved=0,
        asset_key="models/electronics/headphones/white-wireless-headphones.glb",
        licence_ref="ELEC-HP-001",
        alt_text="White Wireless Headphones interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-SP-001",
        name="Smartphone",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-SP-001-DEFAULT",
        variant_label="Standard",
        price_minor=2499900,
        on_hand=8,
        reserved=0,
        asset_key="models/electronics/smartphones/nextech-smartphone-silver.glb",
        licence_ref="ELEC-SP-001",
        alt_text="Smartphone interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-LP-001",
        name="Laptop",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-LP-001-DEFAULT",
        variant_label="Standard",
        price_minor=5999900,
        on_hand=5,
        reserved=0,
        asset_key="models/electronics/laptops/nextech-laptop.glb",
        licence_ref="ELEC-LP-001",
        alt_text="Laptop interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-TAB-001",
        name="Tablet",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-TAB-001-DEFAULT",
        variant_label="Standard",
        price_minor=1999900,
        on_hand=7,
        reserved=0,
        asset_key="models/electronics/tablets/nextech-tablet.glb",
        licence_ref="ELEC-TAB-001",
        alt_text="Tablet interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-SW-001",
        name="Smartwatch",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-SW-001-DEFAULT",
        variant_label="Standard",
        price_minor=499900,
        on_hand=10,
        reserved=0,
        asset_key="models/electronics/smartwatches/nextech-smartwatch.glb",
        licence_ref="ELEC-SW-001",
        alt_text="Smartwatch interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-TV-001",
        name="Television",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-TV-001-DEFAULT",
        variant_label="Standard",
        price_minor=3999900,
        on_hand=3,
        reserved=0,
        asset_key="models/electronics/televisions/nextech-television.glb",
        licence_ref="ELEC-TV-001",
        alt_text="Television interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-EB-001",
        name="Wireless Earbuds",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-EB-001-DEFAULT",
        variant_label="Standard",
        price_minor=349900,
        on_hand=15,
        reserved=0,
        asset_key="models/electronics/earbuds/nextech-wireless-earbuds.glb",
        licence_ref="ELEC-EB-001",
        alt_text="Wireless Earbuds interactive 3D model",
    ),
    CommercialProductSeed(
        product_code="ELEC-MON-001",
        name="Computer Monitor",
        category_slug="electronics",
        store_slug="nextech",
        variant_sku="ELEC-MON-001-DEFAULT",
        variant_label="Standard",
        price_minor=1799900,
        on_hand=6,
        reserved=0,
        asset_key="models/electronics/monitors/nextech-monitor.glb",
        licence_ref="ELEC-MON-001",
        alt_text="Computer Monitor interactive 3D model",
    ),
)
