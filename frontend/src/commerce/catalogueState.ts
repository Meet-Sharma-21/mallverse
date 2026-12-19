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
  getResponseSequence,
  isSafeAssetKey,
} from '../api/index.ts'
import type { ProductDefinition } from '../products/types.ts'
import { approvedModelMedia, presentDetailStock } from './productPresentation.ts'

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
  defaultSkuEpoch?: number
  defaultSkuRevision?: number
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
  stores: readonly StoreSummary[]
  storesBySlug: Readonly<Record<string, StoreSummary>>
  storeOrder: readonly string[]
  productsByKey: Readonly<Record<string, CommercialProductRecord>>
  unmappedProducts: readonly string[]
  assetMismatches: readonly string[]
  error: ApiError | null
  lastUpdatedAt: string | null
  productScanLimited: boolean
  defaultSkuEpoch: number
  defaultSkuRevision: number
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
  productScanLimited?: boolean
  defaultSkuEpoch?: number
  defaultSkuRevision?: number
  productOriginSeqs?: Readonly<Record<string, number>>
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
  return JSON.stringify([mallSlug, storeSlug, productCode])
}

export function createInitialCommerceState(mallSlug = CANONICAL_MALL_SLUG): CommerceState {
  return {
    mallSlug,
    status: 'idle',
    hasLoadedOnce: false,
    isStale: false,
    mall: null,
    floors: [],
    stores: [],
    storesBySlug: {},
    storeOrder: [],
    productsByKey: {},
    unmappedProducts: [],
    assetMismatches: [],
    error: null,
    lastUpdatedAt: null,
    productScanLimited: false,
    defaultSkuEpoch: 0,
    defaultSkuRevision: 0,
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
  if (media.kind !== 'model_3d' || !isSafeAssetKey(media.asset_key, { allowPremiumPreview: false })) {
    return `${summary.product_code} provided an unapproved asset reference.`
  }
  if (!descriptor.localPreview && !approvedModelMedia([media], descriptor)) {
    return `${summary.product_code} media or licence differs from the registered local 3D model.`
  }
  return null
}

export function applyCommerceSuccess(
  previous: CommerceState,
  payload: CommerceLoadResult,
  knownDescriptors: readonly ProductDefinition[],
): CommerceState {
  const descriptorsByCode = new Map(knownDescriptors.map(item => [makeProductKey(item.id, item.storeId), item]))
  const storesBySlug: Record<string, StoreSummary> = Object.create(null)
  const seenStores = new Set<string>()
  for (const store of payload.stores) {
    if (seenStores.has(store.slug)) delete storesBySlug[store.slug]
    else storesBySlug[store.slug] = store
    seenStores.add(store.slug)
  }
  const storeOrder = [...seenStores].filter(slug => !!storesBySlug[slug])

  const productsByKey: Record<string, CommercialProductRecord> = {}
  const unmappedProducts: string[] = []
  const assetMismatches: string[] = []

  for (const item of payload.products) {
    const key = makeProductKey(item.product_code, item.store.slug, payload.mall.slug)
    const descriptor = descriptorsByCode.get(key)
    const mismatchWarning = checkDescriptorMatch(item, descriptor)
    if (!descriptor) unmappedProducts.push(item.product_code)
    if (mismatchWarning) assetMismatches.push(mismatchWarning)

    productsByKey[key] = {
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
      defaultSkuEpoch: payload.defaultSkuEpoch ?? previous.defaultSkuEpoch,
      defaultSkuRevision: payload.productOriginSeqs?.[key] ?? payload.defaultSkuRevision ?? previous.defaultSkuRevision,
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
    stores: payload.stores,
    storesBySlug,
    storeOrder,
    productsByKey,
    unmappedProducts,
    assetMismatches,
    error: null,
    lastUpdatedAt: payload.updatedAt,
    productScanLimited: payload.productScanLimited ?? false,
    defaultSkuEpoch: payload.defaultSkuEpoch ?? previous.defaultSkuEpoch,
    defaultSkuRevision: payload.defaultSkuRevision ?? previous.defaultSkuRevision,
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
      stockLabel: 'Availability unconfirmed (stale snapshot)',
      isStale: true,
      assetMismatchWarning: record.assetMismatchWarning,
    }
  }

  const stock = presentDetailStock(record.availability, false)
  return {
    productCode: record.productCode,
    name: record.name,
    listingId: record.listingId,
    defaultVariantSku: record.defaultVariantSku,
    variantCount: record.variantCount,
    priceLabel: formattedPrice,
    stockKind: stock.kind,
    stockLabel: stock.kind === 'in_stock'
      ? `In stock (${record.availability.available_quantity} available)`
      : stock.label,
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
    productCodes?: readonly string[]
  }> = {},
): Promise<CommerceLoadResult> {
  const mallSlug = options.mallSlug ?? CANONICAL_MALL_SLUG
  const storeSlug = options.storeSlug ?? CANONICAL_STORE_SLUG
  const { signal, skipCache } = options

  async function fetchStoreProducts(stores: readonly StoreSummary[]) {
    const items: ProductSummary[] = []
    const originSeqs: Record<string, number> = {}
    const wanted = options.productCodes ? new Set(options.productCodes) : null
    const target = stores.filter(store => store.slug === storeSlug)
    if (wanted?.size === 0 || target.length !== 1 || target[0].status !== 'active') return { items, originSeqs, limited: false }
    let cursor: string | undefined
    const cursors = new Set<string>()
    for (let page = 0; page < MAX_PRODUCT_PAGES; page++) {
      const response = await api.listProducts(mallSlug, {
        store: storeSlug,
        limit: PRODUCT_PAGE_SIZE,
        cursor,
        signal,
        skipCache,
      })
      if (response.mall_slug !== mallSlug || response.items.some(item => item.store.slug !== storeSlug)) {
        throw new Error('Product snapshot scope mismatch.')
      }
      const pageSeq = getResponseSequence(response)
      for (const item of response.items) {
        if (!wanted || wanted.delete(item.product_code)) {
          items.push(item)
          if (pageSeq !== undefined) {
            originSeqs[makeProductKey(item.product_code, item.store.slug, mallSlug)] = pageSeq
          }
        }
      }
      if (!response.pagination.has_more || wanted?.size === 0) return { items, originSeqs, limited: false }
      if (!response.pagination.next_cursor || cursors.has(response.pagination.next_cursor)) break
      cursor = response.pagination.next_cursor
      cursors.add(cursor)
    }
    return { items, originSeqs, limited: true }
  }

  const [mallsRes, floorsRes, storesRes] = await Promise.all([
    api.listMalls({ signal, skipCache }),
    api.listFloors(mallSlug, { signal, skipCache }),
    api.listStores(mallSlug, { signal, skipCache }),
  ])

  const malls = mallsRes.items.filter(item => item.slug === mallSlug)
  if (malls.length !== 1 || floorsRes.mall_slug !== mallSlug || storesRes.mall_slug !== mallSlug) {
    throw new Error('Mall directory scope mismatch.')
  }
  const products = await fetchStoreProducts(storesRes.items)

  return {
    mall: malls[0],
    floors: floorsRes.items,
    stores: storesRes.items,
    products: products.items,
    productOriginSeqs: products.originSeqs,
    productScanLimited: products.limited,
    updatedAt: new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  }
}
