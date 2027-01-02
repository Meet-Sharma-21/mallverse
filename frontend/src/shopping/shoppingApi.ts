import { isCurrencyCode, isMediaKind, isSafeAssetKey, type CurrencyCode, type MediaSummary, type Price } from '../api/index.ts'
import { requestApi } from '../api/transport.ts'
import { formatCountdown, isUuid, mergeSignal, parseRetryAfterSeconds } from '../account/otp.ts'

export const MAX_BAG_ITEMS = 50
export const MAX_ITEM_QUANTITY = 20
export const MAX_WISHLIST_ITEMS = 100
export const MAX_SAFE_INT = 9_007_199_254_740_991
export const MAX_REQUEST_BYTES = 8192
export const DEFAULT_ITEM_OP_TTL_SECONDS = 120
export const DEFAULT_MERGE_TTL_SECONDS = 3600
export const SHOPPING_REQUEST_TIMEOUT_MS = 10_000

const EXACT_NON_NEG_INT_RE = /^(?:0|[1-9][0-9]*)$/
const MERGE_CONTEXT_RE = /^[a-f0-9]{64}$/
const BASE_PATH = '/api/v1/account/shopping'

export type ExactMoney = Readonly<{
  amount_minor: string
  currency: CurrencyCode
}>

export type ShoppingStoreRef = Readonly<{
  slug: string
  name: string
  floor_code: string
}>

export type ShoppingAvailability = Readonly<{
  in_stock: boolean
  available_quantity: number
}>

export type ShoppingBagStatus = 'available' | 'price_changed' | 'exceeds_stock' | 'out_of_stock' | 'unavailable'
export type ShoppingWishlistStatus = 'available' | 'out_of_stock' | 'unavailable'
export type SubtotalStatus = 'empty' | 'ready' | 'incomplete' | 'mixed_currency'

export type ShoppingBagItem = Readonly<{
  listing_id: string
  mall_slug: string | null
  store: ShoppingStoreRef | null
  product_code: string | null
  name: string | null
  sku: string | null
  label: string | null
  primary_media: MediaSummary | null
  quantity: number
  unit_price: Price | null
  added_unit_price: Price
  price_changed: boolean
  availability: ShoppingAvailability | null
  line_total: ExactMoney | null
  status: ShoppingBagStatus
}>

export type ShoppingWishlistItem = Readonly<{
  listing_id: string
  mall_slug: string | null
  store: ShoppingStoreRef | null
  product_code: string | null
  name: string | null
  sku: string | null
  label: string | null
  primary_media: MediaSummary | null
  unit_price: Price | null
  availability: ShoppingAvailability | null
  status: ShoppingWishlistStatus
}>

export type ShoppingLimits = Readonly<{
  max_bag_items: number
  max_item_quantity: number
  max_wishlist_items: number
}>

export type ShoppingRetryWindows = Readonly<{
  item_operation: number
  guest_merge: number
}>

export type ShoppingSummary = Readonly<{
  bag_line_count: number
  bag_unit_count: number
  wishlist_count: number
  subtotal: ExactMoney | null
  subtotal_status: SubtotalStatus
  is_estimate: true
}>

export type ShoppingSnapshot = Readonly<{
  revision: number
  limits: ShoppingLimits
  retry_windows_seconds: ShoppingRetryWindows
  summary: ShoppingSummary
  bag: readonly ShoppingBagItem[]
  wishlist: readonly ShoppingWishlistItem[]
}>

export type ShoppingGetSnapshot = ShoppingSnapshot & Readonly<{
  merge_context: string
}>

export type OperationReceipt = Readonly<{
  listing_id: string
  outcome: 'added' | 'incremented'
  applied_quantity: number
}>

export type ProtectedOperationInfo = Readonly<{
  key: string
  kind: 'bag_add' | 'wishlist_move'
  revision: number
  receipt: OperationReceipt
}>

export type ProtectedOperationResponse = ShoppingSnapshot & Readonly<{
  replayed: boolean
  operation: ProtectedOperationInfo
}>

export type MergeBagEntry = Readonly<{
  listing_id: string
  quantity: number
}>

export type MergeReceiptBagEntry = Readonly<{
  listing_id: string
  applied_quantity: number
}>

export type MergeReceiptAdjustedEntry = Readonly<{
  listing_id: string
  reason: string
  requested_quantity: number
  applied_quantity: number
}>

export type MergeReceiptUnavailableEntry = Readonly<{
  list: 'bag' | 'wishlist'
  listing_id: string
  reason: string
}>

export type MergeReceiptUnknownEntry = Readonly<{
  list: 'bag' | 'wishlist'
  listing_id: string
}>

export type MergeReceipt = Readonly<{
  policy: 'max'
  original_revision: number
  accepted: Readonly<{
    bag: readonly MergeReceiptBagEntry[]
    wishlist: readonly string[]
  }>
  already_represented: Readonly<{
    bag: readonly MergeReceiptBagEntry[]
    wishlist: readonly string[]
  }>
  adjusted: readonly MergeReceiptAdjustedEntry[]
  unavailable: readonly MergeReceiptUnavailableEntry[]
  unknown_listings: readonly MergeReceiptUnknownEntry[]
  overflow: Readonly<{
    bag: readonly MergeBagEntry[]
    wishlist: readonly string[]
  }>
}>

