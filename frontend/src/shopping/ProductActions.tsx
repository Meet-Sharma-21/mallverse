import { useEffect, useState } from 'react'
import type { ProductDetailResponse, VariantSummary } from '../api/index.ts'
import { productIdentityKey } from '../commerce/productDetail.ts'
import { inspect, itemFrom, sameOffer } from './shopping.ts'
import { shopping, useShopping } from './useShopping.ts'

export function ProductActions({ detail, variant, stale }: {
  detail: ProductDetailResponse
  variant: VariantSummary
  stale: boolean
}) {
  const { guest, reviews, warning } = useShopping()
  const item = itemFrom(detail, variant)
  const [feedback, setFeedback] = useState('')
  const conflicting = guest.bag.some(row => row.listingId === item.listingId && !sameOffer(item, row))
  const saved = guest.saved.some(row => sameOffer(item, row))
  const units = guest.bag.find(row => sameOffer(item, row))?.quantity ?? 0
  const checking = reviews.get(productIdentityKey(item)) === 'checking'
  const { current, limit, problem } = inspect(item, detail)
  const full = limit && units >= limit
  const added = feedback === 'Added to bag'
  const disabled = checking || stale || !limit || full || conflicting

  useEffect(() => {
    if (!feedback) return
    const timeout = window.setTimeout(() => setFeedback(''), 4200)
    return () => window.clearTimeout(timeout)
  }, [feedback])

  async function add() {
    if (disabled) return
    setFeedback('')
    const error = await shopping.increase(item, 'product')
    setFeedback(error ?? 'Added to bag')
  }

  return <>
    <div className="purchase">
      <button type="button" className="purchase-add" aria-disabled={!!disabled} onClick={add}>
        {checking ? 'Checking…' : full ? 'Bag limit reached' : added && units ? '✓ Added to bag' : 'Add to bag'}
      </button>
      <button type="button" className="purchase-save" aria-label="Save to wishlist" aria-pressed={saved}
        disabled={!saved && (stale || !current || conflicting)} onClick={() => shopping.toggleSaved(item)}>
        <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.55">
          <path d="M12 21 3.4 12.4C-2 6.4 6.5-.8 12 5.9c5.5-6.7 14 .5 8.6 6.5Z" />
        </svg>
        {saved ? 'Saved' : 'Save'}
      </button>
    </div>
    <div className="purchase-status" role="status">
      {(conflicting && 'Remove the outdated listing from your bag first.') || (!added && feedback) || (!current && problem) || (units > 0 && (units + ' in bag'))}
      {warning && <div>{warning}</div>}
    </div>
  </>
}
