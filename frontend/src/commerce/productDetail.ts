import {
  getProductDetail,
  isApiError,
  isCurrencyCode,
  isSafeAssetKey,
  resolveAssetUrl,
  type Availability,
  type MediaSummary,
  type Price,
  type ProductDetailResponse,
  type ProductSummary,
  type VariantSummary,
} from '../api/index.ts'
import type { ProductDefinition } from '../products/types.ts'
import { CANONICAL_MALL_SLUG, formatMinorCurrency } from './catalogueState.ts'

export type ProductIdentity = Readonly<{ mall: string; store: string; code: string }>

export function descriptorIdentity(product: ProductDefinition): ProductIdentity {
  return { mall: CANONICAL_MALL_SLUG, store: product.storeId, code: product.id }
}

export function catalogueIdentity(product: ProductSummary): ProductIdentity {
  return { mall: CANONICAL_MALL_SLUG, store: product.store.slug, code: product.product_code }
}

export function productIdentityKey({ mall, store, code }: ProductIdentity): string {
  return JSON.stringify([mall, store, code])
}

export function retainSelectedSku(variants: readonly VariantSummary[], sku: string | null): string | null {
  return sku && variants.some(variant => variant.sku === sku) ? sku : null
}

function validPrice(price: Price) {
  return Number.isSafeInteger(price.amount_minor) && price.amount_minor >= 0 && isCurrencyCode(price.currency)
}

export function chooseDefaultVariant(detail: ProductDetailResponse, declaredSku?: string | null): VariantSummary | undefined {
  const declared = detail.variants.find(variant => variant.sku === declaredSku)
  if (declared) return declared

  // The listing query ranks offers by minor-unit price and then SKU, regardless of stock.
  let comparable: VariantSummary | undefined
  let firstBySku: VariantSummary | undefined
  for (const variant of detail.variants) {
    if (!firstBySku || variant.sku < firstBySku.sku) firstBySku = variant
    if (!validPrice(variant.price) || variant.price.currency !== detail.price.currency) continue
    if (!comparable || variant.price.amount_minor < comparable.price.amount_minor ||
      (variant.price.amount_minor === comparable.price.amount_minor && variant.sku < comparable.sku)) {
      comparable = variant
    }
  }
  return comparable ?? firstBySku
}

export function resolveDetailSelection(
  detail: ProductDetailResponse,
  selectedSku: string | null,
  catalogueSku?: string,
  snapshotSku?: string | null,
) {
  const defaultVariant = chooseDefaultVariant(detail, retainSelectedSku(detail.variants, catalogueSku ?? null) ?? snapshotSku)
  const variant = detail.variants.find(item => item.sku === selectedSku) ?? defaultVariant
  return { defaultVariant, variant }
}

export function presentDetailPrice(price: Price, expectedCurrency = price.currency): string | null {
  return validPrice(price) && price.currency === expectedCurrency
    ? formatMinorCurrency(price.amount_minor, price.currency)
    : null
}

export function presentDetailStock(availability: Availability | null | undefined, stale: boolean) {
  if (stale) return { kind: 'stale', label: 'Availability unconfirmed' } as const
  const quantity = availability?.available_quantity
  if (quantity == null || !Number.isSafeInteger(quantity) || quantity < 0 || availability?.in_stock !== (quantity > 0)) {
    return { kind: 'unavailable', label: 'Availability unknown' } as const
  }
  return quantity > 0
    ? { kind: 'in_stock', label: `${quantity} available` } as const
    : { kind: 'out_of_stock', label: 'Out of stock' } as const
}

export function approvedModelMedia(
  media: readonly MediaSummary[],
  descriptor?: ProductDefinition,
): MediaSummary | undefined {
  if (!descriptor?.assetLicenceRef || descriptor.localPreview) return undefined
  return media.find(item => item.kind === 'model_3d' && item.licence_ref === descriptor.assetLicenceRef &&
    isSafeAssetKey(item.asset_key, { allowPremiumPreview: false }) &&
    resolveAssetUrl(item.asset_key, { allowPremiumPreview: false }) === descriptor.modelUrl)
}

export type ProductDetailState = Readonly<{
  status: 'loading' | 'ready' | 'offline' | 'error' | 'missing'
  detail: ProductDetailResponse | null
  receivedAt: number | null
}>

export const initialProductDetail: ProductDetailState = { status: 'loading', detail: null, receivedAt: null }

export function createProductDetailLoader(
  { mall, store, code }: ProductIdentity,
  publish: (state: ProductDetailState) => void,
  fetchDetail = getProductDetail,
) {
  let state = initialProductDetail
  let request: AbortController | null = null

  function update(next: ProductDetailState) {
    state = next
    publish(next)
  }

  function cancel() {
    const retiring = request
    request = null
    retiring?.abort()
  }

  async function load(refreshCache = false) {
    if (request) return
    const controller = new AbortController()
    request = controller
    update({ ...state, status: 'loading' })
    try {
      const detail = await fetchDetail(mall, store, code, { signal: controller.signal, refreshCache })
      if (request !== controller) return
      if (detail.mall_slug !== mall || detail.store.slug !== store || detail.product_code !== code) {
        update({ ...state, status: 'error' })
        return
      }
      update({ status: 'ready', detail, receivedAt: Date.now() })
    } catch (error) {
      if (request !== controller) return
      const status = isApiError(error) && error.status === 404 ? 'missing' : 'error'
      update({ ...state, status })
    } finally {
      if (request === controller) request = null
    }
  }

  function markOffline() {
    cancel()
    update({ ...state, status: 'offline' })
  }

  return { load, cancel, markOffline }
}
