"""Read-only SQLAlchemy queries, filter normalization, and bound keyset cursor helpers."""

import base64
import binascii
from dataclasses import dataclass
import json
import re
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import and_, case, func, or_, select, tuple_
from sqlalchemy.orm import Session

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
from app.catalogue.schemas import (
    Availability,
    CategoryRef,
    FloorListResponse,
    FloorSummary,
    MallListResponse,
    MallSummary,
    MediaAsset,
    PaginationMeta,
    Price,
    ProductDetailResponse,
    ProductDetailStoreRef,
    ProductListResponse,
    ProductSort,
    ProductStoreRef,
    ProductSummary,
    StoreFloorRef,
    StoreListResponse,
    StoreSummary,
    VariantListResponse,
    VariantSummary,
)
from app.errors import ProblemError

CURSOR_VERSION = 1
DEFAULT_PAGE_LIMIT = 24
MAX_PAGE_LIMIT = 100
MAX_CURSOR_LENGTH = 512
MAX_SEARCH_LENGTH = 80
MAX_KEYSET_PRICE = 9_007_199_254_740_991
PREVIEW_ASSET_PREFIX = "__premium-preview/"
CURSOR_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]+$")


class ProductCursorPayload(BaseModel):
    """Unsigned, schema-validated keyset cursor bound to scope, filters, and sort order.

    Base64url encoding makes the cursor URL-safe and opaque to clients; it is not
    cryptographic signing or tamper-protection because only public catalogue query state
    is encoded and SQL authorization always enforces public visibility independently.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    v: Literal[1] = CURSOR_VERSION
    mall: str = Field(min_length=1, max_length=100)
    q: str | None = Field(default=None, max_length=MAX_SEARCH_LENGTH)
    category: str | None = Field(default=None, max_length=100)
    store: str | None = Field(default=None, max_length=100)
    in_stock: bool | None = None
    sort: ProductSort
    k: list[str | int] = Field(min_length=2, max_length=3)


@dataclass(frozen=True, slots=True)
class ProductListFilters:
    q: str | None = None
    category: str | None = None
    store: str | None = None
    in_stock: bool | None = None
    sort: ProductSort = "product_code_asc"
    limit: int = DEFAULT_PAGE_LIMIT
    cursor: str | None = None


def escape_like(value: str) -> str:
    """Escape LIKE/ILIKE wildcard characters so user input searches literally."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def normalize_search_query(raw: str | None) -> str | None:
    if raw is None:
        return None
    normalized = raw.strip()
    if not normalized or len(normalized) > MAX_SEARCH_LENGTH:
        raise ProblemError(422, "invalid_request", "Search query must be 1 to 80 non-space characters.")
    return normalized


def encode_product_cursor(payload: ProductCursorPayload) -> str:
    raw = json.dumps(payload.model_dump(mode="json"), separators=(",", ":"), sort_keys=True).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _reject_json_nonfinite(constant: str) -> None:
    raise ValueError(f"Unsupported JSON constant: {constant}")


def _is_plain_str(value: object, max_len: int) -> bool:
    return isinstance(value, str) and 1 <= len(value) <= max_len


def _is_valid_price_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_KEYSET_PRICE


