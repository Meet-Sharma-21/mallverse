"""Read-only REST endpoints exposing the seeded MallVerse demonstration catalogue."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query
from sqlalchemy.orm import Session

from app.catalogue import queries
from app.catalogue.queries import DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, MAX_CURSOR_LENGTH, MAX_SEARCH_LENGTH, ProductListFilters
from app.catalogue.schemas import (
    DEMO_CATALOGUE_NOTICE,
    DirectoryStoreStatusFilter,
    FloorListResponse,
    MallListResponse,
    ProductDetailResponse,
    ProductListResponse,
    ProductSort,
    StoreListResponse,
    VariantListResponse,
)
from app.db import get_db_session
from app.errors import Problem

SLUG_PATTERN = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
CODE_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
FLOOR_PATTERN = r"^[A-Za-z0-9_-]{1,32}$"

MallPath = Annotated[
    str,
    Path(min_length=1, max_length=100, pattern=SLUG_PATTERN, description="Public mall slug identifier."),
]
StorePath = Annotated[
    str,
    Path(min_length=1, max_length=100, pattern=SLUG_PATTERN, description="Public store slug identifier."),
]
ProductCodePath = Annotated[
    str,
    Path(min_length=1, max_length=64, pattern=CODE_PATTERN, description="Commercial product code (e.g. ELEC-HP-001)."),
]

_PROBLEM_SCHEMA = Problem.model_json_schema()
_COMMON_ERROR_RESPONSES: dict[int | str, dict[str, object]] = {
    404: {
        "description": "Requested mall, active store, or published product was not found.",
        "content": {"application/problem+json": {"schema": _PROBLEM_SCHEMA}},
    },
    422: {
        "description": "Invalid path/query parameter or incompatible pagination cursor.",
        "content": {"application/problem+json": {"schema": _PROBLEM_SCHEMA}},
    },
    503: {
        "description": "Catalogue database unavailable.",
        "content": {"application/problem+json": {"schema": _PROBLEM_SCHEMA}},
    },
}

router = APIRouter(tags=["catalogue"])


@router.get(
    "/malls",
    response_model=MallListResponse,
    summary="List active malls",
    description=f"List active public malls. {DEMO_CATALOGUE_NOTICE}",
    responses={503: _COMMON_ERROR_RESPONSES[503]},
)
def get_malls(session: Annotated[Session, Depends(get_db_session)]) -> MallListResponse:
    return queries.list_malls(session)


@router.get(
    "/malls/{mall}/floors",
    response_model=FloorListResponse,
    summary="List mall floors",
    description=f"List ordered floors for an active mall with store counts. {DEMO_CATALOGUE_NOTICE}",
    responses=_COMMON_ERROR_RESPONSES,
)
def get_mall_floors(
    mall: MallPath,
    session: Annotated[Session, Depends(get_db_session)],
) -> FloorListResponse:
    return queries.list_floors(session, mall)


@router.get(
    "/malls/{mall}/stores",
    response_model=StoreListResponse,
    summary="List mall directory stores",
    description=(
        "List active and planned directory stores for an active mall. Only active stores "
        f"expose published commercial offers. {DEMO_CATALOGUE_NOTICE}"
    ),
    responses=_COMMON_ERROR_RESPONSES,
)
def get_mall_stores(
    mall: MallPath,
    session: Annotated[Session, Depends(get_db_session)],
    floor: Annotated[
        str | None,
        Query(min_length=1, max_length=32, pattern=FLOOR_PATTERN, description="Filter by floor code (e.g. G, L1)."),
    ] = None,
    status: Annotated[
        DirectoryStoreStatusFilter | None,
        Query(description="Filter directory stores by 'active' or 'planned' status."),
    ] = None,
) -> StoreListResponse:
    return queries.list_stores(session, mall, floor_code=floor, status=status)


@router.get(
    "/malls/{mall}/products",
    response_model=ProductListResponse,
    summary="List published commercial products",
    description=(
        "Search, filter, and paginate published commercial products offered by active stores "
        f"inside an active mall using cursor keyset pagination. {DEMO_CATALOGUE_NOTICE}"
    ),
    responses=_COMMON_ERROR_RESPONSES,
)
def get_mall_products(
    mall: MallPath,
    session: Annotated[Session, Depends(get_db_session)],
    q: Annotated[
        str | None,
        Query(min_length=1, max_length=MAX_SEARCH_LENGTH, description="Case-insensitive substring search."),
    ] = None,
    category: Annotated[
        str | None,
        Query(min_length=1, max_length=100, pattern=SLUG_PATTERN, description="Filter by category slug."),
    ] = None,
    store: Annotated[
        str | None,
        Query(min_length=1, max_length=100, pattern=SLUG_PATTERN, description="Filter by active store slug."),
    ] = None,
    in_stock: Annotated[
        bool | None,
        Query(description="Filter by derived database stock availability (`on_hand - reserved > 0`)."),
    ] = None,
    sort: Annotated[
        ProductSort,
        Query(description="Deterministic ordering (`product_code_asc`, `name_asc`, `price_asc`, `price_desc`)."),
    ] = "product_code_asc",
    limit: Annotated[
        int,
        Query(ge=1, le=MAX_PAGE_LIMIT, description="Maximum items per page (default 24, max 100)."),
    ] = DEFAULT_PAGE_LIMIT,
    cursor: Annotated[
        str | None,
        Query(min_length=1, max_length=MAX_CURSOR_LENGTH, description="Opaque scope-bound keyset pagination cursor."),
    ] = None,
) -> ProductListResponse:
    return queries.list_products(
        session,
        mall,
        ProductListFilters(
            q=q,
            category=category,
            store=store,
            in_stock=in_stock,
            sort=sort,
            limit=limit,
            cursor=cursor,
        ),
    )


@router.get(
    "/malls/{mall}/stores/{store}/products/{product_code}",
    response_model=ProductDetailResponse,
    summary="Get published store product detail",
    description=(
        "Return a published product offered by an active store, including sellable variants, "
        f"listing_id UUIDs, derived availability, and licensed commercial media. {DEMO_CATALOGUE_NOTICE}"
    ),
    responses=_COMMON_ERROR_RESPONSES,
)
def get_store_product_detail(
    mall: MallPath,
    store: StorePath,
    product_code: ProductCodePath,
    session: Annotated[Session, Depends(get_db_session)],
) -> ProductDetailResponse:
    return queries.get_product_detail(session, mall, store, product_code)


@router.get(
    "/malls/{mall}/stores/{store}/products/{product_code}/variants",
    response_model=VariantListResponse,
    summary="List sellable product variants for an active store",
    description=(
        "Return published variants, store listing UUIDs, INR pricing, derived availability, and "
        f"variant-scoped licensed media for a store offering. {DEMO_CATALOGUE_NOTICE}"
    ),
    responses=_COMMON_ERROR_RESPONSES,
)
def get_store_product_variants(
    mall: MallPath,
    store: StorePath,
    product_code: ProductCodePath,
    session: Annotated[Session, Depends(get_db_session)],
) -> VariantListResponse:
    return queries.list_product_variants(session, mall, store, product_code)
