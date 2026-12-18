"""Typed Pydantic schemas for read-only MallVerse demonstration catalogue endpoints."""

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

DEMO_CATALOGUE_NOTICE = (
    "Demonstration commercial catalogue only. Prices in INR minor units and stock "
    "availability figures are curated fictional values, not live merchant feeds."
)

ProductSort = Literal["product_code_asc", "name_asc", "price_asc", "price_desc"]
DirectoryStoreStatusFilter = Literal["active", "planned"]


class _ReadSchema(BaseModel):
    model_config = ConfigDict(frozen=True)


class MallSummary(_ReadSchema):
    slug: str
    name: str
    status: Literal["active"]
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    timezone: str


class MallListResponse(_ReadSchema):
    items: list[MallSummary]


class FloorSummary(_ReadSchema):
    code: str
    ordinal: int
    name: str
    active_store_count: int = Field(ge=0)
    planned_store_count: int = Field(ge=0)


class FloorListResponse(_ReadSchema):
    mall_slug: str
    items: list[FloorSummary]


class StoreFloorRef(_ReadSchema):
    code: str
    ordinal: int
    name: str


class StoreSummary(_ReadSchema):
    slug: str
    name: str
    status: Literal["active", "planned"]
    floor: StoreFloorRef
    published_product_count: int = Field(
        ge=0,
        description="Count of distinct published products currently offered in this active store.",
    )


class StoreListResponse(_ReadSchema):
    mall_slug: str
    items: list[StoreSummary]


class Price(_ReadSchema):
    amount_minor: int = Field(
        ge=0,
        description="Demonstration price in integer minor currency units (e.g. paise for INR).",
    )
    currency: str = Field(pattern=r"^[A-Z]{3}$")


class Availability(_ReadSchema):
    in_stock: bool
    available_quantity: int = Field(
        ge=0,
        description="Sellable quantity derived from demonstration database inventory (on_hand - reserved).",
    )


class MediaAsset(_ReadSchema):
    kind: Literal["image", "model_3d", "video"]
    asset_key: str
    licence_ref: str
    alt_text: str | None = None
    sort_order: int = Field(ge=0)


class VariantSummary(_ReadSchema):
    listing_id: UUID = Field(description="Stable store listing UUID for the sellable commercial offer.")
    sku: str
    label: str
    attributes: dict[str, Any]
    price: Price
    availability: Availability
    media: list[MediaAsset]


class ProductStoreRef(_ReadSchema):
    slug: str
    name: str
    floor_code: str


class CategoryRef(_ReadSchema):
    slug: str
    name: str


class ProductSummary(_ReadSchema):
    listing_id: UUID = Field(description="Stable store listing UUID for the representative sellable offer.")
    product_code: str
    name: str
    description: str | None = None
    category: CategoryRef
    store: ProductStoreRef
    price: Price
    availability: Availability
    variant_count: int = Field(ge=1)
    default_variant_sku: str
    primary_media: MediaAsset | None = None


class PaginationMeta(_ReadSchema):
    limit: int = Field(ge=1, le=100)
    has_more: bool
    next_cursor: str | None = Field(
        default=None,
        description=(
            "Opaque, unsigned base64url pagination token bound to cursor version, mall scope, "
            "normalized active filters, sort order, and keyset position."
        ),
    )


class ProductListResponse(_ReadSchema):
    mall_slug: str
    items: list[ProductSummary]
    pagination: PaginationMeta


class ProductDetailStoreRef(_ReadSchema):
    slug: str
    name: str
    floor_code: str
    floor_name: str


class ProductDetailResponse(_ReadSchema):
    mall_slug: str
    store: ProductDetailStoreRef
    category: CategoryRef
    product_code: str
    name: str
    description: str | None = None
    price: Price
    availability: Availability
    media: list[MediaAsset]
    variants: list[VariantSummary]


class VariantListResponse(_ReadSchema):
    mall_slug: str
    store_slug: str
    product_code: str
    items: list[VariantSummary]