export type MergeResponse = ShoppingSnapshot & Readonly<{
  replayed: boolean
  merge_id: string
  receipt: MergeReceipt
}>

export type BagAddPayload = Readonly<{
  listing_id: string
  operation_key: string
  expected_revision: number
  quantity?: number
  expected_unit_price?: Price
}>

export type BagUpdatePayload = Readonly<{
  quantity: number
  expected_revision: number
  expected_unit_price?: Price
}>

export type WishlistAddPayload = Readonly<{
  listing_id: string
  expected_revision: number
}>

export type WishlistMovePayload = Readonly<{
  operation_key: string
  expected_revision: number
}>

export type MergePayload = Readonly<{
  merge_id: string
  merge_context: string
  expected_revision: number
  bag: readonly MergeBagEntry[]
  wishlist: readonly string[]
}>

export type ShoppingErrorCode =
  | 'authentication_required'
  | 'origin_denied'
  | 'csrf_failed'
  | 'listing_not_found'
  | 'bag_item_not_found'
  | 'wishlist_item_not_found'
  | 'listing_unavailable'
  | 'insufficient_stock'
  | 'quantity_limit'
  | 'bag_limit'
  | 'wishlist_limit'
  | 'revision_conflict'
  | 'idempotency_conflict'
  | 'operation_expired'
  | 'price_conflict'
  | 'merge_context_changed'
  | 'rate_limited'
  | 'operation_capacity'
  | 'invalid_request'
  | 'request_too_large'
  | 'service_not_ready'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'invalid_response'

export type ShoppingFailure = Readonly<{
  ok: false
  status: number
  code: ShoppingErrorCode
  retryAfterSeconds?: number
  message: string
  requestId: string | null
}>

export type ShoppingResult<T> =
  | Readonly<{ ok: true; data: T }>
  | ShoppingFailure

export type ShoppingApiClient = Readonly<{
  getSnapshot: (signal?: AbortSignal) => Promise<ShoppingResult<ShoppingGetSnapshot>>
  addBagItem: (payload: BagAddPayload, signal?: AbortSignal) => Promise<ShoppingResult<ProtectedOperationResponse>>
  updateBagItem: (listingId: string, payload: BagUpdatePayload, signal?: AbortSignal) => Promise<ShoppingResult<ShoppingSnapshot>>
  removeBagItem: (listingId: string, expectedRevision: number, signal?: AbortSignal) => Promise<ShoppingResult<ShoppingSnapshot>>
  addWishlistItem: (payload: WishlistAddPayload, signal?: AbortSignal) => Promise<ShoppingResult<ShoppingSnapshot>>
  removeWishlistItem: (listingId: string, expectedRevision: number, signal?: AbortSignal) => Promise<ShoppingResult<ShoppingSnapshot>>
  moveWishlistToBag: (listingId: string, payload: WishlistMovePayload, signal?: AbortSignal) => Promise<ShoppingResult<ProtectedOperationResponse>>
  merge: (payload: MergePayload, signal?: AbortSignal) => Promise<ShoppingResult<MergeResponse>>
}>

const KNOWN_ERROR_CODES = new Set<ShoppingErrorCode>([
  'authentication_required',
  'origin_denied',
  'csrf_failed',
  'listing_not_found',
  'bag_item_not_found',
  'wishlist_item_not_found',
  'listing_unavailable',
  'insufficient_stock',
  'quantity_limit',
  'bag_limit',
  'wishlist_limit',
  'revision_conflict',
  'idempotency_conflict',
  'operation_expired',
  'price_conflict',
  'merge_context_changed',
  'rate_limited',
  'operation_capacity',
  'invalid_request',
  'request_too_large',
  'service_not_ready',
])

const BAG_STATUSES = new Set<ShoppingBagStatus>([
  'available',
  'price_changed',
  'exceeds_stock',
  'out_of_stock',
  'unavailable',
])

const WISHLIST_STATUSES = new Set<ShoppingWishlistStatus>([
  'available',
  'out_of_stock',
  'unavailable',
])

const SUBTOTAL_STATUSES = new Set<SubtotalStatus>([
  'empty',
  'ready',
  'incomplete',
  'mixed_currency',
])

const utf8Encoder = new TextEncoder()

export function normalizeListingId(id: string): string {
  return id.toLowerCase()
}

export function isMergeContext(value: unknown): value is string {
  return typeof value === 'string' && MERGE_CONTEXT_RE.test(value)
}

export function generateOperationKey(): string | null {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj || typeof cryptoObj.randomUUID !== 'function') return null
  return cryptoObj.randomUUID().toLowerCase()
}

export function formatExactMoney(moneyValue: ExactMoney | Price): string {
  const amount = typeof moneyValue.amount_minor === 'string'
    ? BigInt(moneyValue.amount_minor)
    : BigInt(moneyValue.amount_minor)
  const format = new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: moneyValue.currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  })
  return format.formatToParts(amount / 100n)
    .map(part => part.type === 'fraction' ? String(amount % 100n).padStart(2, '0') : part.value)
    .join('')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isSafeInt(value: unknown, min = 0, max = MAX_SAFE_INT): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function parsePrice(value: unknown): Price | null {
  if (!isPlainRecord(value)) return null
  if (!isSafeInt(value.amount_minor, 0, MAX_SAFE_INT)) return null
  if (!isCurrencyCode(value.currency)) return null
  return { amount_minor: value.amount_minor, currency: value.currency }
}

