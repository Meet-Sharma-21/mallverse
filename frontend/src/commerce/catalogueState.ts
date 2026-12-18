import {
  type ApiError,
  type Availability,
  type CategoryRef,
  type CurrencyCode,
  type FloorSummary,
  type MallSummary,
  type MediaSummary,
  type Price,
  type ProductStoreRef,
  type ProductSummary,
  type StoreStatus,
  type StoreSummary,
  resolveAssetUrl,
} from '../api/index.ts'
import type { ProductDefinition } from '../products/types.ts'

export const CANONICAL_MALL_SLUG = 'mallverse'
export const CANONICAL_STORE_SLUG = 'nextech'
const MAX_PRODUCT_PAGES = 10
const PRODUCT_PAGE_SIZE = 24

export type CommerceStatus = 'idle' | 'loading' | 'ready' | 'error'

export type CommercialProductRecord = Readonly<{
  mallSlug: string
  storeSlug: string
  productCode: string
  listingId: string
  name: string
  category: CategoryRef
  store: ProductStoreRef
  price: Price
  availability: Availability
  variantCount: number
  defaultVariantSku: string
  primaryMedia: MediaSummary | null
  assetMismatchWarning: string | null
}>

export type CommerceState = Readonly<{
  mallSlug: string
  status: CommerceStatus
  hasLoadedOnce: boolean
  isStale: boolean
  mall: MallSummary | null
  floors: readonly FloorSummary[]
  storesBySlug: Readonly<Record<string, StoreSummary>>
  storeOrder: readonly string[]
  productsByKey: Readonly<Record<string, CommercialProductRecord>>
  unmappedProducts: readonly string[]
  assetMismatches: readonly string[]
  error: ApiError | null
  lastUpdatedAt: string | null
}>

export type StockPresentationKind = 'in_stock' | 'out_of_stock' | 'stale' | 'unavailable'

export type ProductCommerceView = Readonly<{
  productCode: string
  name: string | null
  listingId: string | null
  defaultVariantSku: string | null
  variantCount: number | null
  priceLabel: string | null
  stockKind: StockPresentationKind
  stockLabel: string
  isStale: boolean
  assetMismatchWarning: string | null
}>

export type CommerceLoadResult = Readonly<{
  mall: MallSummary
  floors: readonly FloorSummary[]
  stores: readonly StoreSummary[]
  products: readonly ProductSummary[]
  updatedAt: string
}>

export type CommerceCatalogueSource = Readonly<{
  listMalls: (options?: { signal?: AbortSignal; skipCache?: boolean }) => Promise<{ items: readonly MallSummary[] }>
  listFloors: (
    mall: string,
    options?: { signal?: AbortSignal; skipCache?: boolean },
  ) => Promise<{ mall_slug: string; items: readonly FloorSummary[] }>
  listStores: (
    mall: string,
    options?: { signal?: AbortSignal; skipCache?: boolean },
  ) => Promise<{ mall_slug: string; items: readonly StoreSummary[] }>
  listProducts: (
    mall: string,
    options?: { store?: string; limit?: number; cursor?: string; signal?: AbortSignal; skipCache?: boolean },
  ) => Promise<{
    mall_slug: string
    items: readonly ProductSummary[]
    pagination: { limit: number; has_more: boolean; next_cursor: string | null }
  }>
}>

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const currencyFormatters = new Map<string, Intl.NumberFormat>([['INR', inrFormatter]])

export function makeProductKey(
  productCode: string,
  storeSlug = CANONICAL_STORE_SLUG,
  mallSlug = CANONICAL_MALL_SLUG,
): string {
  return `${mallSlug}::${storeSlug}::${productCode}`
}

export function createInitialCommerceState(mallSlug = CANONICAL_MALL_SLUG): CommerceState {
  return {
    mallSlug,
    status: 'idle',
    hasLoadedOnce: false,
    isStale: false,
    mall: null,
    floors: [],
    storesBySlug: {},
    storeOrder: [],
    productsByKey: {},
    unmappedProducts: [],
    assetMismatches: [],
    error: null,
    lastUpdatedAt: null,
  }
}