def decode_product_cursor(
    token: str,
    *,
    expected_mall: str,
    expected_q: str | None,
    expected_category: str | None,
    expected_store: str | None,
    expected_in_stock: bool | None,
    expected_sort: ProductSort,
) -> tuple[str | int, ...]:
    if not token or len(token) > MAX_CURSOR_LENGTH or not CURSOR_TOKEN_RE.fullmatch(token):
        raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.")
    if len(token) % 4 == 1:
        raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.")

    padded = token + ("=" * ((-len(token)) % 4))
    try:
        decoded_bytes = base64.urlsafe_b64decode(padded.encode("ascii"))
        # Reject non-canonical base64 padding bits that do not re-encode identically.
        if base64.urlsafe_b64encode(decoded_bytes).decode("ascii").rstrip("=") != token:
            raise ValueError("Non-canonical cursor token")
        raw_obj = json.loads(decoded_bytes.decode("utf-8"), parse_constant=_reject_json_nonfinite)
        if not isinstance(raw_obj, dict):
            raise ValueError("Cursor JSON must be an object")
        payload = ProductCursorPayload.model_validate(raw_obj)
    except (binascii.Error, UnicodeDecodeError, json.JSONDecodeError, ValidationError, ValueError):
        raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.") from None

    expected_scope = (
        CURSOR_VERSION,
        expected_mall,
        expected_q,
        expected_category,
        expected_store,
        expected_in_stock,
        expected_sort,
    )
    actual_scope = (
        payload.v,
        payload.mall,
        payload.q,
        payload.category,
        payload.store,
        payload.in_stock,
        payload.sort,
    )
    if actual_scope != expected_scope:
        raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.")

    k = payload.k
    if expected_sort == "product_code_asc":
        if len(k) != 2 or not (_is_plain_str(k[0], 64) and _is_plain_str(k[1], 100)):
            raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.")
        return (k[0], k[1])

    if expected_sort == "name_asc":
        if len(k) != 3 or not (_is_plain_str(k[0], 200) and _is_plain_str(k[1], 100) and _is_plain_str(k[2], 64)):
            raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.")
        return (k[0], k[1], k[2])

    # price_asc / price_desc
    if len(k) != 3 or not (_is_valid_price_int(k[0]) and _is_plain_str(k[1], 100) and _is_plain_str(k[2], 64)):
        raise ProblemError(422, "invalid_cursor", "Invalid or incompatible pagination cursor.")
    return (k[0], k[1], k[2])


def _get_active_mall(session: Session, mall_slug: str) -> Mall:
    mall = session.scalars(
        select(Mall).where(Mall.slug == mall_slug, Mall.status == "active"),
    ).one_or_none()
    if mall is None:
        raise ProblemError(404, "mall_not_found", "Mall not found.")
    return mall


def _published_media_filter(mall_id: UUID, product_id: UUID):
    return and_(
        ProductMedia.mall_id == mall_id,
        ProductMedia.product_id == product_id,
        ProductMedia.publication_status == "published",
        ProductMedia.licence_ref.is_not(None),
        ~ProductMedia.asset_key.startswith(PREVIEW_ASSET_PREFIX),
    )


def _to_media_schema(row: ProductMedia) -> MediaAsset:
    if row.licence_ref is None:
        raise ValueError("Published commercial media requires a non-null licence_ref.")
    return MediaAsset(
        kind=row.kind,  # type: ignore[arg-type]
        asset_key=row.asset_key,
        licence_ref=row.licence_ref,
        alt_text=row.alt_text,
        sort_order=row.sort_order,
    )


def list_malls(session: Session) -> MallListResponse:
    rows = session.scalars(
        select(Mall).where(Mall.status == "active").order_by(Mall.slug.asc()),
    ).all()
    return MallListResponse(
        items=[
            MallSummary(
                slug=row.slug,
                name=row.name,
                status="active",
                currency=row.currency,
                timezone=row.timezone,
            )
            for row in rows
        ],
    )


def list_floors(session: Session, mall_slug: str) -> FloorListResponse:
    mall = _get_active_mall(session, mall_slug)
    stmt = (
        select(
            Floor.code,
            Floor.ordinal,
            Floor.name,
            func.count(case((Store.status == "active", 1))).label("active_store_count"),
            func.count(case((Store.status == "planned", 1))).label("planned_store_count"),
        )
        .select_from(Floor)
        .outerjoin(
            Store,
            and_(
                Store.mall_id == mall.id,
                Store.floor_id == Floor.id,
                Store.status.in_(("active", "planned")),
            ),
        )
        .where(Floor.mall_id == mall.id)
        .group_by(Floor.id)
        .order_by(Floor.ordinal.asc(), Floor.code.asc())
    )
    rows = session.execute(stmt).all()
    return FloorListResponse(
        mall_slug=mall.slug,
        items=[
            FloorSummary(
                code=row.code,
                ordinal=row.ordinal,
                name=row.name,
                active_store_count=int(row.active_store_count),
                planned_store_count=int(row.planned_store_count),
            )
            for row in rows
        ],
    )