function parseExactMoney(value: unknown): ExactMoney | null {
  if (!isPlainRecord(value)) return null
  if (typeof value.amount_minor !== 'string' || value.amount_minor.length > 19 || !EXACT_NON_NEG_INT_RE.test(value.amount_minor)) return null
  if (!isCurrencyCode(value.currency)) return null
  return { amount_minor: value.amount_minor, currency: value.currency }
}

function parseStoreRef(value: unknown): ShoppingStoreRef | null {
  if (!isPlainRecord(value)) return null
  if (!isNonEmptyString(value.slug) || !isNonEmptyString(value.name) || !isNonEmptyString(value.floor_code)) {
    return null
  }
  return { slug: value.slug, name: value.name, floor_code: value.floor_code }
}

function parseAvailability(value: unknown): ShoppingAvailability | null {
  if (!isPlainRecord(value)) return null
  if (typeof value.in_stock !== 'boolean' || !isSafeInt(value.available_quantity, 0, MAX_SAFE_INT)) {
    return null
  }
  if (value.in_stock !== (value.available_quantity > 0)) return null
  return { in_stock: value.in_stock, available_quantity: value.available_quantity }
}

function parseMedia(value: unknown): MediaSummary | null {
  if (value === null) return null
  if (!isPlainRecord(value)) return null
  if (!isMediaKind(value.kind)) return null
  if (!isSafeAssetKey(value.asset_key)) return null
  if (!isNonEmptyString(value.licence_ref)) return null
  if (value.alt_text !== null && typeof value.alt_text !== 'string') return null
  if (!isSafeInt(value.sort_order, 0, MAX_SAFE_INT)) return null
  return {
    kind: value.kind,
    asset_key: value.asset_key,
    licence_ref: value.licence_ref,
    alt_text: value.alt_text,
    sort_order: value.sort_order,
  }
}

function parseBagItem(value: unknown): ShoppingBagItem | null {
  if (!isPlainRecord(value)) return null
  if (!isUuid(value.listing_id)) return null
  if (!isSafeInt(value.quantity, 1, MAX_ITEM_QUANTITY)) return null
  const addedUnitPrice = parsePrice(value.added_unit_price)
  if (!addedUnitPrice) return null
  if (typeof value.price_changed !== 'boolean') return null
  if (typeof value.status !== 'string' || !BAG_STATUSES.has(value.status as ShoppingBagStatus)) return null
  const status = value.status as ShoppingBagStatus

  if (status === 'unavailable') {
    if (value.mall_slug !== null || value.store !== null || value.product_code !== null ||
        value.name !== null || value.sku !== null || value.label !== null ||
        value.primary_media !== null || value.unit_price !== null ||
        value.availability !== null || value.line_total !== null || value.price_changed !== false) {
      return null
    }
    return {
      listing_id: normalizeListingId(value.listing_id),
      mall_slug: null,
      store: null,
      product_code: null,
      name: null,
      sku: null,
      label: null,
      primary_media: null,
      quantity: value.quantity,
      unit_price: null,
      added_unit_price: addedUnitPrice,
      price_changed: false,
      availability: null,
      line_total: null,
      status,
    }
  }

  const store = parseStoreRef(value.store)
  const unitPrice = parsePrice(value.unit_price)
  const availability = parseAvailability(value.availability)
  const lineTotal = value.line_total === null ? null : parseExactMoney(value.line_total)
  if (!isNonEmptyString(value.mall_slug) || !store || !isNonEmptyString(value.product_code) ||
      !isNonEmptyString(value.name) || !isNonEmptyString(value.sku) || !isNonEmptyString(value.label) ||
      !unitPrice || !availability || (value.line_total !== null && !lineTotal)) {
    return null
  }
  const media = value.primary_media === null ? null : parseMedia(value.primary_media)
  if (value.primary_media !== null && !media) return null
  if (status === 'out_of_stock' && (availability.available_quantity !== 0 || lineTotal !== null)) return null
  if (status === 'exceeds_stock' && (availability.available_quantity === 0 || value.quantity <= availability.available_quantity || !lineTotal)) return null
  if (status !== 'out_of_stock' && (!lineTotal || lineTotal.currency !== unitPrice.currency)) return null
  const priceChanged = unitPrice.amount_minor !== addedUnitPrice.amount_minor || unitPrice.currency !== addedUnitPrice.currency
  if (value.price_changed !== priceChanged ||
      (lineTotal && BigInt(lineTotal.amount_minor) !== BigInt(unitPrice.amount_minor) * BigInt(value.quantity)) ||
      ((status === 'available' || status === 'price_changed') &&
        (value.quantity > availability.available_quantity || (status === 'price_changed') !== priceChanged))) return null

  return {
    listing_id: normalizeListingId(value.listing_id),
    mall_slug: value.mall_slug,
    store,
    product_code: value.product_code,
    name: value.name,
    sku: value.sku,
    label: value.label,
    primary_media: media,
    quantity: value.quantity,
    unit_price: unitPrice,
    added_unit_price: addedUnitPrice,
    price_changed: value.price_changed,
    availability,
    line_total: lineTotal,
    status,
  }
}

