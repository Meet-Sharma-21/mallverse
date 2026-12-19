import {
  ApiError,
  type CategoryRef,
  type ListProductsOptions,
  type ProductListResponse,
  type ProductSort,
  type ProductSummary,
  type StoreSummary,
} from '../api/index.ts'
import type { ProductDefinition } from '../products/types.ts'
import { CANONICAL_MALL_SLUG, formatMinorCurrency } from './catalogueState.ts'
import { approvedModelMedia, presentDetailStock } from './productPresentation.ts'

export const CATALOGUE_PAGE_SIZE = 24
export const MAX_CATALOGUE_RESULTS = 240
export const CATALOGUE_SEARCH_DEBOUNCE_MS = 300
export const CATALOGUE_MAX_SEARCH_LENGTH = 80

export type CatalogueStockFilter = 'all' | 'in_stock' | 'out_of_stock'

export type SortOption = Readonly<{
  value: ProductSort
  label: string
}>

export const CATALOGUE_SORT_OPTIONS: readonly SortOption[] = [
  { value: 'product_code_asc', label: 'Product code (A–Z)' },
  { value: 'name_asc', label: 'Name (A–Z)' },
  { value: 'price_asc', label: 'Price (Low to High)' },
  { value: 'price_desc', label: 'Price (High to Low)' },
] as const

export type CatalogueQueryParams = Readonly<{
  q: string
  store: string
  category: string
  stockFilter: CatalogueStockFilter
  sort: ProductSort
}>

export const DEFAULT_CATALOGUE_QUERY: CatalogueQueryParams = {
  q: '',
  store: '',
  category: '',
  stockFilter: 'all',
  sort: 'product_code_asc',
}

export type CatalogueBrowseStatus = 'idle' | 'loading' | 'searching' | 'loading_more' | 'ready' | 'error'
export type CatalogueLoadMode = 'initial' | 'search' | 'more'

export type CatalogueBrowseState = Readonly<{
  query: CatalogueQueryParams
  status: CatalogueBrowseStatus
  hasLoadedOnce: boolean
  isStale: boolean
  items: readonly ProductSummary[]
  hasMore: boolean
  nextCursor: string | null
  knownCategories: Readonly<Record<string, CategoryRef>>
  resultLimitReached: boolean
  error: ApiError | null
  paginationError: ApiError | null
  lastUpdatedAt: string | null
}>

export type CardStockDisplay = Readonly<{
  kind: 'in_stock' | 'out_of_stock' | 'stale' | 'unavailable'
  label: string
}>

export type DescriptorMatchResult =
  | Readonly<{ status: 'inspectable'; descriptor: ProductDefinition }>
  | Readonly<{ status: 'unavailable'; reason: string }>

export function normalizeSearchInput(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= CATALOGUE_MAX_SEARCH_LENGTH) return trimmed
  return trimmed.slice(0, CATALOGUE_MAX_SEARCH_LENGTH).trimEnd()
}

export function areCatalogueQueriesEqual(a: CatalogueQueryParams, b: CatalogueQueryParams): boolean {
  return (
    a.q === b.q &&
    a.store === b.store &&
    a.category === b.category &&
    a.stockFilter === b.stockFilter &&
    a.sort === b.sort
  )
}

export function hasActiveCatalogueFilters(query: CatalogueQueryParams): boolean {
  return (
    query.q.length > 0 ||
    query.store.length > 0 ||
    query.category.length > 0 ||
    query.stockFilter !== 'all' ||
    query.sort !== 'product_code_asc'
  )
}

export function isPurchasableStoreSelected(
  storeSlug: string,
  storesBySlug: Readonly<Record<string, StoreSummary>>,
): boolean {
  if (!storeSlug) return true
  const store = storesBySlug[storeSlug]
  if (!store) return true
  return store.status === 'active'
}

export function toListProductsOptions(
  query: CatalogueQueryParams,
  extra?: Readonly<{
    limit?: number
    cursor?: string | null
    signal?: AbortSignal
    skipCache?: boolean
    refreshCache?: boolean
  }>,
): ListProductsOptions {
  const normalizedQ = normalizeSearchInput(query.q)
  const inStock =
    query.stockFilter === 'in_stock'
      ? true
      : query.stockFilter === 'out_of_stock'
        ? false
        : undefined

  return {
    q: normalizedQ || undefined,
    store: query.store.trim() || undefined,
    category: query.category.trim() || undefined,
    inStock,
    sort: query.sort,
    limit: extra?.limit ?? CATALOGUE_PAGE_SIZE,
    // Preserve non-empty opaque cursor tokens verbatim without trimming.
    cursor: extra?.cursor && extra.cursor.length > 0 ? extra.cursor : undefined,
    signal: extra?.signal,
    skipCache: extra?.skipCache,
    refreshCache: extra?.refreshCache,
  }
}

export function makeCatalogueItemKey(item: ProductSummary): string {
  return JSON.stringify([item.store.slug, item.product_code])
}

export function createInitialCatalogueBrowseState(): CatalogueBrowseState {
  return {
    query: DEFAULT_CATALOGUE_QUERY,
    status: 'idle',
    hasLoadedOnce: false,
    isStale: false,
    items: [],
    hasMore: false,
    nextCursor: null,
    knownCategories: {},
    resultLimitReached: false,
    error: null,
    paginationError: null,
    lastUpdatedAt: null,
  }
}

