import { isCurrencyCode, type Price, type ProductDetailResponse, type VariantSummary } from '../api/index.ts'
import { isUuid } from '../account/otp.ts'
import { CANONICAL_MALL_SLUG } from '../commerce/catalogueState.ts'
import { productIdentityKey, type ProductIdentity } from '../commerce/productDetail.ts'
import { presentDetailStock } from '../commerce/productPresentation.ts'

// Only the listing is a line key. The other identifiers let us fetch the product
// and reject a deleted or remapped offer without substituting its new default.
export type Item = ProductIdentity & Readonly<{
  listingId: string
  sku: string
  name: string
  label: string
  seenPrice: Price
  intentId?: string
}>
export type Line = Item & Readonly<{ quantity: number }>
export type Guest = Readonly<{ version: 1; bag: readonly Line[]; saved: readonly Item[] }>
export type List = 'bag' | 'saved'
export type Review = ProductDetailResponse | 'checking' | 'missing' | 'failed' | 'offline'
export type Reviews = ReadonlyMap<string, Review>
export const guestKey = 'mallverse.shopping'
export const guestMarkerKey = 'mallverse.shopping.merge-pending'
export const emptyGuest: Guest = { version: 1, bag: [], saved: [] }

export type GuestMergeMarker = Readonly<{
  v: 1
  state: 'pending' | 'interrupted'
  at: number
  ticket?: string
}>

export function parseGuestMergeMarker(raw: string | null): GuestMergeMarker | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed?.v !== 1) return { v: 1, state: 'interrupted', at: 0 }
    if (parsed.state !== 'pending' && parsed.state !== 'interrupted') {
      return { v: 1, state: 'interrupted', at: 0 }
    }
    const at = typeof parsed.at === 'number' && Number.isSafeInteger(parsed.at) && parsed.at >= 0 ? parsed.at : 0
    return { v: 1, state: parsed.state, at, ...(isUuid(parsed.ticket) ? { ticket: parsed.ticket } : {}) }
  } catch {
    // Unreadable marker conservatively requires explicit customer review before merging.
    return { v: 1, state: 'interrupted', at: 0 }
  }
}

export type GuestMergeSnapshot = Readonly<{
  bag: readonly Line[]
  saved: readonly Item[]
}>

export type MergeReconciliationInput = Readonly<{
  accepted: Readonly<{
    bag: readonly Readonly<{ listing_id: string; applied_quantity: number }>[]
    wishlist: readonly string[]
  }>
  already_represented: Readonly<{
    bag: readonly Readonly<{ listing_id: string; applied_quantity: number }>[]
    wishlist: readonly string[]
  }>
  adjusted: readonly Readonly<{ listing_id: string; reason: string; requested_quantity: number; applied_quantity: number }>[]
  unavailable: readonly Readonly<{ list: 'bag' | 'wishlist'; listing_id: string; reason: string }>[]
  unknown_listings: readonly Readonly<{ list: 'bag' | 'wishlist'; listing_id: string }>[]
  overflow: Readonly<{
    bag: readonly Readonly<{ listing_id: string; quantity: number }>[]
    wishlist: readonly string[]
  }>
}>

export type MergeReconciliationSummary = Readonly<{
  removedBag: number
  removedWishlist: number
  keptAdjusted: number
  keptUnavailable: number
  keptUnknown: number
  keptOverflow: number
  keptModified: number
  keptNotSubmitted: number
  remainingCount: number
}>