export function beginCommerceLoad(previous: CommerceState): CommerceState {
  return {
    ...previous,
    status: 'loading',
    isStale: previous.hasLoadedOnce,
    error: null,
  }
}

export function formatMinorCurrency(amountMinor: number, currency: CurrencyCode = 'INR'): string | null {
  if (typeof amountMinor !== 'number' || !Number.isFinite(amountMinor) || amountMinor < 0) return null
  let formatter = currencyFormatters.get(currency)
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
      currencyFormatters.set(currency, formatter)
    } catch {
      return null
    }
  }
  return formatter.format(amountMinor / 100)
}

function checkDescriptorMatch(
  summary: ProductSummary,
  descriptor: ProductDefinition | undefined,
): string | null {
  if (!descriptor) {
    return `${summary.product_code} is not mapped to an approved 3D showcase slot.`
  }
  const media = summary.primary_media
  if (!media) {
    return `${summary.product_code} omitted a primary commercial 3D media reference.`
  }
  let resolvedKeyUrl: string
  try {
    // Compare backend commercial media against commercial baseline rules only.
    resolvedKeyUrl = resolveAssetUrl(media.asset_key, { allowPremiumPreview: false })
  } catch {
    return `${summary.product_code} provided an unapproved asset reference.`
  }
  if (!descriptor.localPreview && resolvedKeyUrl !== descriptor.modelUrl) {
    return `${summary.product_code} media path (${media.asset_key}) differs from the registered local 3D model.`
  }
  if (descriptor.assetLicenceRef && media.licence_ref !== descriptor.assetLicenceRef) {
    return `${summary.product_code} licence reference differs from the local register.`
  }
  return null
}

export function applyCommerceSuccess(
  previous: CommerceState,
  payload: CommerceLoadResult,
  knownDescriptors: readonly ProductDefinition[],
): CommerceState {
  const descriptorsByCode = new Map(knownDescriptors.map(item => [item.id, item]))
  const storesBySlug: Record<string, StoreSummary> = {}
  const storeOrder: string[] = []
  for (const store of payload.stores) {
    storesBySlug[store.slug] = store
    storeOrder.push(store.slug)
  }

  const productsByKey: Record<string, CommercialProductRecord> = {}
  const unmappedProducts: string[] = []
  const assetMismatches: string[] = []

  for (const item of payload.products) {
    const descriptor = descriptorsByCode.get(item.product_code)
    const mismatchWarning = checkDescriptorMatch(item, descriptor)
    if (!descriptor) unmappedProducts.push(item.product_code)
    if (mismatchWarning) assetMismatches.push(mismatchWarning)

    productsByKey[makeProductKey(item.product_code, item.store.slug, payload.mall.slug)] = {
      mallSlug: payload.mall.slug,
      storeSlug: item.store.slug,
      productCode: item.product_code,
      listingId: item.listing_id,
      name: item.name,
      category: item.category,
      store: item.store,
      price: item.price,
      availability: item.availability,
      variantCount: item.variant_count,
      defaultVariantSku: item.default_variant_sku,
      primaryMedia: item.primary_media,
      assetMismatchWarning: mismatchWarning,
    }
  }

  return {
    ...previous,
    mallSlug: payload.mall.slug,
    status: 'ready',
    hasLoadedOnce: true,
    isStale: false,
    mall: payload.mall,
    floors: payload.floors,
    storesBySlug,
    storeOrder,
    productsByKey,
    unmappedProducts,
    assetMismatches,
    error: null,
    lastUpdatedAt: payload.updatedAt,
  }
}

export function applyCommerceFailure(previous: CommerceState, error: ApiError): CommerceState {
  return {
    ...previous,
    status: 'error',
    // Retain any prior snapshot only when explicitly flagged as stale.
    isStale: previous.hasLoadedOnce,
    error,
  }
}

export function lookupProductCommerce(
  state: CommerceState,
  productCode: string,
  storeSlug = CANONICAL_STORE_SLUG,
): CommercialProductRecord | undefined {
  return state.productsByKey[makeProductKey(productCode, storeSlug, state.mallSlug)]
}