def list_stores(
    session: Session,
    mall_slug: str,
    *,
    floor_code: str | None = None,
    status: str | None = None,
) -> StoreListResponse:
    mall = _get_active_mall(session, mall_slug)

    offer_counts = (
        select(
            StoreListing.store_id.label("store_id"),
            func.count(func.distinct(Product.id)).label("product_count"),
        )
        .select_from(StoreListing)
        .join(Store, and_(Store.mall_id == mall.id, Store.id == StoreListing.store_id))
        .join(ProductVariant, and_(ProductVariant.mall_id == mall.id, ProductVariant.id == StoreListing.variant_id))
        .join(Product, and_(Product.mall_id == mall.id, Product.id == ProductVariant.product_id))
        .join(Inventory, and_(Inventory.mall_id == mall.id, Inventory.listing_id == StoreListing.id))
        .where(
            StoreListing.mall_id == mall.id,
            Store.status == "active",
            StoreListing.status == "published",
            StoreListing.currency == mall.currency,
            ProductVariant.status == "published",
            Product.status == "published",
        )
        .group_by(StoreListing.store_id)
        .cte("active_store_offer_counts")
    )

    conditions = [
        Store.mall_id == mall.id,
        Store.status.in_(("active", "planned")),
    ]
    if floor_code is not None:
        conditions.append(Floor.code == floor_code)
    if status is not None:
        conditions.append(Store.status == status)

    stmt = (
        select(
            Store.slug,
            Store.name,
            Store.status,
            Floor.code.label("floor_code"),
            Floor.ordinal.label("floor_ordinal"),
            Floor.name.label("floor_name"),
            func.coalesce(offer_counts.c.product_count, 0).label("published_product_count"),
        )
        .select_from(Store)
        .join(Floor, and_(Floor.mall_id == mall.id, Floor.id == Store.floor_id))
        .outerjoin(offer_counts, offer_counts.c.store_id == Store.id)
        .where(*conditions)
        .order_by(Floor.ordinal.asc(), Store.slug.asc())
    )
    rows = session.execute(stmt).all()
    return StoreListResponse(
        mall_slug=mall.slug,
        items=[
            StoreSummary(
                slug=row.slug,
                name=row.name,
                status=row.status,  # type: ignore[arg-type]
                floor=StoreFloorRef(
                    code=row.floor_code,
                    ordinal=row.floor_ordinal,
                    name=row.floor_name,
                ),
                published_product_count=int(row.published_product_count),
            )
            for row in rows
        ],
    )