function parseWishlistItem(value: unknown): ShoppingWishlistItem | null {
  if (!isPlainRecord(value)) return null
  if (!isUuid(value.listing_id)) return null
  if (typeof value.status !== 'string' || !WISHLIST_STATUSES.has(value.status as ShoppingWishlistStatus)) return null
  const status = value.status as ShoppingWishlistStatus

  if (status === 'unavailable') {
    if (value.mall_slug !== null || value.store !== null || value.product_code !== null ||
        value.name !== null || value.sku !== null || value.label !== null ||
        value.primary_media !== null || value.unit_price !== null || value.availability !== null) {
      return null
    }
    return {
      listing_id: normalizeListingId(value.listing_id),
      mall_slug: null,
      store: null,
      product_code: null,
      name: null,
      sku: null,
      label: null,
      primary_media: null,
      unit_price: null,
      availability: null,
      status,
    }
  }

  const store = parseStoreRef(value.store)
  const unitPrice = parsePrice(value.unit_price)
  const availability = parseAvailability(value.availability)
  if (!isNonEmptyString(value.mall_slug) || !store || !isNonEmptyString(value.product_code) ||
      !isNonEmptyString(value.name) || !isNonEmptyString(value.sku) || !isNonEmptyString(value.label) ||
      !unitPrice || !availability) {
    return null
  }
  const media = value.primary_media === null ? null : parseMedia(value.primary_media)
  if (value.primary_media !== null && !media) return null
  if (availability.in_stock !== (status === 'available')) return null

  return {
    listing_id: normalizeListingId(value.listing_id),
    mall_slug: value.mall_slug,
    store,
    product_code: value.product_code,
    name: value.name,
    sku: value.sku,
    label: value.label,
    primary_media: media,
    unit_price: unitPrice,
    availability,
    status,
  }
}

export function parseShoppingSnapshot(payload: unknown): ShoppingSnapshot | null {
  if (!isPlainRecord(payload)) return null
  if (!isSafeInt(payload.revision, 0, MAX_SAFE_INT)) return null
  if (!isPlainRecord(payload.limits) || !isPlainRecord(payload.retry_windows_seconds) || !isPlainRecord(payload.summary)) {
    return null
  }
  const { max_bag_items, max_item_quantity, max_wishlist_items } = payload.limits
  if (!isSafeInt(max_bag_items, 1, MAX_BAG_ITEMS) || !isSafeInt(max_item_quantity, 1, MAX_ITEM_QUANTITY) || !isSafeInt(max_wishlist_items, 1, MAX_WISHLIST_ITEMS)) {
    return null
  }
  const { item_operation, guest_merge } = payload.retry_windows_seconds
  if (!isSafeInt(item_operation, 1, DEFAULT_ITEM_OP_TTL_SECONDS) || !isSafeInt(guest_merge, 1, DEFAULT_MERGE_TTL_SECONDS)) {
    return null
  }
  if (!Array.isArray(payload.bag) || !Array.isArray(payload.wishlist)) return null

  const seenBag = new Set<string>()
  const bag: ShoppingBagItem[] = []
  let unitCount = 0
  for (const rawItem of payload.bag) {
    const parsed = parseBagItem(rawItem)
    if (!parsed || seenBag.has(parsed.listing_id)) return null
    seenBag.add(parsed.listing_id)
    unitCount += parsed.quantity
    bag.push(parsed)
  }

  const seenWishlist = new Set<string>()
  const wishlist: ShoppingWishlistItem[] = []
  for (const rawItem of payload.wishlist) {
    const parsed = parseWishlistItem(rawItem)
    if (!parsed || seenWishlist.has(parsed.listing_id)) return null
    seenWishlist.add(parsed.listing_id)
    wishlist.push(parsed)
  }

  const summary = payload.summary
  if (!isSafeInt(summary.bag_line_count, 0, max_bag_items) ||
      !isSafeInt(summary.bag_unit_count, 0, max_bag_items * max_item_quantity) ||
      !isSafeInt(summary.wishlist_count, 0, max_wishlist_items) ||
      summary.bag_line_count !== bag.length ||
      summary.bag_unit_count !== unitCount ||
      summary.wishlist_count !== wishlist.length ||
      summary.is_estimate !== true ||
      typeof summary.subtotal_status !== 'string' ||
      !SUBTOTAL_STATUSES.has(summary.subtotal_status as SubtotalStatus)) {
    return null
  }
  const subtotalStatus = summary.subtotal_status as SubtotalStatus
  const subtotal = summary.subtotal === null ? null : parseExactMoney(summary.subtotal)
  const currencies = new Set(bag.map(item => item.unit_price?.currency))
  const expectedStatus = bag.length === 0 ? 'empty'
    : bag.some(item => item.status !== 'available' && item.status !== 'price_changed') ? 'incomplete'
    : currencies.size !== 1 ? 'mixed_currency' : 'ready'
  if (subtotalStatus !== expectedStatus) return null
  if (subtotalStatus === 'ready') {
    const exact = bag.reduce((total, item) => total + BigInt(item.line_total!.amount_minor), 0n)
    if (!subtotal || subtotal.currency !== bag[0].unit_price?.currency || BigInt(subtotal.amount_minor) !== exact) return null
  } else if (summary.subtotal !== null) return null

  return {
    revision: payload.revision,
    limits: { max_bag_items, max_item_quantity, max_wishlist_items },
    retry_windows_seconds: { item_operation, guest_merge },
    summary: {
      bag_line_count: summary.bag_line_count,
      bag_unit_count: summary.bag_unit_count,
      wishlist_count: summary.wishlist_count,
      subtotal,
      subtotal_status: subtotalStatus,
      is_estimate: true,
    },
    bag,
    wishlist,
  }
}

