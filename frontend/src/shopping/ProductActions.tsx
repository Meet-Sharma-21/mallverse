import { useEffect, useState } from 'react'
import type { ProductDetailResponse, VariantSummary } from '../api/index.ts'
import { productIdentityKey } from '../commerce/productDetail.ts'
import { inspect, itemFrom, sameOffer } from './shopping.ts'
import { normalizeListingId } from './shoppingApi.ts'
import { shopping, useShopping } from './useShopping.ts'

export function ProductActions({ detail, variant, stale }: {
  detail: ProductDetailResponse
  variant: VariantSummary
  stale: boolean
}) {
  const { mode, guest, reviews, warning, auth } = useShopping()
  const item = itemFrom(detail, variant)
  const normalizedId = normalizeListingId(item.listingId)
  const version = shopping.sessionVersion()
  const [notice, setNotice] = useState({ text: '', version, listingId: normalizedId })
  const feedback = notice.version === version && notice.listingId === normalizedId ? notice.text : ''
  const announce = (text: string) => {
    if (shopping.sessionVersion() === version) setNotice({ text, version, listingId: normalizedId })
  }

  const isAuthMode = mode === 'auth-loading' || mode === 'auth-ready' || mode === 'auth-error'
  const authSnapshot = mode === 'auth-ready' ? auth.snapshot : null
  const authLine = authSnapshot?.bag.find(row => row.listing_id === normalizedId)
  const authSaved = authSnapshot?.wishlist.some(row => row.listing_id === normalizedId) ?? false

  const conflicting = !isAuthMode && guest.bag.some(row => row.listingId === item.listingId && !sameOffer(item, row))
  const saved = isAuthMode ? authSaved : guest.saved.some(row => sameOffer(item, row))
  const units = isAuthMode ? (authLine?.quantity ?? 0) : (guest.bag.find(row => sameOffer(item, row))?.quantity ?? 0)
  const checking = mode === 'checking' || mode === 'auth-loading' || (!isAuthMode && reviews.get(productIdentityKey(item)) === 'checking')
  const authPriceChanged = Boolean(authLine?.price_changed)
  const authBusy = isAuthMode && auth.pending

  const { current, limit, problem } = inspect(item, detail)
  const effectiveLimit = isAuthMode ? (limit ? Math.min(limit, authSnapshot?.limits.max_item_quantity ?? 20) : undefined) : limit
  const full = Boolean(effectiveLimit && units >= effectiveLimit)
  const added = feedback === 'Added to bag'
  const disabled = checking || stale || mode === 'auth-error' || authBusy || authPriceChanged || !effectiveLimit || full || conflicting

  useEffect(() => {
    if (!feedback) return
    const timeout = window.setTimeout(() => {
      setNotice(current => current === notice ? { ...current, text: '' } : current)
    }, 4200)
    return () => window.clearTimeout(timeout)
  }, [feedback, notice])

  async function add() {
    if (disabled) return
    announce('')
    const error = await shopping.increase(item, 'product')
    announce(error ?? 'Added to bag')
  }

  async function toggleSave() {
    if (checking || authBusy || mode === 'auth-error') return
    if (!saved && (stale || !current || conflicting)) return
    announce('')
    const error = await shopping.toggleSaved(item)
    if (error) announce(error)
  }

  const addLabel = checking
    ? 'Checking…'
    : mode === 'auth-error'
      ? 'Bag unavailable'
      : authPriceChanged
        ? 'Review price in bag'
        : full
          ? 'Bag limit reached'
          : added && units
            ? '✓ Added to bag'
            : 'Add to bag'

  const statusText = (conflicting && 'Remove the outdated listing from your bag first.')
    || (authPriceChanged && 'Price changed in your bag. Review and accept the updated price before adding more.')
    || (mode === 'auth-error' && (auth.error ?? 'Account bag is temporarily unavailable.'))
    || (!added && feedback)
    || (!current && problem)
    || (units > 0 && `${units} in bag`)
    || ''

  return <>
    <div className="purchase">
      <button type="button" className="purchase-add" aria-disabled={!!disabled} onClick={() => { void add() }}>
        {addLabel}
      </button>
      <button type="button" className="purchase-save" aria-label="Save to wishlist" aria-pressed={saved}
        disabled={checking || authBusy || mode === 'auth-error' || (!saved && (stale || !current || conflicting))}
        onClick={() => { void toggleSave() }}>
        <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.55">
          <path d="M12 21 3.4 12.4C-2 6.4 6.5-.8 12 5.9c5.5-6.7 14 .5 8.6 6.5Z" />
        </svg>
        {saved ? 'Saved' : 'Save'}
      </button>
    </div>
    <div className="purchase-status" role="status">
      {statusText}
      {!isAuthMode && warning && <div>{warning}</div>}
    </div>
  </>
}