def list_products(
    session: Session,
    mall_slug: str,
    filters: ProductListFilters,
) -> ProductListResponse:
    mall = _get_active_mall(session, mall_slug)
    normalized_q = normalize_search_query(filters.q)
    cursor_key: tuple[str | int, ...] | None = None
    if filters.cursor is not None:
        cursor_key = decode_product_cursor(
            filters.cursor,
            expected_mall=mall.slug,
            expected_q=normalized_q,
            expected_category=filters.category,
            expected_store=filters.store,
            expected_in_stock=filters.in_stock,
            expected_sort=filters.sort,
        )

    base_conditions = [
        StoreListing.mall_id == mall.id,
        StoreListing.status == "published",
        StoreListing.currency == mall.currency,
        Store.status == "active",
        Product.status == "published",
        ProductVariant.status == "published",
    ]
    if filters.category is not None:
        base_conditions.append(Category.slug == filters.category)
    if filters.store is not None:
        base_conditions.append(Store.slug == filters.store)
    if normalized_q is not None:
        pattern = f"%{escape_like(normalized_q)}%"
        base_conditions.append(
            or_(
                Product.name.ilike(pattern, escape="\\"),
                Product.product_code.ilike(pattern, escape="\\"),
                and_(Product.description.is_not(None), Product.description.ilike(pattern, escape="\\")),
            ),
        )

    available_expr = func.greatest(Inventory.on_hand - Inventory.reserved, 0)
    ranked_offers = (
        select(
            Product.id.label("product_id"),
            ProductVariant.id.label("variant_id"),
            StoreListing.id.label("listing_id"),
            Product.product_code.label("product_code"),
            Product.name.label("product_name"),
            Product.description.label("description"),
            Category.slug.label("category_slug"),
            Category.name.label("category_name"),
            Store.slug.label("store_slug"),
            Store.name.label("store_name"),
            Floor.code.label("floor_code"),
            StoreListing.price_minor.label("price_minor"),
            StoreListing.currency.label("currency"),
            ProductVariant.sku.label("default_variant_sku"),
            func.row_number()
            .over(
                partition_by=(Store.id, Product.id),
                order_by=(StoreListing.price_minor.asc(), ProductVariant.sku.asc(), StoreListing.id.asc()),
            )
            .label("rn"),
            func.sum(available_expr)
            .over(partition_by=(Store.id, Product.id))
            .label("available_quantity"),
            func.count()
            .over(partition_by=(Store.id, Product.id))
            .label("variant_count"),
        )
        .select_from(StoreListing)
        .join(Inventory, and_(Inventory.mall_id == mall.id, Inventory.listing_id == StoreListing.id))
        .join(ProductVariant, and_(ProductVariant.mall_id == mall.id, ProductVariant.id == StoreListing.variant_id))
        .join(Product, and_(Product.mall_id == mall.id, Product.id == ProductVariant.product_id))
        .join(Category, and_(Category.mall_id == mall.id, Category.id == Product.category_id))
        .join(Store, and_(Store.mall_id == mall.id, Store.id == StoreListing.store_id))
        .join(Floor, and_(Floor.mall_id == mall.id, Floor.id == Store.floor_id))
        .where(*base_conditions)
        .cte("ranked_store_product_offers")
    )

    page_conditions = [ranked_offers.c.rn == 1]
    if filters.in_stock is True:
        page_conditions.append(ranked_offers.c.available_quantity > 0)
    elif filters.in_stock is False:
        page_conditions.append(ranked_offers.c.available_quantity == 0)

    if cursor_key is not None:
        if filters.sort == "product_code_asc":
            page_conditions.append(
                tuple_(ranked_offers.c.product_code, ranked_offers.c.store_slug)
                > tuple_(cursor_key[0], cursor_key[1]),
            )
        elif filters.sort == "name_asc":
            page_conditions.append(
                tuple_(ranked_offers.c.product_name, ranked_offers.c.store_slug, ranked_offers.c.product_code)
                > tuple_(cursor_key[0], cursor_key[1], cursor_key[2]),
            )
        elif filters.sort == "price_asc":
            page_conditions.append(
                tuple_(ranked_offers.c.price_minor, ranked_offers.c.store_slug, ranked_offers.c.product_code)
                > tuple_(cursor_key[0], cursor_key[1], cursor_key[2]),
            )
        else:
            page_conditions.append(
                or_(
                    ranked_offers.c.price_minor < cursor_key[0],
                    and_(
                        ranked_offers.c.price_minor == cursor_key[0],
                        tuple_(ranked_offers.c.store_slug, ranked_offers.c.product_code)
                        > tuple_(cursor_key[1], cursor_key[2]),
                    ),
                ),
            )

    if filters.sort == "product_code_asc":
        order_clauses = (ranked_offers.c.product_code.asc(), ranked_offers.c.store_slug.asc())
    elif filters.sort == "name_asc":
        order_clauses = (
            ranked_offers.c.product_name.asc(),
            ranked_offers.c.store_slug.asc(),
            ranked_offers.c.product_code.asc(),
        )
    elif filters.sort == "price_asc":
        order_clauses = (
            ranked_offers.c.price_minor.asc(),
            ranked_offers.c.store_slug.asc(),
            ranked_offers.c.product_code.asc(),
        )
    else:
        order_clauses = (
            ranked_offers.c.price_minor.desc(),
            ranked_offers.c.store_slug.asc(),
            ranked_offers.c.product_code.asc(),
        )

    stmt = (
        select(ranked_offers)
        .where(*page_conditions)
        .order_by(*order_clauses)
        .limit(filters.limit + 1)
    )
    rows = session.execute(stmt).all()
    has_more = len(rows) > filters.limit
    page_rows = rows[: filters.limit]

    media_by_offer: dict[tuple[UUID, UUID], MediaAsset] = {}
    if page_rows:
        product_ids = list({row.product_id for row in page_rows})
        variant_ids = list({row.variant_id for row in page_rows})
        media_rows = session.scalars(
            select(ProductMedia)
            .where(
                ProductMedia.mall_id == mall.id,
                ProductMedia.product_id.in_(product_ids),
                ProductMedia.publication_status == "published",
                ProductMedia.licence_ref.is_not(None),
                ~ProductMedia.asset_key.startswith(PREVIEW_ASSET_PREFIX),
                or_(ProductMedia.variant_id.is_(None), ProductMedia.variant_id.in_(variant_ids)),
            )
            .order_by(ProductMedia.sort_order.asc(), ProductMedia.id.asc()),
        ).all()

        for offer in page_rows:
            candidates = [
                m
                for m in media_rows
                if m.product_id == offer.product_id and (m.variant_id is None or m.variant_id == offer.variant_id)
            ]
            if candidates:
                candidates.sort(
                    key=lambda m: (m.sort_order, 0 if m.variant_id == offer.variant_id else 1, str(m.id)),
                )
                media_by_offer[(offer.product_id, offer.variant_id)] = _to_media_schema(candidates[0])

    next_cursor: str | None = None
    if has_more and page_rows:
        last = page_rows[-1]
        if filters.sort == "product_code_asc":
            keyset: list[str | int] = [last.product_code, last.store_slug]
        elif filters.sort == "name_asc":
            keyset = [last.product_name, last.store_slug, last.product_code]
        else:
            keyset = [int(last.price_minor), last.store_slug, last.product_code]
        next_cursor = encode_product_cursor(
            ProductCursorPayload(
                mall=mall.slug,
                q=normalized_q,
                category=filters.category,
                store=filters.store,
                in_stock=filters.in_stock,
                sort=filters.sort,
                k=keyset,
            ),
        )

    items = [
        ProductSummary(
            listing_id=row.listing_id,
            product_code=row.product_code,
            name=row.product_name,
            description=row.description,
            category=CategoryRef(slug=row.category_slug, name=row.category_name),
            store=ProductStoreRef(slug=row.store_slug, name=row.store_name, floor_code=row.floor_code),
            price=Price(amount_minor=int(row.price_minor), currency=row.currency),
            availability=Availability(
                in_stock=int(row.available_quantity) > 0,
                available_quantity=int(row.available_quantity),
            ),
            variant_count=int(row.variant_count),
            default_variant_sku=row.default_variant_sku,
            primary_media=media_by_offer.get((row.product_id, row.variant_id)),
        )
        for row in page_rows
    ]
    return ProductListResponse(
        mall_slug=mall.slug,
        items=items,
        pagination=PaginationMeta(limit=filters.limit, has_more=has_more, next_cursor=next_cursor),
    )