export function parseShoppingGetSnapshot(payload: unknown): ShoppingGetSnapshot | null {
  if (!isPlainRecord(payload)) return null
  if (!isMergeContext(payload.merge_context)) return null
  const base = parseShoppingSnapshot(payload)
  if (!base) return null
  return { ...base, merge_context: payload.merge_context }
}

export function parseProtectedOperationResponse(
  payload: unknown,
  expectedKind: 'bag_add' | 'wishlist_move',
): ProtectedOperationResponse | null {
  if (!isPlainRecord(payload) || typeof payload.replayed !== 'boolean' || !isPlainRecord(payload.operation)) {
    return null
  }
  const base = parseShoppingSnapshot(payload)
  if (!base) return null
  const { key, kind, revision, receipt } = payload.operation
  if (!isUuid(key) || kind !== expectedKind || !isSafeInt(revision, 0, MAX_SAFE_INT) || !isPlainRecord(receipt)) {
    return null
  }
  if (revision > base.revision || (!payload.replayed && revision !== base.revision)) return null
  if (!isUuid(receipt.listing_id) ||
      (receipt.outcome !== 'added' && receipt.outcome !== 'incremented') ||
      !isSafeInt(receipt.applied_quantity, 1, base.limits.max_item_quantity)) {
    return null
  }
  return {
    ...base,
    replayed: payload.replayed,
    operation: {
      key: normalizeListingId(key),
      kind: expectedKind,
      revision,
      receipt: {
        listing_id: normalizeListingId(receipt.listing_id),
        outcome: receipt.outcome,
        applied_quantity: receipt.applied_quantity,
      },
    },
  }
}

function parseReceiptBagEntries(value: unknown, maxQty: number): readonly MergeReceiptBagEntry[] | null {
  if (!Array.isArray(value)) return null
  const out: MergeReceiptBagEntry[] = []
  for (const raw of value) {
    if (!isPlainRecord(raw) || !isUuid(raw.listing_id) || !isSafeInt(raw.applied_quantity, 1, maxQty)) return null
    out.push({ listing_id: normalizeListingId(raw.listing_id), applied_quantity: raw.applied_quantity })
  }
  return out
}

function parseUuidList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const raw of value) {
    if (!isUuid(raw)) return null
    out.push(normalizeListingId(raw))
  }
  return out
}

function parseOverflowBag(value: unknown, maxQty: number): readonly MergeBagEntry[] | null {
  if (!Array.isArray(value)) return null
  const out: MergeBagEntry[] = []
  for (const raw of value) {
    if (!isPlainRecord(raw) || !isUuid(raw.listing_id) || !isSafeInt(raw.quantity, 1, maxQty)) return null
    out.push({ listing_id: normalizeListingId(raw.listing_id), quantity: raw.quantity })
  }
  return out
}

export function parseMergeReceipt(value: unknown, maxQty = MAX_ITEM_QUANTITY): MergeReceipt | null {
  if (!isPlainRecord(value)) return null
  if (value.policy !== 'max' || !isSafeInt(value.original_revision, 0, MAX_SAFE_INT)) return null
  if (!isPlainRecord(value.accepted) || !isPlainRecord(value.already_represented) || !isPlainRecord(value.overflow)) {
    return null
  }
  const acceptedBag = parseReceiptBagEntries(value.accepted.bag, maxQty)
  const acceptedWishlist = parseUuidList(value.accepted.wishlist)
  const alreadyBag = parseReceiptBagEntries(value.already_represented.bag, maxQty)
  const alreadyWishlist = parseUuidList(value.already_represented.wishlist)
  const overflowBag = parseOverflowBag(value.overflow.bag, maxQty)
  const overflowWishlist = parseUuidList(value.overflow.wishlist)
  if (!acceptedBag || !acceptedWishlist || !alreadyBag || !alreadyWishlist || !overflowBag || !overflowWishlist) {
    return null
  }
  if (!Array.isArray(value.adjusted) || !Array.isArray(value.unavailable) || !Array.isArray(value.unknown_listings)) {
    return null
  }
  const adjusted: MergeReceiptAdjustedEntry[] = []
  for (const raw of value.adjusted) {
    if (!isPlainRecord(raw) || !isUuid(raw.listing_id) || !isNonEmptyString(raw.reason) ||
        !isSafeInt(raw.requested_quantity, 1, maxQty) || !isSafeInt(raw.applied_quantity, 1, maxQty)) {
      return null
    }
    adjusted.push({
      listing_id: normalizeListingId(raw.listing_id),
      reason: raw.reason,
      requested_quantity: raw.requested_quantity,
      applied_quantity: raw.applied_quantity,
    })
  }
  const unavailable: MergeReceiptUnavailableEntry[] = []
  for (const raw of value.unavailable) {
    if (!isPlainRecord(raw) || (raw.list !== 'bag' && raw.list !== 'wishlist') ||
        !isUuid(raw.listing_id) || !isNonEmptyString(raw.reason)) {
      return null
    }
    unavailable.push({ list: raw.list, listing_id: normalizeListingId(raw.listing_id), reason: raw.reason })
  }
  const unknownListings: MergeReceiptUnknownEntry[] = []
  for (const raw of value.unknown_listings) {
    if (!isPlainRecord(raw) || (raw.list !== 'bag' && raw.list !== 'wishlist') || !isUuid(raw.listing_id)) {
      return null
    }
    unknownListings.push({ list: raw.list, listing_id: normalizeListingId(raw.listing_id) })
  }

  return {
    policy: 'max',
    original_revision: value.original_revision,
    accepted: { bag: acceptedBag, wishlist: acceptedWishlist },
    already_represented: { bag: alreadyBag, wishlist: alreadyWishlist },
    adjusted,
    unavailable,
    unknown_listings: unknownListings,
    overflow: { bag: overflowBag, wishlist: overflowWishlist },
  }
}

