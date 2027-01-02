import { getProductDetail, isApiError, type Price } from '../api/index.ts'
import { formatCountdown, isUuid } from '../account/otp.ts'
import { productIdentityKey } from '../commerce/productDetail.ts'
import {
  addOne,
  emptyGuest,
  parseGuestMergeMarker,
  reconcileGuestWithReceipt,
  remove,
  restoreGuest,
  sameOffer,
  type Guest,
  type GuestMergeMarker,
  type GuestMergeSnapshot,
  type Item,
  type Line,
  type List,
  type MergeReconciliationSummary,
  type Review,
  type Reviews,
} from './shopping.ts'
import {
  DEFAULT_ITEM_OP_TTL_SECONDS,
  DEFAULT_MERGE_TTL_SECONDS,
  formatExactMoney,
  generateOperationKey,
  MAX_BAG_ITEMS,
  MAX_ITEM_QUANTITY,
  MAX_WISHLIST_ITEMS,
  normalizeListingId,
  type MergePayload,
  type MergeReceipt,
  type ShoppingApiClient,
  type ShoppingBagItem,
  type ShoppingFailure,
  type ShoppingSnapshot,
} from './shoppingApi.ts'

export const GUEST_LOCK_NAME = 'mallverse.shopping.guest.v1'
export const SHOPPING_CHANNEL_NAME = 'mallverse-shopping'
const RETRY_SAFETY_MARGIN_MS = 5_000
const MIN_PASSIVE_REFRESH_INTERVAL_MS = 2_000
const STORAGE_WARNING = 'Storage unavailable. Changes will only last for this visit.'
const CORRUPTED_WARNING = 'Previous shopping data was unreadable or outdated. The stored list was left unchanged.'

export type ShoppingMode = 'checking' | 'guest' | 'auth-loading' | 'auth-ready' | 'auth-error'
export type AuthShoppingStatus = 'idle' | 'loading' | 'ready' | 'error'
export type MergeUiState =
  | 'idle'
  | 'merging'
  | 'needs-review'
  | 'interrupted'
  | 'locks-unavailable'
  | 'uncertain'
  | 'expired'

export type ShoppingFeedback = Readonly<{
  tone: 'info' | 'warning' | 'success'
  message: string
}>

export type PendingRetrySummary = Readonly<{
  kind: 'bag_add' | 'wishlist_move'
  listingId: string
  message: string
  expiresAtMs: number
}>

export type MergeViewState = Readonly<{
  state: MergeUiState
  guestBagCount: number
  guestWishlistCount: number
  message?: string
  summary?: MergeReconciliationSummary
  canRetrySameOperation: boolean
  canStartFreshMerge: boolean
  canDismiss: boolean
}>

export type AuthShoppingView = Readonly<{
  status: AuthShoppingStatus
  snapshot: ShoppingSnapshot | null
  error?: string
  syncing: boolean
  pending: boolean
  pendingKey: string | null
  offline: boolean
  feedback?: ShoppingFeedback
  retryBlockedUntilMs: number | null
  pendingRetryOp: PendingRetrySummary | null
  merge: MergeViewState
}>

export type ShoppingState = Readonly<{
  mode: ShoppingMode
  guest: Guest
  reviews: Reviews
  warning?: string
  auth: AuthShoppingView
}>

export type LockManagerLike = Readonly<{
  request: <T>(name: string, callback: () => Promise<T> | T) => Promise<T>
}>

export type BroadcastChannelLike = {
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  postMessage: (message: unknown) => void
  close: () => void
}

export type ShoppingStorage = Readonly<{
  read: () => string | null
  write: (raw: string) => void
  readMarker: () => string | null
  writeMarker: (raw: string) => void
  removeMarker: () => void
}>

export type ShoppingControllerOptions = Readonly<{
  storage: ShoppingStorage
  api: ShoppingApiClient
  fetchDetail?: typeof getProductDetail
  locks?: LockManagerLike | null
  createChannel?: () => BroadcastChannelLike | null
  generateKey?: () => string | null
  now?: () => number
  isOnline?: () => boolean
  onUnauthorized?: () => void
  sessionGuard?: Readonly<{
    canWrite: () => boolean
    run: <T>(work: () => Promise<T>) => Promise<T>
    checkCustomer: (id: string, signal: AbortSignal) => Promise<'match' | 'changed' | 'unavailable'>
  }>
}>

type FrozenItemOp =
  | Readonly<{
      kind: 'bag_add'
      listingId: string
      operationKey: string
      expectedRevision: number
      quantity: number
      expectedUnitPrice?: Price
      firstSentAtMs: number
      ttlMs: number
      sessionGen: number
      itemLabel: string
    }>
  | Readonly<{
      kind: 'wishlist_move'
      listingId: string
      operationKey: string
      expectedRevision: number
      firstSentAtMs: number
      ttlMs: number
      sessionGen: number
      itemLabel: string
    }>

type FrozenMergeOp = Readonly<{
  ticket: string
  payload: MergePayload
  frozenGuest: GuestMergeSnapshot
  unsubmittableCount: number
  firstSentAtMs: number
  ttlMs: number
  sessionGen: number
}>

type BindOptions = Readonly<{
  state: 'checking' | 'guest' | 'authenticated' | 'unavailable'
  interactiveSignIn?: boolean
  revalidate?: boolean
}>

function emptyMergeView(guest: Guest = emptyGuest): MergeViewState {
  return {
    state: 'idle',
    guestBagCount: guest.bag.length,
    guestWishlistCount: guest.saved.length,
    canRetrySameOperation: false,
    canStartFreshMerge: false,
    canDismiss: false,
  }
}

function emptyAuthView(guest: Guest = emptyGuest, offline = false): AuthShoppingView {
  return {
    status: 'idle',
    snapshot: null,
    syncing: false,
    pending: false,
    pendingKey: null,
    offline,
    retryBlockedUntilMs: null,
    pendingRetryOp: null,
    merge: emptyMergeView(guest),
  }
}

function hasUsableLocks(locks: LockManagerLike | null | undefined): locks is LockManagerLike {
  return !!locks && typeof locks.request === 'function'
}

function summarizeReceiptMessage(summary: MergeReconciliationSummary, unsubmittableCount: number): string {
  const parts: string[] = []
  const merged = summary.removedBag + summary.removedWishlist
  if (merged > 0) parts.push(`${merged} ${merged === 1 ? 'item' : 'items'} synced to your account.`)
  if (summary.keptAdjusted > 0) {
    parts.push(`${summary.keptAdjusted} ${summary.keptAdjusted === 1 ? 'item was' : 'items were'} only partly added due to available stock and stayed in your browser list.`)
  }
  if (summary.keptUnavailable > 0) {
    parts.push(`${summary.keptUnavailable} unavailable ${summary.keptUnavailable === 1 ? 'item stayed' : 'items stayed'} in your browser list.`)
  }
  if (summary.keptUnknown > 0 || unsubmittableCount > 0) {
    const count = summary.keptUnknown + unsubmittableCount
    parts.push(`${count} unrecognised ${count === 1 ? 'item stayed' : 'items stayed'} in your browser list.`)
  }
  if (summary.keptOverflow > 0) {
    parts.push(`${summary.keptOverflow} ${summary.keptOverflow === 1 ? 'item' : 'items'} couldn’t fit in your account list and stayed in your browser list.`)
  }
  if (summary.keptModified > 0) {
    parts.push(`${summary.keptModified} ${summary.keptModified === 1 ? 'item changed' : 'items changed'} in another tab and stayed in your browser list.`)
  }
  if (parts.length === 0) return 'Your saved browser items are up to date.'
  return parts.join(' ')
}