export function beginCatalogueFetch(
  previous: CatalogueBrowseState,
  nextQuery: CatalogueQueryParams,
  mode: CatalogueLoadMode,
): CatalogueBrowseState {
  if (mode === 'more') {
    return {
      ...previous,
      status: 'loading_more',
      paginationError: null,
    }
  }

  const queryChanged = !areCatalogueQueriesEqual(previous.query, nextQuery)
  return {
    ...previous,
    query: nextQuery,
    status: mode === 'search' ? 'searching' : 'loading',
    // Changing query filters always clears stale cursor state and marks retained items stale while loading.
    hasMore: queryChanged ? false : previous.hasMore,
    nextCursor: queryChanged ? null : previous.nextCursor,
    isStale: previous.items.length > 0,
    error: null,
    paginationError: null,
  }
}

export function applyCataloguePageSuccess(
  previous: CatalogueBrowseState,
  response: ProductListResponse,
  mode: CatalogueLoadMode,
  updatedAt: string,
): CatalogueBrowseState {
  const mergedItems: ProductSummary[] = []
  const seenKeys = new Set<string>()

  if (mode === 'more') {
    for (const existing of previous.items) {
      const key = makeCatalogueItemKey(existing)
      if (!seenKeys.has(key)) {
        seenKeys.add(key)
        mergedItems.push(existing)
      }
    }
  }

  for (const nextItem of response.items) {
    const key = makeCatalogueItemKey(nextItem)
    if (!seenKeys.has(key)) {
      seenKeys.add(key)
      mergedItems.push(nextItem)
    }
  }

  const items = mergedItems.slice(0, MAX_CATALOGUE_RESULTS)
  const knownCategories: Record<string, CategoryRef> = Object.create(null)
  for (const item of items) knownCategories[item.category.slug] = item.category
  const resultLimitReached = mergedItems.length > items.length ||
    (items.length === MAX_CATALOGUE_RESULTS && response.pagination.has_more)
  const repeatedCursor = mode === 'more' && response.pagination.next_cursor === previous.nextCursor
  const hasMore = !resultLimitReached && !repeatedCursor && response.pagination.has_more && response.pagination.next_cursor !== null
  return {
    ...previous,
    status: 'ready',
    hasLoadedOnce: true,
    isStale: false,
    items,
    hasMore,
    nextCursor: hasMore ? response.pagination.next_cursor : null,
    knownCategories,
    resultLimitReached,
    error: null,
    paginationError: repeatedCursor ? new ApiError({
      status: 0, code: 'invalid_cursor', title: 'The catalogue returned a repeated page cursor.',
    }) : null,
    lastUpdatedAt: updatedAt,
  }
}

export function applyCataloguePageFailure(
  previous: CatalogueBrowseState,
  error: ApiError,
  mode: CatalogueLoadMode,
): CatalogueBrowseState {
  if (mode === 'more') {
    const invalidCursor = error.code === 'invalid_cursor'
    return {
      ...previous,
      status: 'ready',
      hasMore: invalidCursor ? false : previous.hasMore,
      nextCursor: invalidCursor ? null : previous.nextCursor,
      paginationError: error,
    }
  }

  return {
    ...previous,
    status: 'error',
    isStale: previous.hasLoadedOnce && previous.items.length > 0,
    error,
  }
}

export function formatCatalogueCardStock(item: ProductSummary, isStale: boolean): CardStockDisplay {
  if (isStale) {
    return {
      kind: 'stale',
      label: 'Availability unconfirmed (stale)',
    }
  }
  const stock = presentDetailStock(item.availability, false)
  return stock.kind === 'in_stock'
    ? {
        kind: 'in_stock',
        label: `In stock (${item.availability.available_quantity} available)`,
      }
    : stock
}

export function formatCataloguePrice(item: ProductSummary, isStale: boolean): string | null {
  const formatted = formatMinorCurrency(item.price.amount_minor, item.price.currency)
  if (!formatted) return null
  return isStale ? `${formatted} (stale)` : formatted
}

export function resolveInspectableDescriptor(
  item: ProductSummary,
  descriptors: readonly ProductDefinition[],
  mallSlug = CANONICAL_MALL_SLUG,
  approvedDescriptors = descriptors,
): DescriptorMatchResult {
  if (mallSlug !== CANONICAL_MALL_SLUG) {
    return { status: 'unavailable', reason: '3D preview unavailable for this mall.' }
  }

  const descriptor = descriptors.find(
    candidate => candidate.id === item.product_code && candidate.storeId === item.store.slug,
  )
  if (!descriptor) {
    return { status: 'unavailable', reason: '3D preview unavailable' }
  }

  const approved = descriptor.localPreview
    ? approvedDescriptors.find(candidate => candidate.id === descriptor.id && candidate.storeId === descriptor.storeId)
    : descriptor
  if (item.primary_media && !approvedModelMedia([item.primary_media], approved)) {
    return { status: 'unavailable', reason: '3D preview unavailable (unverified asset reference)' }
  }

  return { status: 'inspectable', descriptor }
}