def _fetch_store_product_context(
    session: Session,
    mall_slug: str,
    store_slug: str,
    product_code: str,
):
    mall = _get_active_mall(session, mall_slug)

    store_row = session.execute(
        select(
            Store.id.label("store_id"),
            Store.slug.label("store_slug"),
            Store.name.label("store_name"),
            Floor.code.label("floor_code"),
            Floor.name.label("floor_name"),
        )
        .select_from(Store)
        .join(Floor, and_(Floor.mall_id == mall.id, Floor.id == Store.floor_id))
        .where(
            Store.mall_id == mall.id,
            Store.slug == store_slug,
            Store.status == "active",
        ),
    ).one_or_none()
    if store_row is None:
        raise ProblemError(404, "store_not_found", "Store not found.")

    product_row = session.execute(
        select(
            Product.id.label("product_id"),
            Product.product_code.label("product_code"),
            Product.name.label("product_name"),
            Product.description.label("description"),
            Category.slug.label("category_slug"),
            Category.name.label("category_name"),
        )
        .select_from(Product)
        .join(Category, and_(Category.mall_id == mall.id, Category.id == Product.category_id))
        .where(
            Product.mall_id == mall.id,
            Product.product_code == product_code,
            Product.status == "published",
        ),
    ).one_or_none()
    if product_row is None:
        raise ProblemError(404, "product_not_found", "Product not found.")

    offer_rows = session.execute(
        select(
            ProductVariant.id.label("variant_id"),
            ProductVariant.sku.label("sku"),
            ProductVariant.label.label("label"),
            ProductVariant.attributes.label("attributes"),
            StoreListing.id.label("listing_id"),
            StoreListing.price_minor.label("price_minor"),
            StoreListing.currency.label("currency"),
            func.greatest(Inventory.on_hand - Inventory.reserved, 0).label("available_quantity"),
        )
        .select_from(StoreListing)
        .join(Inventory, and_(Inventory.mall_id == mall.id, Inventory.listing_id == StoreListing.id))
        .join(ProductVariant, and_(ProductVariant.mall_id == mall.id, ProductVariant.id == StoreListing.variant_id))
        .where(
            StoreListing.mall_id == mall.id,
            StoreListing.store_id == store_row.store_id,
            StoreListing.status == "published",
            StoreListing.currency == mall.currency,
            ProductVariant.product_id == product_row.product_id,
            ProductVariant.status == "published",
        )
        .order_by(ProductVariant.sku.asc()),
    ).all()
    if not offer_rows:
        raise ProblemError(404, "product_not_found", "Product not found.")

    sellable_variant_ids = [row.variant_id for row in offer_rows]
    media_rows = session.scalars(
        select(ProductMedia)
        .where(
            _published_media_filter(mall.id, product_row.product_id),
            or_(ProductMedia.variant_id.is_(None), ProductMedia.variant_id.in_(sellable_variant_ids)),
        )
        .order_by(ProductMedia.sort_order.asc(), ProductMedia.id.asc()),
    ).all()

    variant_schemas: list[VariantSummary] = []
    for offer in offer_rows:
        avail_qty = int(offer.available_quantity)
        scoped_media = [
            _to_media_schema(m)
            for m in media_rows
            if m.variant_id is None or m.variant_id == offer.variant_id
        ]
        variant_schemas.append(
            VariantSummary(
                listing_id=offer.listing_id,
                sku=offer.sku,
                label=offer.label,
                attributes=dict(offer.attributes),
                price=Price(amount_minor=int(offer.price_minor), currency=offer.currency),
                availability=Availability(in_stock=avail_qty > 0, available_quantity=avail_qty),
                media=scoped_media,
            ),
        )

    return mall, store_row, product_row, offer_rows, media_rows, variant_schemas