// Reconcile guest storage strictly against the confirmed original receipt and
// a freshly read guest snapshot. Only entries confirmed as represented AND still
// unchanged since the frozen snapshot are removed.
export function reconcileGuestWithReceipt(
  current: Guest,
  frozen: GuestMergeSnapshot,
  receipt: MergeReconciliationInput,
): Readonly<{ nextGuest: Guest; summary: MergeReconciliationSummary }> {
  const representedBag = new Set<string>([
    ...receipt.accepted.bag.map(entry => entry.listing_id.toLowerCase()),
    ...receipt.already_represented.bag.map(entry => entry.listing_id.toLowerCase()),
  ])
  const representedWishlist = new Set<string>([
    ...receipt.accepted.wishlist.map(id => id.toLowerCase()),
    ...receipt.already_represented.wishlist.map(id => id.toLowerCase()),
  ])
  const adjustedIds = new Set(receipt.adjusted.map(entry => entry.listing_id.toLowerCase()))
  const unavailableBag = new Set(receipt.unavailable.filter(e => e.list === 'bag').map(e => e.listing_id.toLowerCase()))
  const unavailableWishlist = new Set(receipt.unavailable.filter(e => e.list === 'wishlist').map(e => e.listing_id.toLowerCase()))
  const unknownBag = new Set(receipt.unknown_listings.filter(e => e.list === 'bag').map(e => e.listing_id.toLowerCase()))
  const unknownWishlist = new Set(receipt.unknown_listings.filter(e => e.list === 'wishlist').map(e => e.listing_id.toLowerCase()))
  const overflowBag = new Set(receipt.overflow.bag.map(e => e.listing_id.toLowerCase()))
  const overflowWishlist = new Set(receipt.overflow.wishlist.map(id => id.toLowerCase()))

  const frozenBagMap = new Map(frozen.bag.map(line => [line.listingId.toLowerCase(), line]))
  const frozenSavedMap = new Map(frozen.saved.map(item => [item.listingId.toLowerCase(), item]))

  let removedBag = 0
  let removedWishlist = 0
  let keptAdjusted = 0
  let keptUnavailable = 0
  let keptUnknown = 0
  let keptOverflow = 0
  let keptModified = 0
  let keptNotSubmitted = 0

  const nextBag: Line[] = []
  for (const line of current.bag) {
    const id = line.listingId.toLowerCase()
    const snapshot = frozenBagMap.get(id)
    if (!snapshot) {
      keptNotSubmitted++
      nextBag.push(line)
      continue
    }
    if (!sameOffer(line, snapshot) || line.intentId !== snapshot.intentId || line.quantity !== snapshot.quantity) {
      keptModified++
      nextBag.push(line)
      continue
    }
    if (representedBag.has(id)) {
      removedBag++
      continue
    }
    if (adjustedIds.has(id)) keptAdjusted++
    else if (unavailableBag.has(id)) keptUnavailable++
    else if (unknownBag.has(id)) keptUnknown++
    else if (overflowBag.has(id)) keptOverflow++
    else keptModified++
    nextBag.push(line)
  }

  const nextSaved: Item[] = []
  for (const item of current.saved) {
    const id = item.listingId.toLowerCase()
    const snapshot = frozenSavedMap.get(id)
    if (!snapshot) {
      keptNotSubmitted++
      nextSaved.push(item)
      continue
    }
    if (!sameOffer(item, snapshot) || item.intentId !== snapshot.intentId) {
      keptModified++
      nextSaved.push(item)
      continue
    }
    if (representedWishlist.has(id)) {
      removedWishlist++
      continue
    }
    if (unavailableWishlist.has(id)) keptUnavailable++
    else if (unknownWishlist.has(id)) keptUnknown++
    else if (overflowWishlist.has(id)) keptOverflow++
    else keptModified++
    nextSaved.push(item)
  }

  return {
    nextGuest: { version: 1, bag: nextBag, saved: nextSaved },
    summary: {
      removedBag,
      removedWishlist,
      keptAdjusted,
      keptUnavailable,
      keptUnknown,
      keptOverflow,
      keptModified,
      keptNotSubmitted,
      remainingCount: nextBag.length + nextSaved.length,
    },
  }
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 512
}
function segment(value: unknown) {
  return text(value) && value === value.trim() && !/[\\/]/.test(value) && value !== '.' && value !== '..'
}
function validPrice(price: Price) {
  return Number.isSafeInteger(price?.amount_minor) && price.amount_minor >= 0 && isCurrencyCode(price.currency)
}
function validItem(item: Item) {
  return item?.mall === CANONICAL_MALL_SLUG && segment(item.store) && segment(item.code) &&
    text(item.listingId) && text(item.sku) && text(item.name) && text(item.label) && validPrice(item.seenPrice)
}

export function sameOffer(a: Item, b: Item) {
  return a.listingId === b.listingId && a.sku === b.sku && productIdentityKey(a) === productIdentityKey(b)
}