function isDefiniteNonCommit(failure: ShoppingFailure): boolean {
  return (
    failure.code === 'revision_conflict' ||
    failure.code === 'merge_context_changed' ||
    failure.code === 'invalid_request' ||
    failure.code === 'request_too_large' ||
    failure.code === 'csrf_failed' ||
    failure.code === 'origin_denied' ||
    failure.code === 'rate_limited' ||
    failure.code === 'operation_capacity' ||
    failure.code === 'idempotency_conflict' ||
    failure.code === 'listing_not_found' ||
    failure.code === 'bag_item_not_found' ||
    failure.code === 'wishlist_item_not_found' ||
    failure.code === 'listing_unavailable' ||
    failure.code === 'insufficient_stock' ||
    failure.code === 'quantity_limit' ||
    failure.code === 'bag_limit' ||
    failure.code === 'wishlist_limit' ||
    failure.code === 'price_conflict'
  )
}

function isUncertainOutcome(failure: ShoppingFailure): boolean {
  return (
    failure.code === 'network' ||
    failure.code === 'timeout' ||
    failure.code === 'service_not_ready' ||
    failure.code === 'aborted' ||
    failure.code === 'invalid_response'
  )
}

function buildGuestMergePayload(
  guest: Guest,
  mergeId: string,
  mergeContext: string,
  expectedRevision: number,
  maxBagItems = MAX_BAG_ITEMS,
  maxItemQuantity = MAX_ITEM_QUANTITY,
  maxWishlistItems = MAX_WISHLIST_ITEMS,
): Readonly<{
  payload: MergePayload | null
  frozenGuest: GuestMergeSnapshot
  unsubmittableCount: number
}> {
  const bagEntries: { listing_id: string; quantity: number }[] = []
  const frozenBag: Line[] = []
  const seenBag = new Set<string>()
  let unsubmittableCount = 0

  for (const line of guest.bag) {
    const id = normalizeListingId(line.listingId)
    if (!isUuid(id) || seenBag.has(id) || line.quantity < 1 || line.quantity > maxItemQuantity || bagEntries.length >= maxBagItems) {
      unsubmittableCount++
      continue
    }
    seenBag.add(id)
    bagEntries.push({ listing_id: id, quantity: line.quantity })
    frozenBag.push(line)
  }

  const wishlistEntries: string[] = []
  const frozenSaved: Item[] = []
  const seenWishlist = new Set<string>()

  for (const item of guest.saved) {
    const id = normalizeListingId(item.listingId)
    if (!isUuid(id) || seenWishlist.has(id) || wishlistEntries.length >= maxWishlistItems) {
      unsubmittableCount++
      continue
    }
    seenWishlist.add(id)
    wishlistEntries.push(id)
    frozenSaved.push(item)
  }

  if (bagEntries.length === 0 && wishlistEntries.length === 0) {
    return {
      payload: null,
      frozenGuest: { bag: [], saved: [] },
      unsubmittableCount,
    }
  }

  bagEntries.sort((a, b) => a.listing_id.localeCompare(b.listing_id))
  wishlistEntries.sort()

  return {
    payload: {
      merge_id: mergeId,
      merge_context: mergeContext,
      expected_revision: expectedRevision,
      bag: bagEntries,
      wishlist: wishlistEntries,
    },
    frozenGuest: { bag: frozenBag, saved: frozenSaved },
    unsubmittableCount,
  }
}