export function parseMergeResponse(payload: unknown): MergeResponse | null {
  if (!isPlainRecord(payload) || typeof payload.replayed !== 'boolean' || !isUuid(payload.merge_id)) {
    return null
  }
  const base = parseShoppingSnapshot(payload)
  if (!base) return null
  const receipt = parseMergeReceipt(payload.receipt, base.limits.max_item_quantity)
  if (!receipt || receipt.original_revision > base.revision ||
      (!payload.replayed && receipt.original_revision !== base.revision)) return null
  return {
    ...base,
    replayed: payload.replayed,
    merge_id: normalizeListingId(payload.merge_id),
    receipt,
  }
}

function matchOperation(json: unknown, kind: 'bag_add' | 'wishlist_move', key: string, listingId: string) {
  const result = parseProtectedOperationResponse(json, kind)
  return result && result.operation.key === normalizeListingId(key) &&
    result.operation.receipt.listing_id === normalizeListingId(listingId) ? result : null
}

function matchMerge(json: unknown, payload: MergePayload): MergeResponse | null {
  const result = parseMergeResponse(json)
  if (!result || result.merge_id !== normalizeListingId(payload.merge_id)) return null
  const bag = new Map(payload.bag.map(entry => [normalizeListingId(entry.listing_id), entry.quantity]))
  const wishlist = new Set(payload.wishlist.map(normalizeListingId))
  const { receipt } = result
  for (const item of [...receipt.accepted.bag, ...receipt.already_represented.bag]) {
    const quantity = bag.get(item.listing_id)
    if (quantity === undefined || item.applied_quantity < quantity) return null
    bag.delete(item.listing_id)
  }
  for (const item of receipt.adjusted) {
    if (bag.get(item.listing_id) !== item.requested_quantity || item.applied_quantity >= item.requested_quantity) return null
    bag.delete(item.listing_id)
  }
  for (const item of receipt.overflow.bag) {
    if (bag.get(item.listing_id) !== item.quantity) return null
    bag.delete(item.listing_id)
  }
  for (const id of [...receipt.accepted.wishlist, ...receipt.already_represented.wishlist, ...receipt.overflow.wishlist]) {
    if (!wishlist.delete(id)) return null
  }
  for (const item of [...receipt.unavailable, ...receipt.unknown_listings]) {
    if (!(item.list === 'bag' ? bag : wishlist).delete(item.listing_id)) return null
  }
  return bag.size === 0 && wishlist.size === 0 ? result : null
}

function defaultMessageFor(code: ShoppingErrorCode, retryAfterSeconds?: number): string {
  switch (code) {
    case 'authentication_required':
      return 'Your session ended. Sign in again to continue.'
    case 'origin_denied':
    case 'csrf_failed':
      return 'This request couldn’t be verified. Reload the page and try again.'
    case 'listing_not_found':
    case 'bag_item_not_found':
    case 'wishlist_item_not_found':
      return 'That item is no longer available. Your list has been refreshed.'
    case 'listing_unavailable':
      return 'This item is currently unavailable.'
    case 'insufficient_stock':
      return 'Not enough stock is currently available.'
    case 'quantity_limit':
      return 'You can keep up to 20 units of this item.'
    case 'bag_limit':
      return 'You can keep up to 50 different items in your bag.'
    case 'wishlist_limit':
      return 'You can save up to 100 items in your wishlist.'
    case 'revision_conflict':
      return 'Your bag changed elsewhere. Review the latest items and try again.'
    case 'idempotency_conflict':
      return 'We couldn’t match this update to an earlier request. Refresh and try again.'
    case 'operation_expired':
      return 'That action timed out before it could be confirmed. Refresh and try again.'
    case 'price_conflict':
      return 'The price changed. Review the updated amount before continuing.'
    case 'merge_context_changed':
      return 'Your sign-in changed. Review your saved browser items before merging.'
    case 'rate_limited':
      return retryAfterSeconds
        ? `Too many updates. Try again in ${formatCountdown(retryAfterSeconds)}.`
        : 'Too many updates right now. Please wait a moment and try again.'
    case 'operation_capacity':
      return retryAfterSeconds
        ? `Too many recent changes. Try again in ${formatCountdown(retryAfterSeconds)}.`
        : 'Too many recent changes. Please wait a moment and try again.'
    case 'request_too_large':
      return 'Too many items to sync at once. Try removing a few items first.'
    case 'invalid_request':
      return 'We couldn’t process that request. Refresh and try again.'
    case 'service_not_ready':
      return 'Your account bag is temporarily unavailable. Please try again shortly.'
    case 'timeout':
      return 'The request took too long to confirm. Check your connection and try again.'
    case 'network':
      return 'We couldn’t reach your account bag. Check your connection and try again.'
    case 'invalid_response':
      return 'We received an unexpected response. Refresh and try again.'
    case 'aborted':
      return ''
  }
}