export function restoreGuest(raw: string | null): Guest {
  if (raw === null) return emptyGuest
  const data = JSON.parse(raw)
  if (data?.version !== 1 || !Array.isArray(data.bag) || !Array.isArray(data.saved)) {
    throw new Error('Unsupported shopping data')
  }
  const known = new Map<string, Item>()
  function parse(items: Item[]) {
    const ids = new Set<string>()
    return items.map(item => {
      if (!validItem(item) || ids.has(item.listingId)) {
        throw new Error('Invalid shopping entry')
      }
      const previous = known.get(item.listingId)
      if (previous && !sameOffer(item, previous)) throw new Error('Conflicting listings')
      known.set(item.listingId, item)
      ids.add(item.listingId)
      const { mall, store, code, listingId, sku, name, label, intentId, seenPrice: { amount_minor, currency } } = item
      if (intentId !== undefined && !isUuid(intentId)) throw new Error('Invalid shopping intent')
      return { mall, store, code, listingId, sku, name, label, seenPrice: { amount_minor, currency }, ...(intentId ? { intentId } : {}) }
    })
  }
  const bag = parse(data.bag).map((item, index) => {
    const quantity = data.bag[index].quantity
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error('Invalid quantity')
    return { ...item, quantity }
  })
  return { version: 1, bag, saved: parse(data.saved) }
}

export function itemFrom(detail: ProductDetailResponse, variant: VariantSummary): Item {
  return { mall: detail.mall_slug, store: detail.store.slug, code: detail.product_code, name: detail.name,
    listingId: variant.listing_id, sku: variant.sku, label: variant.label, seenPrice: variant.price }
}

export function priceChanged(a: Price, b: Price) {
  return a.amount_minor !== b.amount_minor || a.currency !== b.currency
}

export function inspect(item: Item, review?: Review) {
  if (!review || review === 'checking') return { problem: 'Checking price and availability…' }
  if (review === 'failed') return { problem: 'Couldn’t verify this item. Select Refresh to try again.' }
  if (review === 'offline') return { problem: 'Offline. Price and stock are unconfirmed.' }
  if (review === 'missing') return { problem: 'No longer listed.' }
  const matches = review.variants.filter(v => v.listing_id === item.listingId || v.sku === item.sku)
  if (!matches.length) return { problem: 'This variant is no longer listed.' }
  const variant = matches[0]
  const current = itemFrom(review, variant)
  if (matches.length !== 1 || !sameOffer(item, current) || !validItem(current) ||
      variant.price.currency !== review.price.currency) return { problem: 'Listing details no longer match.' }
  const stock = presentDetailStock(variant.availability, false)
  const limit = stock.kind === 'in_stock' ? variant.availability?.available_quantity : undefined
  return { current, variant, limit, problem: limit ? undefined : stock.label }
}

export function remove(guest: Guest, list: List, id: string): Guest {
  return { ...guest, [list]: guest[list].filter(item => item.listingId !== id) }
}

// A single transaction handles both an increment and moving a saved listing.
// Failure leaves the original lists untouched.
export function addOne(guest: Guest, item: Item, review: Review, move = false) {
  const { current, limit, problem } = inspect(item, review)
  if (!current || !limit) return { error: problem }
  const saved = guest.saved.find(row => row.listingId === item.listingId)
  if (saved && !sameOffer(saved, item)) return { error: 'Remove the outdated listing from your wishlist first.' }
  const line = guest.bag.find(row => row.listingId === item.listingId)
  if (line && !sameOffer(line, current)) return { error: 'Remove the outdated listing from your bag first.' }
  if (priceChanged(item.seenPrice, current.seenPrice)) return { error: 'Price changed. Review the new price and try again.' }
  const quantity = (line?.quantity ?? 0) + 1
  if (quantity > limit) return { error: 'Available quantity reached.' }
  const next = { ...current, quantity }
  const bag = line ? guest.bag.map(row => row === line ? next : row) : [...guest.bag, next]
  return { guest: { ...(move ? remove(guest, 'saved', item.listingId) : guest), bag } }
}

// Every supported currency has two minor digits. Keep even large extended
// totals exact, including the final conversion to a localised string.
export function money(price: Price, amount = BigInt(price.amount_minor)) {
  const format = new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: price.currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  })
  return format.formatToParts(amount / 100n)
    .map(part => part.type === 'fraction' ? String(amount % 100n).padStart(2, '0') : part.value).join('')
}

export function subtotal(bag: Guest['bag'], reviews: Reviews) {
  let amount = 0n
  let price: Price | undefined
  for (const line of bag) {
    const { current, limit } = inspect(line, reviews.get(productIdentityKey(line)))
    if (!current || !limit || line.quantity > limit) return null
    if (price && price.currency !== current.seenPrice.currency) return null
    price = current.seenPrice
    amount += BigInt(price.amount_minor) * BigInt(line.quantity)
  }
  return price ? money(price, amount) : null
}