def get_product_detail(
    session: Session,
    mall_slug: str,
    store_slug: str,
    product_code: str,
) -> ProductDetailResponse:
    mall, store_row, product_row, offer_rows, media_rows, variant_schemas = _fetch_store_product_context(
        session, mall_slug, store_slug, product_code,
    )
    lowest_offer = min(offer_rows, key=lambda r: (int(r.price_minor), r.sku))
    total_available = sum(int(r.available_quantity) for r in offer_rows)

    return ProductDetailResponse(
        mall_slug=mall.slug,
        store=ProductDetailStoreRef(
            slug=store_row.store_slug,
            name=store_row.store_name,
            floor_code=store_row.floor_code,
            floor_name=store_row.floor_name,
        ),
        category=CategoryRef(slug=product_row.category_slug, name=product_row.category_name),
        product_code=product_row.product_code,
        name=product_row.product_name,
        description=product_row.description,
        price=Price(amount_minor=int(lowest_offer.price_minor), currency=lowest_offer.currency),
        availability=Availability(in_stock=total_available > 0, available_quantity=total_available),
        media=[_to_media_schema(m) for m in media_rows],
        variants=variant_schemas,
    )


def list_product_variants(
    session: Session,
    mall_slug: str,
    store_slug: str,
    product_code: str,
) -> VariantListResponse:
    mall, store_row, product_row, _offer_rows, _media_rows, variant_schemas = _fetch_store_product_context(
        session, mall_slug, store_slug, product_code,
    )
    return VariantListResponse(
        mall_slug=mall.slug,
        store_slug=store_row.store_slug,
        product_code=product_row.product_code,
        items=variant_schemas,
    )