async function parseFailure(response: Response): Promise<ShoppingFailure> {
  const { status } = response
  const requestId = response.headers.get('X-Request-ID')
  const retryAfterSeconds = status === 429 ? parseRetryAfterSeconds(response.headers.get('Retry-After')) : undefined
  let code: ShoppingErrorCode | undefined
  try {
    const json = await response.json() as Record<string, unknown>
    if (typeof json?.code === 'string' && KNOWN_ERROR_CODES.has(json.code as ShoppingErrorCode)) {
      code = json.code as ShoppingErrorCode
    }
  } catch {
    // Non-JSON or empty error response falls back to status mapping below.
  }

  if (!code) {
    if (status === 401) code = 'authentication_required'
    else if (status === 403) code = 'csrf_failed'
    else if (status === 404) code = 'listing_not_found'
    else if (status === 409) code = 'revision_conflict'
    else if (status === 413) code = 'request_too_large'
    else if (status === 429) code = 'rate_limited'
    else if (status === 411 || status === 415 || status === 422) code = 'invalid_request'
    else if (status >= 500) code = 'service_not_ready'
    else code = 'invalid_response'
  }

  return {
    ok: false,
    status,
    code,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    message: defaultMessageFor(code, retryAfterSeconds),
    requestId: requestId || null,
  }
}

function invalidResponseFailure(requestId: string | null = null): ShoppingFailure {
  return {
    ok: false,
    status: 0,
    code: 'invalid_response',
    message: defaultMessageFor('invalid_response'),
    requestId,
  }
}

function listingPath(prefix: 'bag' | 'wishlist', listingId: string, suffix = ''): string | null {
  if (!isUuid(listingId)) return null
  return `${BASE_PATH}/${prefix}/items/${encodeURIComponent(normalizeListingId(listingId))}${suffix}`
}

