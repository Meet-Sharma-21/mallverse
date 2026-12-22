import { isCurrencyCode, type Price, type ProductDetailResponse, type VariantSummary } from '../api/index.ts'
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
}>
export type Line = Item & Readonly<{ quantity: number }>
export type Guest = Readonly<{ version: 1; bag: readonly Line[]; saved: readonly Item[] }>
export type List = 'bag' | 'saved'
export type Review = ProductDetailResponse | 'checking' | 'missing' | 'failed' | 'offline'
export type Reviews = ReadonlyMap<string, Review>
export const guestKey = 'mallverse.shopping'
export const emptyGuest: Guest = { version: 1, bag: [], saved: [] }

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
      const { mall, store, code, listingId, sku, name, label, seenPrice: { amount_minor, currency } } = item
      return { mall, store, code, listingId, sku, name, label, seenPrice: { amount_minor, currency } }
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
  const format = new Intl.NumberFormat('en-IN', { style: 'currency', currency: price.currency })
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