export function createShoppingController(options: ShoppingControllerOptions) {
  const {
    storage,
    api,
    fetchDetail = getProductDetail,
    locks = null,
    generateKey = generateOperationKey,
    now = () => Date.now(),
    isOnline = () => true,
    sessionGuard,
  } = options

  const listeners = new Set<() => void>()
  const reviewListeners = new Set<(key: string, result: Review) => void>()
  const detailRefreshListeners = new Set<(identityKey: string) => void>()
  const pendingReviews = new Map<string, Promise<Review>>()
  const inFlightKeys = new Set<string>()

  let unauthorizedHandler = options.onUnauthorized
  let channel: BroadcastChannelLike | null = null
  try {
    channel = options.createChannel ? options.createChannel() : null
  } catch {
    channel = null
  }

  let state: ShoppingState = {
    mode: 'checking',
    guest: emptyGuest,
    reviews: new Map(),
    auth: emptyAuthView(emptyGuest, !isOnline()),
  }

  let guestGeneration = 0
  let volatileGuest: Guest | null = null
  let sessionGeneration = 0
  let authRequestSeq = 0
  let lastAppliedRev: number | null = null
  let lastAppliedSeq = 0
  let lastRefreshAtMs = 0
  let boundCustomerId: string | null = null
  let boundSessionEpoch: number | null = null
  let pausedForLogout = false
  let identityUnavailable = false
  let guestAuthPending = false
  let dismissedMergeBanner = false
  let blockedAutomaticMerge = false
  let autoMergedForSession = false
  let mergeContext: string | null = null
  let pendingItemOp: FrozenItemOp | null = null
  let pendingMergeOp: FrozenMergeOp | null = null
  let activeAuthRead: Promise<void> | null = null
  let activeAuthReadController: AbortController | null = null
  let activeMutationController: AbortController | null = null
  let mutationChain: Promise<void> = Promise.resolve()
  let guestWriteChain: Promise<void> = Promise.resolve()

  function publish(next: ShoppingState) {
    state = next
    listeners.forEach(listener => listener())
  }

  function updateAuth(patch: Partial<AuthShoppingView>) {
    publish({
      ...state,
      auth: { ...state.auth, ...patch },
    })
  }

  function postSignal(type: 'guest-changed' | 'shopping-changed') {
    try {
      channel?.postMessage({ type })
    } catch {
      // Ignore closed/unsupported broadcast errors.
    }
  }

  async function withGuestLock<T>(callback: () => Promise<T> | T): Promise<{ ok: true; value: T } | { ok: false }> {
    if (!hasUsableLocks(locks)) return { ok: false }
    try {
      const value = await locks.request(GUEST_LOCK_NAME, () => callback())
      return { ok: true, value }
    } catch {
      return { ok: false }
    }
  }

  function readGuestSafe(): { guest: Guest; warning?: string; unreadable: boolean } {
    if (volatileGuest) return { guest: volatileGuest, warning: STORAGE_WARNING, unreadable: true }
    let raw: string | null
    try {
      raw = storage.read()
    } catch {
      return { guest: state.guest, warning: STORAGE_WARNING, unreadable: true }
    }
    try {
      return { guest: restoreGuest(raw), warning: undefined, unreadable: false }
    } catch {
      return { guest: state.guest, warning: CORRUPTED_WARNING, unreadable: true }
    }
  }

  function readMarkerSafe(): GuestMergeMarker | null {
    try {
      return parseGuestMergeMarker(storage.readMarker())
    } catch {
      return { v: 1, state: 'interrupted', at: 0 }
    }
  }

  function writeMarkerSafe(marker: GuestMergeMarker): boolean {
    try {
      storage.writeMarker(JSON.stringify(marker))
      return true
    } catch {
      return false
    }
  }

  function removeMarkerSafe(): void {
    try {
      storage.removeMarker()
    } catch {
      // Best-effort marker cleanup.
    }
  }

  function writeGuestDirect(guest: Guest): string | undefined {
    try {
      storage.write(JSON.stringify(guest))
      return undefined
    } catch {
      return STORAGE_WARNING
    }
  }

  function restoreGuestSync() {
    const read = readGuestSafe()
    const changed = JSON.stringify(read.guest) !== JSON.stringify(state.guest)
    if (changed) {
      guestGeneration++
      pendingReviews.clear()
    }
    const guest = changed ? read.guest : state.guest
    publish({
      ...state,
      guest,
      reviews: changed ? new Map() : state.reviews,
      warning: read.warning,
      auth: {
        ...state.auth,
        merge: state.mode.startsWith('auth-')
          ? computeMergeView(guest, state.auth.merge.message, state.auth.merge.summary)
          : emptyMergeView(guest),
      },
    })
  }
  if (hasUsableLocks(locks)) void restoreGuestLocked()
  else restoreGuestSync()

  function restoreGuestLocked(): Promise<void> {
    if (!hasUsableLocks(locks)) {
      restoreGuestSync()
      return Promise.resolve()
    }
    return withGuestLock(() => {
      restoreGuestSync()
    }).then(result => {
      if (!result.ok) restoreGuestSync()
    })
  }

  function isWithinRetryWindow(firstSentAtMs: number, ttlMs: number): boolean {
    const elapsed = now() - firstSentAtMs
    return elapsed >= 0 && elapsed < Math.max(0, ttlMs - RETRY_SAFETY_MARGIN_MS)
  }

  function retryBlockedMessage(): string | null {
    const until = state.auth.retryBlockedUntilMs
    if (until === null) return null
    const remaining = Math.ceil((until - now()) / 1000)
    if (remaining <= 0) return null
    return `Too many updates. Try again in ${formatCountdown(remaining)}.`
  }

  function computeMergeView(
    guest: Guest,
    message?: string,
    summary?: MergeReconciliationSummary,
    authStatus: AuthShoppingStatus = state.auth.status,
  ): MergeViewState {
    const guestBagCount = guest.bag.length
    const guestWishlistCount = guest.saved.length
    if (guestBagCount === 0 && guestWishlistCount === 0) {
      if (summary) {
        return {
          state: 'idle',
          guestBagCount: 0,
          guestWishlistCount: 0,
          message,
          summary,
          canRetrySameOperation: false,
          canStartFreshMerge: false,
          canDismiss: !!message,
        }
      }
      return emptyMergeView(guest)
    }

    if (dismissedMergeBanner) {
      return {
        state: 'idle',
        guestBagCount,
        guestWishlistCount,
        canRetrySameOperation: false,
        canStartFreshMerge: false,
        canDismiss: false,
      }
    }

    if (!hasUsableLocks(locks)) {
      return {
        state: 'locks-unavailable',
        guestBagCount,
        guestWishlistCount,
        message: 'Your saved browser items are safe here. Automatic syncing isn’t available in this browser mode.',
        summary,
        canRetrySameOperation: false,
        canStartFreshMerge: false,
        canDismiss: true,
      }
    }

    if (pendingMergeOp && pendingMergeOp.sessionGen === sessionGeneration) {
      const withinWindow = isWithinRetryWindow(pendingMergeOp.firstSentAtMs, pendingMergeOp.ttlMs)
      if (!withinWindow) {
        return {
          state: 'expired',
          guestBagCount,
          guestWishlistCount,
          message: 'Your earlier sync timed out. Review your saved browser items to try syncing again.',
          summary,
          canRetrySameOperation: false,
          canStartFreshMerge: authStatus === 'ready' && !!mergeContext,
          canDismiss: true,
        }
      }
      return {
        state: 'uncertain',
        guestBagCount,
        guestWishlistCount,
        message: message ?? 'Syncing your browser items didn’t finish confirming. Retry to finish safely.',
        summary,
        canRetrySameOperation: true,
        canStartFreshMerge: false,
        canDismiss: true,
      }
    }

    const marker = readMarkerSafe()
    if (marker) {
      return {
        state: 'interrupted',
        guestBagCount,
        guestWishlistCount,
        message: message ?? 'Previous browser items are waiting for your review before syncing to this account.',
        summary,
        canRetrySameOperation: false,
        canStartFreshMerge: authStatus === 'ready' && !!mergeContext,
        canDismiss: true,
      }
    }

    if (authStatus === 'ready' && mergeContext) {
      return {
        state: 'needs-review',
        guestBagCount,
        guestWishlistCount,
        message: message ?? 'You have items saved on this browser. Merge them into your account when ready.',
        summary,
        canRetrySameOperation: false,
        canStartFreshMerge: true,
        canDismiss: true,
      }
    }

    return emptyMergeView(guest)
  }

  function refreshMergeView(message?: string, summary?: MergeReconciliationSummary) {
    if (!state.mode.startsWith('auth-')) return
    updateAuth({ merge: computeMergeView(state.guest, message, summary) })
  }

  function clearProtectedItemOp() {
    pendingItemOp = null
    if (state.auth.pendingRetryOp !== null) {
      updateAuth({ pendingRetryOp: null })
    }
  }

  function abortAuthRequests() {
    activeAuthReadController?.abort()
    activeAuthReadController = null
    activeAuthRead = null
    activeMutationController?.abort()
    activeMutationController = null
  }

  function resetAuthState(nextMode: ShoppingMode) {
    sessionGeneration++
    authRequestSeq = 0
    lastAppliedRev = null
    lastAppliedSeq = 0
    lastRefreshAtMs = 0
    mergeContext = null
    pendingItemOp = null
    pendingMergeOp = null
    dismissedMergeBanner = false
    autoMergedForSession = false
    inFlightKeys.clear()
    mutationChain = Promise.resolve()
    abortAuthRequests()
    publish({
      ...state,
      mode: nextMode,
      auth: emptyAuthView(state.guest, !isOnline()),
    })
  }

  function handleUnauthorized(gen: number, nextMode: 'guest' | 'checking' = 'guest') {
    if (gen !== sessionGeneration) return
    boundCustomerId = null
    boundSessionEpoch = null
    resetAuthState(nextMode)
    unauthorizedHandler?.()
  }

  function applySnapshot(gen: number, reqSeq: number, snapshot: ShoppingSnapshot) {
    if (gen !== sessionGeneration || identityUnavailable) return false

    if (lastAppliedRev !== null) {
      if (snapshot.revision < lastAppliedRev) return false
      if (snapshot.revision === lastAppliedRev && reqSeq < lastAppliedSeq) return false
    }

    lastAppliedRev = snapshot.revision
    lastAppliedSeq = reqSeq
    lastRefreshAtMs = now()
    publish({
      ...state,
      mode: 'auth-ready',
      auth: {
        ...state.auth,
        status: 'ready',
        snapshot,
        error: undefined,
        syncing: false,
        offline: !isOnline(),
        pendingRetryOp: pendingItemOp && pendingItemOp.sessionGen === gen
          ? {
              kind: pendingItemOp.kind,
              listingId: pendingItemOp.listingId,
              message: state.auth.pendingRetryOp?.message ?? 'Your last action didn’t finish confirming. Retry to complete it safely.',
              expiresAtMs: pendingItemOp.firstSentAtMs + Math.max(0, pendingItemOp.ttlMs - RETRY_SAFETY_MARGIN_MS),
            }
          : null,
        merge: state.auth.merge.state === 'merging'
          ? state.auth.merge
          : computeMergeView(state.guest, state.auth.merge.message, state.auth.merge.summary, 'ready'),
      },
    })
    return true
  }

  function acceptReadContext(next: string): number {
    if (mergeContext !== null && mergeContext !== next) {
      // A replacement cookie invalidates reads, writes and retry keys for the old session.
      resetAuthState('auth-loading')
      autoMergedForSession = true
    }
    mergeContext = next
    return sessionGeneration
  }

  function handleRateLimit(failure: ShoppingFailure): string {
    const waitSeconds = failure.retryAfterSeconds ?? 5
    const blockedUntil = now() + waitSeconds * 1000
    updateAuth({
      retryBlockedUntilMs: blockedUntil,
      feedback: { tone: 'warning', message: failure.message },
    })
    return failure.message
  }

  function refreshAuthInternal(gen: number, opts: { force?: boolean; insideSessionLock?: boolean } = {}): Promise<void> {
    if (gen !== sessionGeneration || !boundCustomerId || pausedForLogout || identityUnavailable) return Promise.resolve()
    if (!isOnline()) {
      updateAuth({
        offline: true,
        syncing: false,
        ...(state.auth.snapshot === null ? { status: 'error', error: 'You appear to be offline. Check your connection and try again.' } : {}),
      })
      if (state.auth.snapshot === null) publish({ ...state, mode: 'auth-error' })
      return Promise.resolve()
    }
    if (activeAuthRead && !opts.force) return activeAuthRead
    if (!opts.force && state.auth.status === 'ready' && now() - lastRefreshAtMs < MIN_PASSIVE_REFRESH_INTERVAL_MS) {
      return Promise.resolve()
    }

    if (opts.force && activeAuthReadController) {
      activeAuthReadController.abort()
      activeAuthReadController = null
      activeAuthRead = null
    }

    const reqSeq = ++authRequestSeq
    const controller = new AbortController()
    activeAuthReadController = controller
    const initialLoad = state.auth.snapshot === null
    if (initialLoad) {
      publish({
        ...state,
        mode: 'auth-loading',
        auth: { ...state.auth, status: 'loading', error: undefined, offline: false, syncing: true },
      })
    } else {
      updateAuth({ syncing: true, offline: false })
    }

    const refresh = async () => {
      if (gen !== sessionGeneration || controller.signal.aborted) return
      const result = await api.getSnapshot(controller.signal)
      if (gen !== sessionGeneration || controller.signal.aborted) return
      if (result.ok) {
        const { merge_context: context, ...snapshot } = result.data
        if (context !== mergeContext && sessionGuard && boundCustomerId) {
          const identity = await sessionGuard.checkCustomer(boundCustomerId, controller.signal)
          if (gen !== sessionGeneration || controller.signal.aborted) return
          if (identity === 'changed') {
            handleUnauthorized(gen, 'checking')
            return
          }
          if (identity === 'unavailable') {
            if (mergeContext !== null) resetAuthState('auth-error')
            publish({
              ...state,
              mode: 'auth-error',
              auth: { ...state.auth, status: 'error', syncing: false, error: 'Your sign-in couldn’t be verified.' },
            })
            return
          }
        }
        const currentGen = acceptReadContext(context)
        applySnapshot(currentGen, currentGen === gen ? reqSeq : ++authRequestSeq, snapshot)
        return
      }
      if (result.code === 'aborted') return
      if (result.code === 'authentication_required') {
        handleUnauthorized(gen)
        return
      }
      if (result.code === 'rate_limited' || result.code === 'operation_capacity') {
        handleRateLimit(result)
      }
      if (state.auth.snapshot === null) {
        publish({
          ...state,
          mode: 'auth-error',
          auth: {
            ...state.auth,
            status: 'error',
            syncing: false,
            error: result.message,
            offline: result.code === 'network' || !isOnline(),
          },
        })
      } else {
        updateAuth({
          syncing: false,
          offline: result.code === 'network' || !isOnline(),
          feedback: { tone: 'warning', message: result.message },
        })
      }
    }
    const task = (sessionGuard && !opts.insideSessionLock ? sessionGuard.run(refresh) : refresh()).catch(() => {
      if (gen !== sessionGeneration || controller.signal.aborted) return
      const error = 'Your account shopping list couldn’t be verified. Try again.'
      if (!state.auth.snapshot) {
        publish({ ...state, mode: 'auth-error', auth: { ...state.auth, error, status: 'error', syncing: false } })
      } else {
        updateAuth({ feedback: { tone: 'warning', message: error }, syncing: false })
      }
    }).finally(() => {
      if (gen === sessionGeneration && activeAuthReadController === controller) {
        activeAuthReadController = null
        activeAuthRead = null
      }
    })

    activeAuthRead = task
    return task
  }

  function refreshAfterMutation(gen: number) {
    return refreshAuthInternal(gen, { force: true, insideSessionLock: true })
  }

  function enqueueMutation(
    actionKey: string,
    task: (gen: number, controller: AbortController, revision: number) => Promise<string | undefined>,
  ): Promise<string | undefined> {
    if (inFlightKeys.has(actionKey)) return Promise.resolve('This update is already in progress.')
    if (sessionGuard && !sessionGuard.canWrite()) {
      return Promise.resolve('Account updates aren’t available in this browser mode.')
    }
    const revision = state.auth.snapshot?.revision
    if (revision === undefined) return Promise.resolve('Wait for your account shopping list to load.')
    const gen = sessionGeneration
    inFlightKeys.add(actionKey)
    updateAuth({ pending: true, pendingKey: actionKey })

    const run = async () => {
      const controller = new AbortController()
      try {
        const execute = async () => {
          if (gen !== sessionGeneration || !boundCustomerId) return
          if (pausedForLogout || identityUnavailable) return 'Wait for your sign-in to finish checking.'
          activeMutationController = controller
          const blocked = retryBlockedMessage()
          if (blocked) return blocked
          if (pendingItemOp && !actionKey.startsWith('retry:')) {
            return 'Retry or refresh your previous unconfirmed update first.'
          }
          if (sessionGuard) {
            const check = await api.getSnapshot(controller.signal)
            if (gen !== sessionGeneration || controller.signal.aborted) return
            if (pausedForLogout || identityUnavailable) return 'Wait for your sign-in to finish checking.'
            if (!check.ok && check.code === 'authentication_required') {
              handleUnauthorized(gen)
              return check.message
            }
            if (!check.ok) return check.message
            if (check.data.merge_context !== mergeContext) {
              resetAuthState('auth-loading')
              unauthorizedHandler?.()
              return 'Your sign-in changed. Review your shopping list and try again.'
            }
          }
          return await task(gen, controller, revision)
        }
        return await (sessionGuard ? sessionGuard.run(execute) : execute())
      } catch {
        return 'We couldn’t safely complete this update. Refresh your shopping list and try again.'
      } finally {
        if (activeMutationController === controller) activeMutationController = null
        if (gen === sessionGeneration) {
          inFlightKeys.delete(actionKey)
          const nextPending = inFlightKeys.size > 0
          updateAuth({
            pending: nextPending,
            pendingKey: nextPending ? Array.from(inFlightKeys)[0] : null,
          })
        }
      }
    }

    const result = mutationChain.then(run, run)
    mutationChain = result.then(() => undefined)
    return result
  }

  async function runGuestMerge(
    gen: number,
    controller: AbortController,
    mode: 'auto' | 'fresh' | 'retry',
    revision: number,
  ): Promise<string | undefined> {
    if (!hasUsableLocks(locks)) {
      refreshMergeView()
      return state.auth.merge.message
    }
    const current = () => gen === sessionGeneration && !identityUnavailable && !controller.signal.aborted
    const snapshot = state.auth.snapshot
    const context = mergeContext
    if (!current() || !snapshot || !context) return
    const previous = pendingMergeOp
    let op: FrozenMergeOp
    if (mode === 'retry') {
      if (!previous || previous.payload.merge_context !== context ||
          !isWithinRetryWindow(previous.firstSentAtMs, previous.ttlMs)) {
        pendingMergeOp = null
        refreshMergeView('Review your saved browser items to start a fresh sync.')
        return state.auth.merge.message
      }
      const owned = await withGuestLock(() => current() && readMarkerSafe()?.ticket === previous.ticket)
      if (!current()) return
      if (!owned.ok || !owned.value) {
        refreshMergeView('Your saved items couldn’t be locked for this retry. Review them before syncing.')
        return state.auth.merge.message
      }
      if (!isWithinRetryWindow(previous.firstSentAtMs, previous.ttlMs)) {
        pendingMergeOp = null
        refreshMergeView('Your earlier sync window expired. Review your saved items before syncing.')
        return state.auth.merge.message
      }
      op = previous
    } else {
      if (previous && isWithinRetryWindow(previous.firstSentAtMs, previous.ttlMs)) {
        return 'Retry your unconfirmed sync before starting a new one.'
      }
      const mergeId = generateKey()
      const ticket = generateOperationKey()
      if (!mergeId || !ticket) return 'Secure syncing isn’t available in this browser mode.'
      const locked = await withGuestLock(() => {
        if (!current()) return null
        const read = readGuestSafe()
        if (read.unreadable) return { kind: 'review' as const, message: read.warning ?? STORAGE_WARNING }
        if (mode === 'auto' && (blockedAutomaticMerge || readMarkerSafe())) return null
        const built = buildGuestMergePayload(
          read.guest, mergeId, context, revision,
          snapshot.limits.max_bag_items, snapshot.limits.max_item_quantity, snapshot.limits.max_wishlist_items,
        )
        if (!built.payload) {
          return { kind: 'review' as const, message: built.unsubmittableCount ? 'These items stayed on this browser because they couldn’t be synced.' : undefined }
        }
        if (!writeMarkerSafe({ v: 1, state: 'pending', at: now(), ticket }) || readMarkerSafe()?.ticket !== ticket) {
          return { kind: 'review' as const, message: 'Browser storage isn’t writable right now. Saved browser items were left unchanged.' }
        }
        return { kind: 'send' as const, guest: read.guest, built: { ...built, payload: built.payload } }
      })

      if (!current()) return
      if (!locked.ok || locked.value?.kind !== 'send') {
        refreshMergeView(locked.ok ? locked.value?.message : 'Browser storage couldn’t be locked. Saved items stayed on this browser.')
        return state.auth.merge.message
      }
      const { guest, built } = locked.value
      publish({ ...state, guest })
      op = {
        ticket,
        payload: built.payload,
        frozenGuest: built.frozenGuest,
        unsubmittableCount: built.unsubmittableCount,
        firstSentAtMs: now(),
        ttlMs: (snapshot.retry_windows_seconds.guest_merge || DEFAULT_MERGE_TTL_SECONDS) * 1000,
        sessionGen: gen,
      }
      pendingMergeOp = op
    }

    dismissedMergeBanner = false
    updateAuth({
      merge: {
        state: 'merging',
        guestBagCount: state.guest.bag.length,
        guestWishlistCount: state.guest.saved.length,
        message: 'Syncing your saved browser items…',
        canRetrySameOperation: false,
        canStartFreshMerge: false,
        canDismiss: false,
      },
    })
    const reqSeq = ++authRequestSeq
    const result = await api.merge(op.payload, controller.signal)
    if (!current()) return

    if (!result.ok) {
      if (result.code === 'authentication_required') {
        handleUnauthorized(gen)
        return result.message
      }
      const throttled = result.code === 'rate_limited' || result.code === 'operation_capacity'
      // A replay can be throttled before the server looks at its receipt. Keep its original key.
      if (throttled) handleRateLimit(result)
      if (result.code === 'operation_expired' || (isDefiniteNonCommit(result) && !(mode === 'retry' && throttled))) {
        pendingMergeOp = null
        if (result.code === 'revision_conflict' || result.code === 'merge_context_changed' || result.code === 'operation_expired') {
          await refreshAfterMutation(gen)
          if (!current()) return
        }
      }
      // Keep the durable marker even when the request was rejected. Future sessions require explicit review.
      refreshMergeView(isUncertainOutcome(result) ? 'Syncing your saved browser items didn’t finish confirming. Retry to finish safely.' : result.message)
      return state.auth.merge.message
    }

    const receipt: MergeReceipt = result.data.receipt
    const reconciled = await withGuestLock(() => {
      if (!current()) return { kind: 'stale' as const }
      if (readMarkerSafe()?.ticket !== op.ticket) return { kind: 'unowned' as const }
      const read = readGuestSafe()
      if (read.unreadable) return { kind: 'storage' as const }
      const outcome = reconcileGuestWithReceipt(read.guest, op.frozenGuest, receipt)
      if (writeGuestDirect(outcome.nextGuest)) return { kind: 'storage' as const }
      if (outcome.summary.remainingCount === 0) removeMarkerSafe()
      else writeMarkerSafe({ v: 1, state: 'interrupted', at: now(), ticket: op.ticket })
      return { kind: 'done' as const, outcome }
    })

    if (!current()) return
    applySnapshot(gen, reqSeq, result.data)
    postSignal('shopping-changed')
    if (!reconciled.ok || reconciled.value.kind !== 'done') {
      if (reconciled.ok && reconciled.value.kind === 'unowned') pendingMergeOp = null
      refreshMergeView('Your account was updated. Browser items were kept because they couldn’t be updated safely.')
      return state.auth.merge.message
    }
    pendingMergeOp = null
    const { outcome } = reconciled.value
    // Another guest writer can run as soon as the lock is released. Reread the
    // current list instead of publishing a potentially superseded storage value.
    await restoreGuestLocked()
    if (!current()) return
    postSignal('guest-changed')
    refreshMergeView(summarizeReceiptMessage(outcome.summary, op.unsubmittableCount), outcome.summary)
    return undefined
  }

  async function executeItemOp(
    gen: number,
    controller: AbortController,
    op: FrozenItemOp,
  ): Promise<string | undefined> {
    if (op.sessionGen !== sessionGeneration || !isWithinRetryWindow(op.firstSentAtMs, op.ttlMs)) {
      clearProtectedItemOp()
      await refreshAfterMutation(gen)
      return 'That action timed out. Review your bag and try again.'
    }
    const retrying = pendingItemOp === op
    const blockedMsg = retryBlockedMessage()
    if (blockedMsg) {
      updateAuth({ feedback: { tone: 'warning', message: blockedMsg } })
      return blockedMsg
    }

    const reqSeq = ++authRequestSeq
    const result = op.kind === 'bag_add'
      ? await api.addBagItem({
          listing_id: op.listingId,
          operation_key: op.operationKey,
          expected_revision: op.expectedRevision,
          quantity: op.quantity,
          ...(op.expectedUnitPrice ? { expected_unit_price: op.expectedUnitPrice } : {}),
        }, controller.signal)
      : await api.moveWishlistToBag(op.listingId, {
          operation_key: op.operationKey,
          expected_revision: op.expectedRevision,
        }, controller.signal)

    if (gen !== sessionGeneration || controller.signal.aborted) return

    if (result.ok) {
      pendingItemOp = null
      applySnapshot(gen, reqSeq, result.data)
      postSignal('shopping-changed')
      const message = result.data.replayed
        ? `${op.itemLabel} was already updated in your bag.`
        : op.kind === 'wishlist_move'
          ? `${op.itemLabel} moved to bag.`
          : undefined
      updateAuth({
        pendingRetryOp: null,
        feedback: message ? { tone: 'success', message } : undefined,
      })
      return undefined
    }

    if (result.code === 'authentication_required') {
      handleUnauthorized(gen)
      return result.message
    }

    if (result.code === 'operation_expired') {
      pendingItemOp = null
      updateAuth({ pendingRetryOp: null, feedback: { tone: 'warning', message: result.message } })
      await refreshAfterMutation(gen)
      return result.message
    }

    if (result.code === 'rate_limited' || result.code === 'operation_capacity') {
      if (!retrying) clearProtectedItemOp()
      return handleRateLimit(result)
    }

    if (result.code === 'price_conflict' || result.code === 'revision_conflict' ||
        result.code === 'listing_unavailable' || result.code === 'insufficient_stock' ||
        result.code === 'listing_not_found' || result.code === 'wishlist_item_not_found') {
      pendingItemOp = null
      updateAuth({ pendingRetryOp: null, feedback: { tone: 'warning', message: result.message } })
      await refreshAfterMutation(gen)
      if (result.code === 'price_conflict' || result.code === 'listing_unavailable' ||
          result.code === 'insufficient_stock' || result.code === 'listing_not_found') {
        if (gen === sessionGeneration) detailRefreshListeners.forEach(listener => listener(op.listingId))
      }
      return result.message
    }

    if (isDefiniteNonCommit(result)) {
      pendingItemOp = null
      updateAuth({ pendingRetryOp: null, feedback: { tone: 'warning', message: result.message } })
      return result.message
    }

    // Uncertain outcome (network/timeout/5xx): preserve exact frozen key & payload inside TTL.
    pendingItemOp = op
    const expiresAtMs = op.firstSentAtMs + Math.max(0, op.ttlMs - RETRY_SAFETY_MARGIN_MS)
    updateAuth({
      pendingRetryOp: {
        kind: op.kind,
        listingId: op.listingId,
        message: 'We couldn’t confirm your last update. Retry safely before trying something else.',
        expiresAtMs,
      },
      feedback: {
        tone: 'warning',
        message: 'We couldn’t confirm your last update. Retry safely or refresh your bag.',
      },
    })
    return result.message
  }

  function bindSession(customerId: string | null, sessionEpoch: number, opts: BindOptions) {
    if (opts.state === 'checking' || opts.state === 'unavailable') {
      identityUnavailable = true
      activeAuthReadController?.abort()
      activeAuthReadController = null
      activeAuthRead = null
      publish({
        ...state,
        mode: opts.state === 'checking' ? 'checking' : 'auth-error',
        auth: { ...state.auth, status: opts.state === 'checking' ? 'loading' : 'error', syncing: false,
          error: 'Your sign-in couldn’t be verified.' },
      })
      return
    }
    const restoringIdentity = identityUnavailable
    identityUnavailable = false

    if (!customerId) {
      if (boundCustomerId !== null || state.mode !== 'guest' || boundSessionEpoch !== sessionEpoch) {
        boundCustomerId = null
        boundSessionEpoch = sessionEpoch
        pausedForLogout = false
        resetAuthState('guest')
      }
      return
    }

    if (boundCustomerId === customerId && boundSessionEpoch === sessionEpoch) {
      if (pausedForLogout) {
        pausedForLogout = false
        void refreshAuthInternal(sessionGeneration, { force: true })
      } else if (opts.revalidate || restoringIdentity) {
        void refreshAuthInternal(sessionGeneration, { force: true })
      }
      return
    }

    // New login, account switch, or replacement session for the same customer.
    const hadPriorCustomer = boundCustomerId !== null
    boundCustomerId = customerId
    boundSessionEpoch = sessionEpoch
    pausedForLogout = false
    resetAuthState('auth-loading')

    const gen = sessionGeneration
    const canAutoMerge = Boolean(opts.interactiveSignIn && !hadPriorCustomer)
    void refreshAuthInternal(gen, { force: true }).then(async () => {
      if (canAutoMerge) await restoreGuestLocked()
      if (gen !== sessionGeneration || state.auth.status !== 'ready') return
      if (canAutoMerge && !autoMergedForSession && (state.guest.bag.length > 0 || state.guest.saved.length > 0)) {
        const marker = readMarkerSafe()
        if (!marker && hasUsableLocks(locks)) {
          autoMergedForSession = true
          void enqueueMutation('merge', (gen, controller, revision) => runGuestMerge(gen, controller, 'auto', revision))
          return
        }
      }
      refreshMergeView()
    })
  }

  function pauseForAuthTransition() {
    pausedForLogout = true
    activeAuthReadController?.abort()
    activeAuthReadController = null
    activeAuthRead = null
  }

  function resumeAfterFailedLogout() {
    if (!pausedForLogout) return
    pausedForLogout = false
    if (boundCustomerId) {
      void refreshAuthInternal(sessionGeneration, { force: true })
    }
  }

  // Guest catalogue review logic (preserved from session.ts).
  function reviewGuestItem(item: Item, refreshCache = true) {
    const key = productIdentityKey(item)
    const running = pendingReviews.get(key)
    if (running) return running
    const epoch = guestGeneration
    const request = fetchDetail(item.mall, item.store, item.code, { refreshCache })
      .catch((error): Review => isApiError(error) && error.status === 404 ? 'missing' : 'failed')
      .then((result): Review => {
        if (epoch !== guestGeneration) return 'failed'
        pendingReviews.delete(key)
        publish({ ...state, reviews: new Map(state.reviews).set(key, result) })
        reviewListeners.forEach(listener => listener(key, result))
        return result
      })
    pendingReviews.set(key, request)
    publish({ ...state, reviews: new Map(state.reviews).set(key, 'checking') })
    return request
  }

  function refreshGuest(refreshCache = true) {
    const { bag, saved } = state.guest
    for (const item of [...bag, ...saved]) void reviewGuestItem(item, refreshCache)
  }

  function runGuestMutation(
    mutator: (current: Guest) => Guest | { error: string },
    gen = sessionGeneration,
  ): Promise<string | undefined> {
    const edit = () => {
      if (gen !== sessionGeneration || state.mode !== 'guest' || guestAuthPending) {
        return 'Wait for your sign-in to finish before updating your browser list.'
      }
      const read = readGuestSafe()
      const next = mutator(read.guest)
      if ('error' in next) return next.error
      if (next === read.guest) return
      const intentId = generateOperationKey()
      const stamp = <T extends Item>(nextItems: readonly T[], oldItems: readonly T[]) => {
        const existing = new Set(oldItems)
        return nextItems.map(item => existing.has(item) || !intentId ? item : { ...item, intentId })
      }
      const guest = { ...next, bag: stamp(next.bag, read.guest.bag), saved: stamp(next.saved, read.guest.saved) }
      const warning = read.unreadable ? read.warning ?? STORAGE_WARNING : writeGuestDirect(guest)
      if (warning) volatileGuest = guest
      publish({ ...state, guest, warning })
      if (!warning) postSignal('guest-changed')
      return undefined
    }
    const run = async () => {
      if (!hasUsableLocks(locks)) return edit()
      const result = await withGuestLock(edit)
      return result.ok ? result.value : 'Your browser list couldn’t be locked. No saved items were changed.'
    }
    const result = guestWriteChain.then(run, run)
    guestWriteChain = result.then(() => undefined)
    return result
  }

  if (channel) {
    channel.onmessage = event => {
      const payload = event?.data as { type?: unknown } | null
      if (!payload || typeof payload !== 'object') return
      if (payload.type === 'guest-changed') {
        void restoreGuestLocked()
      } else if (payload.type === 'shopping-changed' && state.mode.startsWith('auth-')) {
        void refreshAuthInternal(sessionGeneration, { force: true })
      }
    }
  }

  return {
    snapshot: () => state,
    sessionVersion: () => sessionGeneration,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onReview(listener: (key: string, result: Review) => void) {
      reviewListeners.add(listener)
      return () => { reviewListeners.delete(listener) }
    },
    onDetailRefresh(listener: (listingId: string) => void) {
      detailRefreshListeners.add(listener)
      return () => { detailRefreshListeners.delete(listener) }
    },
    setUnauthorizedHandler(handler?: () => void) {
      unauthorizedHandler = handler
      return () => {
        if (unauthorizedHandler === handler) unauthorizedHandler = undefined
      }
    },

    bindSession,
    pauseForAuthTransition,
    resumeAfterFailedLogout,
    setGuestAuthPending(pending: boolean) {
      guestAuthPending = pending
    },

    refresh(refreshCache = true, forceAuth = false) {
      if (identityUnavailable) {
        unauthorizedHandler?.()
        return
      }
      if (state.mode.startsWith('auth-')) {
        void refreshAuthInternal(sessionGeneration, { force: forceAuth })
        return
      }
      refreshGuest(refreshCache)
    },

    restore(fromStorageEvent = false) {
      void restoreGuestLocked()
      if (!fromStorageEvent && state.mode.startsWith('auth-')) {
        void refreshAuthInternal(sessionGeneration, { force: true })
      }
    },

    markOnline() {
      if (state.auth.offline) {
        updateAuth({ offline: false })
      }
      if (state.mode.startsWith('auth-')) {
        void refreshAuthInternal(sessionGeneration, { force: true })
      } else {
        refreshGuest(false)
      }
    },

    offline() {
      guestGeneration++
      pendingReviews.clear()
      const items = [...state.guest.bag, ...state.guest.saved]
      publish({
        ...state,
        reviews: new Map(items.map(item => [productIdentityKey(item), 'offline' as const])),
        auth: {
          ...state.auth,
          offline: true,
          syncing: false,
        },
      })
    },

    clearFeedback() {
      if (state.auth.feedback) updateAuth({ feedback: undefined })
    },

    dismissMergeBanner() {
      blockedAutomaticMerge = true
      dismissedMergeBanner = true
      refreshMergeView()
      void withGuestLock(() => {
        const read = readGuestSafe()
        if (readMarkerSafe() || read.guest.bag.length + read.guest.saved.length === 0) return
        if (writeMarkerSafe({ v: 1, state: 'interrupted', at: now() })) postSignal('guest-changed')
      })
    },

    showMergeBanner() {
      dismissedMergeBanner = false
      refreshMergeView()
    },

    dismissPendingRetryOp() {
      if (state.auth.pending) return
      pendingItemOp = null
      updateAuth({ pendingRetryOp: null, feedback: undefined })
      if (state.mode.startsWith('auth-')) {
        void refreshAuthInternal(sessionGeneration, { force: true })
      }
    },

    async startExplicitMerge(): Promise<string | undefined> {
      if (!state.mode.startsWith('auth-')) return
      dismissedMergeBanner = false
      return enqueueMutation('merge', (gen, controller, revision) => runGuestMerge(gen, controller, 'fresh', revision))
    },

    async retryMerge(): Promise<string | undefined> {
      if (!state.mode.startsWith('auth-')) return
      dismissedMergeBanner = false
      return enqueueMutation('merge', (gen, controller, revision) => runGuestMerge(gen, controller, 'retry', revision))
    },

    async retryPendingProtectedOp(): Promise<string | undefined> {
      if (!pendingItemOp || !state.mode.startsWith('auth-')) return
      const op = pendingItemOp
      if (op.sessionGen !== sessionGeneration) {
        clearProtectedItemOp()
        return 'Your sign-in changed. Refresh your bag and try again.'
      }
      if (!isWithinRetryWindow(op.firstSentAtMs, op.ttlMs)) {
        const gen = sessionGeneration
        clearProtectedItemOp()
        await refreshAuthInternal(gen, { force: true })
        if (gen !== sessionGeneration) return
        updateAuth({ feedback: { tone: 'warning', message: 'That action timed out. Review your bag and try again.' } })
        return 'That action timed out. Review your bag and try again.'
      }
      return enqueueMutation(`retry:${op.kind}:${op.listingId}`, (gen, controller) => executeItemOp(gen, controller, op))
    },

    // Guest or authenticated product add.
    async increase(item: Item, origin: List | 'product'): Promise<string | undefined> {
      if (state.mode === 'checking' || state.mode === 'auth-loading') {
        return 'Checking your account bag. Please wait a moment.'
      }
      if (state.mode === 'auth-error') {
        return 'Your account bag is temporarily unavailable.'
      }
      if (state.mode === 'auth-ready') {
        const id = normalizeListingId(item.listingId)
        if (!isUuid(id)) return 'This item cannot be added to your account bag right now.'
        if (origin === 'saved') {
          return this.moveAuthWishlistToBag(id, item.name)
        }
        return this.addAuthBagItem(id, item.seenPrice, item.name)
      }

      // Guest flow.
      if (guestAuthPending) return 'Wait for your sign-in to finish before updating your browser list.'
      const gen = sessionGeneration
      const { bag, saved } = state.guest
      const line = bag.find(row => row.listingId === item.listingId)
      const source = saved.find(row => row.listingId === item.listingId)
      const result = await reviewGuestItem(item)
      if (gen !== sessionGeneration || state.mode !== 'guest' || guestAuthPending) return 'Your sign-in changed. Review your shopping list.'
      const guest = state.guest
      if (line !== guest.bag.find(row => row.listingId === item.listingId) ||
          (origin === 'bag' && !line) || (origin === 'saved' && (!source || !guest.saved.includes(source)))) {
        return 'Your selection changed. Please review your bag.'
      }
      const next = addOne(guest, item, result, origin === 'saved')
      if (!next.guest) return next.error
      return runGuestMutation(freshGuest => {
        const latestLine = freshGuest.bag.find(row => row.listingId === item.listingId)
        const latestSource = freshGuest.saved.find(row => row.listingId === item.listingId)
        if ((origin === 'bag' && (!line || !latestLine || line.intentId !== latestLine.intentId || line.quantity !== latestLine.quantity)) ||
            (origin === 'saved' && (!source || !latestSource || source.intentId !== latestSource.intentId))) {
          return { error: 'Your selection changed. Please review your bag.' }
        }
        const rechecked = addOne(freshGuest, item, result, origin === 'saved')
        if (!rechecked.guest) return { error: rechecked.error ?? 'Unable to update your bag.' }
        return rechecked.guest
      }, gen)
    },

    async addAuthBagItem(listingId: string, expectedUnitPrice: Price | undefined, itemLabel: string): Promise<string | undefined> {
      const id = normalizeListingId(listingId)
      if (!state.auth.snapshot) return 'Wait for your bag to finish loading.'
      if (pendingItemOp && pendingItemOp.sessionGen === sessionGeneration) {
        return 'Retry or refresh your previous unconfirmed update first.'
      }
      const operationKey = generateKey()
      if (!operationKey) return 'Secure updates aren’t available in this browser mode.'
      return enqueueMutation(`bag:add:${id}`, (gen, controller, revision) => {
        if (!state.auth.snapshot) return Promise.resolve('Wait for your bag to finish loading.')
        const op: FrozenItemOp = {
          kind: 'bag_add',
          listingId: id,
          operationKey,
          expectedRevision: revision,
          quantity: 1,
          ...(expectedUnitPrice ? { expectedUnitPrice: { ...expectedUnitPrice } } : {}),
          firstSentAtMs: now(),
          ttlMs: (state.auth.snapshot.retry_windows_seconds.item_operation || DEFAULT_ITEM_OP_TTL_SECONDS) * 1000,
          sessionGen: gen,
          itemLabel,
        }
        return executeItemOp(gen, controller, op)
      })
    },

    async updateAuthBagQuantity(line: ShoppingBagItem, nextQuantity: number): Promise<string | undefined> {
      if (!state.auth.snapshot) return 'Wait for your bag to finish loading.'
      if (pendingItemOp && pendingItemOp.sessionGen === sessionGeneration) {
        return 'Retry or refresh your previous unconfirmed update first.'
      }
      if (nextQuantity < 1 || nextQuantity > state.auth.snapshot.limits.max_item_quantity) return
      const isIncrease = nextQuantity > line.quantity
      if (isIncrease && line.price_changed) {
        const msg = 'Review and accept the updated price before adding more.'
        updateAuth({ feedback: { tone: 'warning', message: msg } })
        return msg
      }
      const blockedMsg = retryBlockedMessage()
      if (blockedMsg) {
        updateAuth({ feedback: { tone: 'warning', message: blockedMsg } })
        return blockedMsg
      }

      return enqueueMutation(`bag:qty:${line.listing_id}`, async (gen, controller, revision) => {
        if (!state.auth.snapshot) return 'Wait for your bag to finish loading.'
        const reqSeq = ++authRequestSeq
        const result = await api.updateBagItem(line.listing_id, {
          quantity: nextQuantity,
          expected_revision: revision,
          ...(isIncrease && line.unit_price ? { expected_unit_price: line.unit_price } : {}),
        }, controller.signal)
        if (gen !== sessionGeneration || controller.signal.aborted) return
        if (result.ok) {
          applySnapshot(gen, reqSeq, result.data)
          postSignal('shopping-changed')
          updateAuth({ feedback: undefined })
          return undefined
        }
        if (result.code === 'authentication_required') {
          handleUnauthorized(gen)
          return result.message
        }
        if (result.code === 'rate_limited' || result.code === 'operation_capacity') {
          return handleRateLimit(result)
        }
        if (result.code === 'revision_conflict' || result.code === 'price_conflict' ||
            result.code === 'insufficient_stock' || result.code === 'listing_unavailable' ||
            result.code === 'bag_item_not_found') {
          updateAuth({ feedback: { tone: 'warning', message: result.message } })
          await refreshAfterMutation(gen)
          return result.message
        }
        updateAuth({ feedback: { tone: 'warning', message: result.message } })
        if (isUncertainOutcome(result)) await refreshAfterMutation(gen)
        return result.message
      })
    },

    async acceptAuthPriceChange(line: ShoppingBagItem): Promise<string | undefined> {
      if (!state.auth.snapshot || !line.unit_price) return
      if (pendingItemOp && pendingItemOp.sessionGen === sessionGeneration) {
        return 'Retry or refresh your previous unconfirmed update first.'
      }
      const blockedMsg = retryBlockedMessage()
      if (blockedMsg) {
        updateAuth({ feedback: { tone: 'warning', message: blockedMsg } })
        return blockedMsg
      }
      const reviewedPrice = line.unit_price
      return enqueueMutation(`price:${line.listing_id}`, async (gen, controller, revision) => {
        if (!state.auth.snapshot) return
        const reqSeq = ++authRequestSeq
        const result = await api.updateBagItem(line.listing_id, {
          quantity: line.quantity,
          expected_revision: revision,
          expected_unit_price: reviewedPrice,
        }, controller.signal)
        if (gen !== sessionGeneration || controller.signal.aborted) return
        if (result.ok) {
          applySnapshot(gen, reqSeq, result.data)
          postSignal('shopping-changed')
          updateAuth({
            feedback: {
              tone: 'success',
              message: `Updated price ${formatExactMoney(reviewedPrice)} accepted.`,
            },
          })
          return undefined
        }
        if (result.code === 'authentication_required') {
          handleUnauthorized(gen)
          return result.message
        }
        if (result.code === 'rate_limited' || result.code === 'operation_capacity') {
          return handleRateLimit(result)
        }
        if (result.code === 'price_conflict' || result.code === 'revision_conflict' ||
            result.code === 'listing_unavailable' || result.code === 'bag_item_not_found') {
          updateAuth({ feedback: { tone: 'warning', message: result.message } })
          await refreshAfterMutation(gen)
          return result.message
        }
        updateAuth({ feedback: { tone: 'warning', message: result.message } })
        if (isUncertainOutcome(result)) await refreshAfterMutation(gen)
        return result.message
      })
    },

    async moveAuthWishlistToBag(listingId: string, itemLabel: string): Promise<string | undefined> {
      const id = normalizeListingId(listingId)
      if (!state.auth.snapshot) return 'Wait for your bag to finish loading.'
      if (pendingItemOp && pendingItemOp.sessionGen === sessionGeneration) {
        return 'Retry or refresh your previous unconfirmed update first.'
      }
      const operationKey = generateKey()
      if (!operationKey) return 'Secure updates aren’t available in this browser mode.'
      return enqueueMutation(`wish:move:${id}`, (gen, controller, revision) => {
        if (!state.auth.snapshot) return Promise.resolve('Wait for your bag to finish loading.')
        const op: FrozenItemOp = {
          kind: 'wishlist_move',
          listingId: id,
          operationKey,
          expectedRevision: revision,
          firstSentAtMs: now(),
          ttlMs: (state.auth.snapshot.retry_windows_seconds.item_operation || DEFAULT_ITEM_OP_TTL_SECONDS) * 1000,
          sessionGen: gen,
          itemLabel,
        }
        return executeItemOp(gen, controller, op)
      })
    },

    toggleSaved(item: Item): Promise<string | undefined> {
      if (state.mode === 'checking' || state.mode === 'auth-loading') {
        return Promise.resolve('Checking your wishlist. Please wait a moment.')
      }
      if (state.mode === 'auth-error') {
        return Promise.resolve('Your account wishlist is temporarily unavailable.')
      }
      if (state.mode === 'auth-ready') {
        const id = normalizeListingId(item.listingId)
        if (!isUuid(id) || !state.auth.snapshot) return Promise.resolve('Wait for your wishlist to finish loading.')
        if (pendingItemOp && pendingItemOp.sessionGen === sessionGeneration) {
          return Promise.resolve('Retry or refresh your previous unconfirmed update first.')
        }
        const blockedMsg = retryBlockedMessage()
        if (blockedMsg) {
          updateAuth({ feedback: { tone: 'warning', message: blockedMsg } })
          return Promise.resolve(blockedMsg)
        }
        const isSaved = state.auth.snapshot.wishlist.some(row => row.listing_id === id)
        return enqueueMutation(`wish:toggle:${id}`, async (gen, controller, revision) => {
          if (!state.auth.snapshot) return 'Wait for your wishlist to finish loading.'
          const reqSeq = ++authRequestSeq
          // Every wishlist mutation (including adds) sends expected_revision.
          const result = isSaved
            ? await api.removeWishlistItem(id, revision, controller.signal)
            : await api.addWishlistItem({ listing_id: id, expected_revision: revision }, controller.signal)
          if (gen !== sessionGeneration || controller.signal.aborted) return
          if (result.ok) {
            applySnapshot(gen, reqSeq, result.data)
            postSignal('shopping-changed')
            updateAuth({ feedback: undefined })
            return undefined
          }
          if (result.code === 'authentication_required') {
            handleUnauthorized(gen)
            return result.message
          }
          if (result.code === 'rate_limited' || result.code === 'operation_capacity') {
            return handleRateLimit(result)
          }
          if (result.code === 'revision_conflict' || result.code === 'wishlist_item_not_found' ||
              result.code === 'listing_not_found' || result.code === 'listing_unavailable' ||
              result.code === 'wishlist_limit') {
            updateAuth({ feedback: { tone: 'warning', message: result.message } })
            await refreshAfterMutation(gen)
            return result.message
          }
          updateAuth({ feedback: { tone: 'warning', message: result.message } })
          if (isUncertainOutcome(result)) await refreshAfterMutation(gen)
          return result.message
        })
      }

      // Guest flow.
      return runGuestMutation(guest => {
        if (guest.bag.some(row => row.listingId === item.listingId && !sameOffer(row, item))) return guest
        const saved = guest.saved.find(row => row.listingId === item.listingId)
        if (saved && sameOffer(saved, item)) return remove(guest, 'saved', item.listingId)
        return { ...guest, saved: [...remove(guest, 'saved', item.listingId).saved, item] }
      })
    },

    decrease(line: Line) {
      if (state.mode !== 'guest') return
      return runGuestMutation(guest => {
        const match = guest.bag.find(row => row.listingId === line.listingId && sameOffer(row, line) && row.intentId === line.intentId)
        if (!match || match.quantity <= 1) return guest
        return { ...guest, bag: guest.bag.map(row => row === match ? { ...row, quantity: match.quantity - 1 } : row) }
      })
    },

    remove(list: List, id: string): Promise<string | undefined> {
      if (state.mode === 'checking' || state.mode === 'auth-loading') {
        return Promise.resolve('Checking your account bag. Please wait a moment.')
      }
      if (state.mode === 'auth-error') {
        return Promise.resolve('Your account bag is temporarily unavailable.')
      }
      if (state.mode === 'auth-ready') {
        const listingId = normalizeListingId(id)
        if (!state.auth.snapshot) return Promise.resolve('Wait for your bag to finish loading.')
        if (pendingItemOp && pendingItemOp.sessionGen === sessionGeneration) {
          return Promise.resolve('Retry or refresh your previous unconfirmed update first.')
        }
        const blockedMsg = retryBlockedMessage()
        if (blockedMsg) {
          updateAuth({ feedback: { tone: 'warning', message: blockedMsg } })
          return Promise.resolve(blockedMsg)
        }
        return enqueueMutation(`${list}:rm:${listingId}`, async (gen, controller, revision) => {
          if (!state.auth.snapshot) return 'Wait for your bag to finish loading.'
          const reqSeq = ++authRequestSeq
          const result = list === 'bag'
            ? await api.removeBagItem(listingId, revision, controller.signal)
            : await api.removeWishlistItem(listingId, revision, controller.signal)
          if (gen !== sessionGeneration || controller.signal.aborted) return
          if (result.ok) {
            applySnapshot(gen, reqSeq, result.data)
            postSignal('shopping-changed')
            updateAuth({ feedback: undefined })
            return undefined
          }
          if (result.code === 'authentication_required') {
            handleUnauthorized(gen)
            return result.message
          }
          if (result.code === 'rate_limited' || result.code === 'operation_capacity') {
            return handleRateLimit(result)
          }
          if (result.code === 'revision_conflict' || result.code === 'bag_item_not_found' || result.code === 'wishlist_item_not_found') {
            updateAuth({ feedback: { tone: 'warning', message: result.message } })
            await refreshAfterMutation(gen)
            return result.message
          }
          updateAuth({ feedback: { tone: 'warning', message: result.message } })
          if (isUncertainOutcome(result)) await refreshAfterMutation(gen)
          return result.message
        })
      }

      return runGuestMutation(guest => remove(guest, list, id))
    },

    dispose() {
      channel?.close()
      channel = null
      boundCustomerId = null
      boundSessionEpoch = null
      resetAuthState('checking')
    },
  }
}