async function sendShoppingRequest<T>(
  fetcher: typeof fetch,
  path: string,
  options: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    body?: unknown
    parse: (json: unknown) => T | null
    signal?: AbortSignal
  },
): Promise<ShoppingResult<T>> {
  const isMutation = options.method !== 'GET'
  let serialized: string | undefined
  if (options.body !== undefined) {
    serialized = JSON.stringify(options.body)
    if (utf8Encoder.encode(serialized).byteLength > MAX_REQUEST_BYTES) {
      return {
        ok: false,
        status: 413,
        code: 'request_too_large',
        message: defaultMessageFor('request_too_large'),
        requestId: null,
      }
    }
  }

  const merged = mergeSignal(options.signal, SHOPPING_REQUEST_TIMEOUT_MS)
  try {
    const response = await requestApi(fetcher, path, {
      method: options.method,
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: merged.signal,
      headers: {
        Accept: 'application/json, application/problem+json',
        ...(isMutation ? { 'X-MallVerse-CSRF': '1' } : {}),
        ...(serialized !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: serialized,
    })

    if (response.status !== 200) {
      return await parseFailure(response)
    }

    let json: unknown
    try {
      json = await response.json()
    } catch {
      return invalidResponseFailure(response.headers.get('X-Request-ID'))
    }
    const parsed = options.parse(json)
    if (!parsed) {
      return invalidResponseFailure(response.headers.get('X-Request-ID'))
    }
    return { ok: true, data: parsed }
  } catch {
    if (options.signal?.aborted) {
      return { ok: false, status: 0, code: 'aborted', message: '', requestId: null }
    }
    if (merged.signal.aborted) {
      return { ok: false, status: 0, code: 'timeout', message: defaultMessageFor('timeout'), requestId: null }
    }
    return { ok: false, status: 0, code: 'network', message: defaultMessageFor('network'), requestId: null }
  } finally {
    merged.cleanup()
  }
}

export function createShoppingApi(fetcher: typeof fetch): ShoppingApiClient {
  return {
    getSnapshot(signal) {
      return sendShoppingRequest(fetcher, BASE_PATH, {
        method: 'GET',
        parse: parseShoppingGetSnapshot,
        signal,
      })
    },

    addBagItem(payload, signal) {
      if (!isUuid(payload.listing_id) || !isUuid(payload.operation_key) || !isSafeInt(payload.expected_revision, 0) ||
          (payload.quantity !== undefined && !isSafeInt(payload.quantity, 1, MAX_ITEM_QUANTITY)) ||
          (payload.expected_unit_price !== undefined && !parsePrice(payload.expected_unit_price))) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      const body: Record<string, unknown> = {
        listing_id: normalizeListingId(payload.listing_id),
        operation_key: normalizeListingId(payload.operation_key),
        expected_revision: payload.expected_revision,
      }
      if (payload.quantity !== undefined) body.quantity = payload.quantity
      if (payload.expected_unit_price !== undefined) {
        body.expected_unit_price = {
          amount_minor: payload.expected_unit_price.amount_minor,
          currency: payload.expected_unit_price.currency,
        }
      }
      return sendShoppingRequest(fetcher, `${BASE_PATH}/bag/items`, {
        method: 'POST',
        body,
        parse: json => matchOperation(json, 'bag_add', payload.operation_key, payload.listing_id),
        signal,
      })
    },

    updateBagItem(listingId, payload, signal) {
      const path = listingPath('bag', listingId)
      if (!path || !isSafeInt(payload.quantity, 1, MAX_ITEM_QUANTITY) || !isSafeInt(payload.expected_revision, 0) ||
          (payload.expected_unit_price !== undefined && !parsePrice(payload.expected_unit_price))) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      const body: Record<string, unknown> = {
        quantity: payload.quantity,
        expected_revision: payload.expected_revision,
      }
      if (payload.expected_unit_price !== undefined) {
        body.expected_unit_price = {
          amount_minor: payload.expected_unit_price.amount_minor,
          currency: payload.expected_unit_price.currency,
        }
      }
      return sendShoppingRequest(fetcher, path, {
        method: 'PATCH',
        body,
        parse: parseShoppingSnapshot,
        signal,
      })
    },

    removeBagItem(listingId, expectedRevision, signal) {
      if (!isSafeInt(expectedRevision, 0)) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      const path = listingPath('bag', listingId, `?expected_revision=${expectedRevision}`)
      if (!path) {
        return Promise.resolve({
          ok: false,
          status: 404,
          code: 'bag_item_not_found',
          message: defaultMessageFor('bag_item_not_found'),
          requestId: null,
        })
      }
      return sendShoppingRequest(fetcher, path, {
        method: 'DELETE',
        parse: parseShoppingSnapshot,
        signal,
      })
    },

    addWishlistItem(payload, signal) {
      if (!isUuid(payload.listing_id) || !isSafeInt(payload.expected_revision, 0)) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      return sendShoppingRequest(fetcher, `${BASE_PATH}/wishlist/items`, {
        method: 'POST',
        body: {
          listing_id: normalizeListingId(payload.listing_id),
          expected_revision: payload.expected_revision,
        },
        parse: parseShoppingSnapshot,
        signal,
      })
    },

    removeWishlistItem(listingId, expectedRevision, signal) {
      if (!isSafeInt(expectedRevision, 0)) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      const path = listingPath('wishlist', listingId, `?expected_revision=${expectedRevision}`)
      if (!path) {
        return Promise.resolve({
          ok: false,
          status: 404,
          code: 'wishlist_item_not_found',
          message: defaultMessageFor('wishlist_item_not_found'),
          requestId: null,
        })
      }
      return sendShoppingRequest(fetcher, path, {
        method: 'DELETE',
        parse: parseShoppingSnapshot,
        signal,
      })
    },

    moveWishlistToBag(listingId, payload, signal) {
      const path = listingPath('wishlist', listingId, '/move-to-bag')
      if (!path || !isUuid(payload.operation_key) || !isSafeInt(payload.expected_revision, 0)) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      return sendShoppingRequest(fetcher, path, {
        method: 'POST',
        body: {
          operation_key: normalizeListingId(payload.operation_key),
          expected_revision: payload.expected_revision,
        },
        parse: json => matchOperation(json, 'wishlist_move', payload.operation_key, listingId),
        signal,
      })
    },

    merge(payload, signal) {
      if (!isUuid(payload.merge_id) ||
          !isMergeContext(payload.merge_context) ||
          !isSafeInt(payload.expected_revision, 0) ||
          (payload.bag.length === 0 && payload.wishlist.length === 0) ||
          payload.bag.length > MAX_BAG_ITEMS ||
          payload.wishlist.length > MAX_WISHLIST_ITEMS ||
          payload.bag.some(item => !isUuid(item.listing_id) || !isSafeInt(item.quantity, 1, MAX_ITEM_QUANTITY)) ||
          payload.wishlist.some(id => !isUuid(id)) ||
          new Set(payload.bag.map(item => normalizeListingId(item.listing_id))).size !== payload.bag.length ||
          new Set(payload.wishlist.map(normalizeListingId)).size !== payload.wishlist.length) {
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'invalid_request',
          message: defaultMessageFor('invalid_request'),
          requestId: null,
        })
      }
      const bag = payload.bag.map(entry => ({
        listing_id: normalizeListingId(entry.listing_id),
        quantity: entry.quantity,
      }))
      const wishlist = payload.wishlist.map(id => normalizeListingId(id))
      return sendShoppingRequest(fetcher, `${BASE_PATH}/merge`, {
        method: 'POST',
        body: {
          merge_id: normalizeListingId(payload.merge_id),
          merge_context: payload.merge_context,
          expected_revision: payload.expected_revision,
          bag,
          wishlist,
        },
        parse: json => matchMerge(json, payload),
        signal,
      })
    },
  }
}
