import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { VariantSummary } from '../api/index.ts'
import { productCatalogue } from '../products/catalog'
import type { ProductDefinition } from '../products/types.ts'
import { CANONICAL_MALL_SLUG, lookupProductCommerce } from './catalogueState.ts'
import {
  approvedModelMedia,
  createProductDetailLoader,
  initialProductDetail,
  presentDetailPrice,
  presentDetailStock,
  productIdentityKey,
  resolveDetailSelection,
  retainSelectedSku,
  selectAuthoritativeDefaultSku,
  type DefaultSkuCandidate,
  type ProductIdentity,
} from './productDetail.ts'
import { useCommerce } from './useCommerce.ts'
import { ProductActions } from '../shopping/ProductActions'
import { shopping } from '../shopping/useShopping.ts'
import './productDetails.css'

type Props = Readonly<{
  identity: ProductIdentity
  fallbackName: string
  titleId: string
  model?: ProductDefinition
  declaredSku?: string
  declaredDefault?: DefaultSkuCandidate
  enabled?: boolean
  detailPage?: boolean
}>

export function ProductDetailsPanel(props: Props) {
  return <ProductDetailsSession key={productIdentityKey(props.identity)} {...props} />
}

function ProductDetailsSession({ identity: { mall, store, code }, fallbackName, titleId, model, declaredSku,
  declaredDefault, enabled = true, detailPage = false }: Props) {
  const { state: commerce, getProductView, refresh } = useCommerce()
  const summary = commerce.mallSlug === mall ? getProductView(code, store) : null
  const summaryRecord = commerce.mallSlug === mall ? lookupProductCommerce(commerce, code, store) : undefined
  const [state, setState] = useState(initialProductDetail)
  const [selectedSku, setSelectedSku] = useState<string | null>(null)
  const [mountedEpoch] = useState(() => refresh.epoch())
  const request = useRef<ReturnType<typeof createProductDetailLoader> | null>(null)
  const selectorId = useId()
  const displayed = useRef<VariantSummary | undefined>(undefined)
  const detail = enabled ? state.detail : null
  const catalogueDefault = declaredDefault ?? (declaredSku
    ? { sku: declaredSku, epoch: mountedEpoch, revision: 0, isStale: false }
    : null)
  const summaryDefault = summary?.defaultVariantSku
    ? {
        sku: summary.defaultVariantSku,
        epoch: summaryRecord?.defaultSkuEpoch ?? commerce.defaultSkuEpoch,
        revision: summaryRecord?.defaultSkuRevision ?? commerce.defaultSkuRevision,
        isStale: commerce.isStale,
      }
    : null
  const authoritativeDefaultSku = detail
    ? selectAuthoritativeDefaultSku(detail.variants, catalogueDefault, summaryDefault, refresh.epoch())
    : null
  const { defaultVariant, variant } = detail
    ? resolveDetailSelection(detail, selectedSku, authoritativeDefaultSku ?? undefined)
    : {}
  useLayoutEffect(() => { displayed.current = variant }, [variant])

  useEffect(() => {
    if (!enabled) return
    const loader = createProductDetailLoader({ mall, store, code }, next => {
      setState(next)
      if (next.status === 'ready' && next.detail) {
        const { variants } = next.detail
        setSelectedSku(sku => retainSelectedSku(variants, sku))
      }
    })
    request.current = loader
    const stopReview = shopping.onReview((key, result) => {
      if (key !== productIdentityKey({ mall, store, code }) || !refresh.isOnline()) return
      loader.accept(typeof result === 'string' ? (result === 'missing' ? 'missing' : 'error') : result, displayed.current)
    })
    const stopDetailRefresh = shopping.onDetailRefresh(listingId => {
      if (!refresh.isOnline()) return
      if (displayed.current?.listing_id.toLowerCase() === listingId) {
        void loader.load(true)
      }
    })
    const unsubscribe = refresh.subscribe(event => {
      loader.cancel()
      if (event === 'offline') loader.markOffline()
      else void loader.load()
    })
    if (refresh.isOnline()) void loader.load()
    else loader.markOffline()

    return () => {
      request.current = null
      loader.cancel()
      unsubscribe()
      stopReview()
      stopDetailRefresh()
    }
  }, [enabled, mall, store, code, refresh])

  const title = <h1 id={titleId}>{detail?.name ?? summary?.name ?? fallbackName}</h1>
  if (!enabled) {
    return <>
      {title}
      <div className="product-commerce" data-listing-id={summary?.listingId ?? undefined}>
        {summary?.priceLabel && <span className="product-price">{summary.priceLabel}</span>}
        {summary && <span className="product-stock" data-stock={summary.stockKind}>{summary.stockLabel}</span>}
        <span className="product-meta">Code {code}</span>
      </div>
    </>
  }

  const busy = state.status === 'loading'
  const offline = state.status === 'offline'
  const failed = state.status === 'error' || state.status === 'missing' || state.status === 'changed'
  const stale = !!detail && state.status !== 'ready'
  const price = detail && presentDetailPrice(variant?.price ?? detail.price, detail.price.currency)
  const stock = presentDetailStock(variant ? variant.availability : detail?.availability, stale)
  const original = mall === CANONICAL_MALL_SLUG
    ? productCatalogue.find(item => item.id === code && item.storeId === store)
    : undefined
  const productMedia = detail && approvedModelMedia(detail.media, original)
  const variantMedia = variant && approvedModelMedia(variant.media, original)
  const media = variantMedia || productMedia
  const statusMessage = busy ? (detail ? 'Refreshing product details…' : 'Loading product details and variants…')
    : offline ? 'Offline. Product details will refresh when the connection returns.'
      : state.status === 'missing' ? 'This product is no longer available in the catalogue.'
        : state.status === 'changed' ? 'This selection has changed. Refresh to choose an available variant.'
        : state.status === 'error' ? 'Product details could not be loaded.' : null

  const information = detail && <div className="product-detail-information">
    {!detailPage && detail.description && <p>{detail.description}</p>}
    <dl>
      <dt>Product code</dt><dd>{code}</dd>
      {variant && <><dt>SKU</dt><dd>{variant.sku}</dd></>}
      <dt>Category</dt><dd>{detail.category.name}</dd>
      <dt>Store</dt><dd>{detail.store.name}</dd>
      <dt>Floor</dt><dd>{detail.store.floor_name} ({detail.store.floor_code})</dd>
      {variant && <>
        <dt>Selected variant</dt><dd>{variant.label}</dd>
        <dt>Listing ID</dt><dd>{variant.listing_id}</dd>
      </>}
      {defaultVariant && <><dt>Default SKU</dt><dd>{defaultVariant.sku}</dd></>}
      {variant && Object.entries(variant.attributes).map(([name, value]) => {
        const display = attributeValue(value)
        return display === null ? null : <div className="product-detail-attribute" key={name}><dt>{name}</dt><dd>{display}</dd></div>
      })}
      {media && <><dt>Approved media</dt><dd>{media.alt_text ?? '3D product model'} · Licence {media.licence_ref}</dd></>}
      {state.receivedAt !== null && <><dt>Details received</dt><dd>{new Date(state.receivedAt).toLocaleTimeString()}</dd></>}
    </dl>
    {!failed && <button type="button" disabled={busy || offline} onClick={() => { void request.current?.load(true) }}>
      Refresh details
    </button>}
  </div>

  return <>
    {title}
    <div className="product-detail-panel">
      <div className="product-commerce" aria-live="polite" aria-atomic="true" data-listing-id={variant?.listing_id}>
        {detail && <>
          <span className="product-price" data-stale={stale}>
            {price ? `${detailPage ? '' : variant ? 'Variant price · ' : 'Product summary price · '}${price}${stale ? ' (last known)' : ''}` : 'Price unavailable'}
          </span>
          <span className="product-stock" data-stock={stock.kind}>{!variant && 'Product availability · '}{stock.label}</span>
          {!detailPage && variant && <span className="product-meta">SKU {variant.sku}</span>}
          {!detailPage && <span className="product-meta">{detail.variants.length === 0 ? 'No published variants' :
            `${detail.variants.length} ${detail.variants.length === 1 ? 'variant' : 'variants'}`}</span>}
        </>}
        {!detailPage && <span className="product-meta">Code {code}</span>}
      </div>
      {detailPage && detail?.description && <p className="boutique-description">{detail.description}</p>}
      {detail && detail.variants.length > 1 && (
        <div className="product-detail-selector">
          <label htmlFor={selectorId}>Variant</label>
          <select id={selectorId} value={variant?.sku ?? ''} onChange={event => setSelectedSku(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}>
            {detail.variants.map(item => (
              <option key={item.sku} value={item.sku}>{variantOption(item, stale)}</option>
            ))}
          </select>
        </div>
      )}
      {detail && variant && <ProductActions key={variant.listing_id} detail={detail} variant={variant} stale={stale} />}
      {statusMessage && <div className="product-detail-status">
        <p role="status">{statusMessage}{stale && ' Showing last known details.'}</p>
        {failed && <button type="button" onClick={() => { void request.current?.load(true) }}>Retry details</button>}
      </div>}
      {model && detail && (model.localPreview || !variantMedia || detail.variants.length > 1) && (
        <p className="product-meta product-detail-preview">The 3D preview is a general product representation.</p>
      )}
      {information && <details className="product-detail-more">
        <summary>Product information</summary>
        {information}
      </details>}
    </div>
  </>
}

function attributeValue(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return String(value)
  return null
}

function variantOption(variant: VariantSummary, stale: boolean): string {
  const label = variant.label === variant.sku ? variant.sku : `${variant.label} · ${variant.sku}`
  const stock = presentDetailStock(variant.availability, stale)
  return `${label} · ${stock.kind === 'in_stock' ? 'In stock' : stock.label}`
}
