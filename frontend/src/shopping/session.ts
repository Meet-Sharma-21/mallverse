import { getProductDetail, isApiError } from '../api/index.ts'
import { productIdentityKey } from '../commerce/productDetail.ts'
import {
  addOne, emptyGuest, remove, restoreGuest, sameOffer,
  type Guest, type Item, type Line, type List, type Review, type Reviews,
} from './shopping.ts'

type Snapshot = Readonly<{ guest: Guest; reviews: Reviews; warning?: string }>
type Persistence = { read(): string | null; write(raw: string): void }
type ReviewListener = (key: string, result: Review) => void
const temporary = 'Storage unavailable. Changes will only last for this visit.'

// Persistence holds guest intent only. Catalogue results live in memory and
// are refreshed on drawer entry, reconnect and before any quantity increase.
export function createShoppingSession(storage: Persistence, fetch = getProductDetail) {
  const listeners = new Set<() => void>()
  const reviewers = new Set<ReviewListener>()
  const pending = new Map<string, Promise<Review>>()
  let state: Snapshot = { guest: emptyGuest, reviews: new Map() }
  let generation = 0

  function publish(update: Partial<Snapshot>) {
    state = { ...state, ...update }
    listeners.forEach(listener => listener())
  }

  function restore() {
    generation++
    pending.clear()
    let raw
    try {
      raw = storage.read()
    } catch {
      publish({ warning: temporary })
      return
    }
    try {
      publish({ guest: restoreGuest(raw), reviews: new Map(), warning: undefined })
    } catch {
      publish({ guest: emptyGuest, reviews: new Map(), warning: 'Previous shopping data was unreadable or outdated. Starting with empty lists.' })
    }
  }
  restore()

  function commit(guest: Guest) {
    let warning
    try {
      storage.write(JSON.stringify(guest))
    } catch {
      warning = temporary
    }
    publish({ guest, warning })
  }

  function review(item: Item, refreshCache = true) {
    const key = productIdentityKey(item)
    const running = pending.get(key)
    if (running) return running
    const epoch = generation
    const request = fetch(item.mall, item.store, item.code, { refreshCache })
      .catch((error): Review => isApiError(error) && error.status === 404 ? 'missing' : 'failed')
      .then((result): Review => {
        if (epoch !== generation) return 'failed'
        pending.delete(key)
        publish({ reviews: new Map(state.reviews).set(key, result) })
        reviewers.forEach(listener => listener(key, result))
        return result
      })
    pending.set(key, request)
    publish({ reviews: new Map(state.reviews).set(key, 'checking') })
    return request
  }

  function refresh(refreshCache = true) {
    const { bag, saved } = state.guest
    for (const item of [...bag, ...saved]) void review(item, refreshCache)
  }

  function offline() {
    generation++
    pending.clear()
    const items = [...state.guest.bag, ...state.guest.saved]
    publish({ reviews: new Map(items.map(item => [productIdentityKey(item), 'offline' as const])) })
  }

  async function increase(item: Item, origin: List | 'product') {
    const { bag, saved } = state.guest
    const line = bag.find(row => row.listingId === item.listingId)
    const source = saved.find(row => row.listingId === item.listingId)
    const result = await review(item)
    // Removal, a second click, or a concurrent tab must not resurrect an old line.
    const guest = state.guest
    if (line !== guest.bag.find(row => row.listingId === item.listingId) ||
        (origin === 'bag' && !line) || (origin === 'saved' && (!source || !guest.saved.includes(source)))) {
      return 'Your selection changed. Please review your bag.'
    }
    const next = addOne(guest, item, result, origin === 'saved')
    if (!next.guest) return next.error
    commit(next.guest)
  }

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onReview(listener: ReviewListener) {
      reviewers.add(listener)
      return () => { reviewers.delete(listener) }
    },
    refresh, restore, offline, increase,
    toggleSaved(item: Item) {
      const { guest } = state
      if (guest.bag.some(row => row.listingId === item.listingId && !sameOffer(row, item))) return
      const saved = guest.saved.find(row => row.listingId === item.listingId)
      if (saved && sameOffer(saved, item)) commit(remove(guest, 'saved', item.listingId))
      else commit({ ...guest, saved: [...remove(guest, 'saved', item.listingId).saved, item] })
    },
    decrease(line: Line) {
      const { guest } = state
      if (line.quantity > 1 && guest.bag.includes(line)) {
        commit({ ...guest, bag: guest.bag.map(row => row === line ? { ...row, quantity: line.quantity - 1 } : row) })
      }
    },
    remove(list: List, id: string) {
      commit(remove(state.guest, list, id))
    },
  }
}