export function lookupStoreCommerce(
  state: CommerceState,
  storeSlug: string,
): StoreSummary | undefined {
  return state.storesBySlug[storeSlug]
}

export function presentProductCommerce(
  state: CommerceState,
  productCode: string,
  storeSlug = CANONICAL_STORE_SLUG,
): ProductCommerceView {
  const record = lookupProductCommerce(state, productCode, storeSlug)
  if (!record) {
    return {
      productCode,
      name: null,
      listingId: null,
      defaultVariantSku: null,
      variantCount: null,
      priceLabel: null,
      stockKind: 'unavailable',
      stockLabel: state.status === 'loading' ? 'Checking live availability…' : 'Stock information unavailable',
      isStale: false,
      assetMismatchWarning: null,
    }
  }

  const formattedPrice = formatMinorCurrency(record.price.amount_minor, record.price.currency)
  if (state.isStale) {
    return {
      productCode: record.productCode,
      name: record.name,
      listingId: record.listingId,
      defaultVariantSku: record.defaultVariantSku,
      variantCount: record.variantCount,
      priceLabel: formattedPrice ? `${formattedPrice} (stale)` : null,
      stockKind: 'stale',
      stockLabel: 'Availability unconfirmed (offline · stale snapshot)',
      isStale: true,
      assetMismatchWarning: record.assetMismatchWarning,
    }
  }

  const inStock = record.availability.in_stock && record.availability.available_quantity > 0
  return {
    productCode: record.productCode,
    name: record.name,
    listingId: record.listingId,
    defaultVariantSku: record.defaultVariantSku,
    variantCount: record.variantCount,
    priceLabel: formattedPrice,
    stockKind: inStock ? 'in_stock' : 'out_of_stock',
    stockLabel: inStock
      ? `In stock (${record.availability.available_quantity} available)`
      : 'Out of stock',
    isStale: false,
    assetMismatchWarning: record.assetMismatchWarning,
  }
}

export function summarizeStoreCounts(state: CommerceState): Readonly<{
  activeCount: number
  plannedCount: number
  activeProductCount: number
}> {
  let activeCount = 0
  let plannedCount = 0
  let activeProductCount = 0
  for (const slug of state.storeOrder) {
    const store = state.storesBySlug[slug]
    if (!store) continue
    if (store.status === 'active') {
      activeCount++
      activeProductCount += store.published_product_count
    } else if (store.status === 'planned') {
      plannedCount++
    }
  }
  return { activeCount, plannedCount, activeProductCount }
}

export function formatStoreStatusLabel(status: StoreStatus): string {
  return status === 'active' ? 'Active' : 'Planned'
}

export async function fetchMallCommerceSnapshot(
  api: CommerceCatalogueSource,
  options: Readonly<{
    mallSlug?: string
    storeSlug?: string
    signal?: AbortSignal
    skipCache?: boolean
  }> = {},
): Promise<CommerceLoadResult> {
  const mallSlug = options.mallSlug ?? CANONICAL_MALL_SLUG
  const storeSlug = options.storeSlug ?? CANONICAL_STORE_SLUG
  const { signal, skipCache } = options

  async function fetchStoreProducts() {
    const items: ProductSummary[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PRODUCT_PAGES; page++) {
      const response = await api.listProducts(mallSlug, {
        store: storeSlug,
        limit: PRODUCT_PAGE_SIZE,
        cursor,
        signal,
        skipCache,
      })
      items.push(...response.items)
      if (!response.pagination.has_more || !response.pagination.next_cursor) break
      cursor = response.pagination.next_cursor
    }
    return items
  }

  const [mallsRes, floorsRes, storesRes, products] = await Promise.all([
    api.listMalls({ signal, skipCache }),
    api.listFloors(mallSlug, { signal, skipCache }),
    api.listStores(mallSlug, { signal, skipCache }),
    fetchStoreProducts(),
  ])

  const mall = mallsRes.items.find(item => item.slug === mallSlug)
  if (!mall) {
    throw new Error(`Mall "${mallSlug}" was not returned by /malls.`)
  }

  return {
    mall,
    floors: floorsRes.items,
    stores: storesRes.items,
    products,
    updatedAt: new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  }
}
