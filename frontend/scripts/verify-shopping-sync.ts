import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { apiProxy } from '../apiProxy.ts'
import { createSession } from '../src/account/session.ts'
import type { ProductDetailResponse, VariantSummary } from '../src/api/index.ts'
import {
  emptyGuest,
  itemFrom,
  parseGuestMergeMarker,
  reconcileGuestWithReceipt,
  restoreGuest,
  type Guest,
} from '../src/shopping/shopping.ts'
import {
  createShoppingApi,
  formatExactMoney,
  parseMergeResponse,
  parseProtectedOperationResponse,
  parseShoppingGetSnapshot,
  type MergeReceipt,
  type ShoppingBagItem,
  type ShoppingGetSnapshot,
  type ShoppingSnapshot,
  type ShoppingWishlistItem,
} from '../src/shopping/shoppingApi.ts'
import {
  createShoppingController,
  type BroadcastChannelLike,
  type LockManagerLike,
  type ShoppingStorage,
} from '../src/shopping/shoppingController.ts'

const ID_1 = '11111111-1111-4111-8111-111111111111'
const ID_2 = '22222222-2222-4222-8222-222222222222'
const ID_3 = '33333333-3333-4333-8333-333333333333'
const ID_4 = '44444444-4444-4444-8444-444444444444'
const ID_5 = '55555555-5555-4555-8555-555555555555'
const KEY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const KEY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const KEY_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const CTX_1 = 'a'.repeat(64)
const CTX_2 = 'b'.repeat(64)

function makeVariant(id: string, sku: string, priceMinor = 199900, available = 5): VariantSummary {
  return {
    listing_id: id,
    sku,
    label: sku,
    attributes: {},
    media: [],
    price: { amount_minor: priceMinor, currency: 'INR' },
    availability: { in_stock: available > 0, available_quantity: available },
  }
}

function makeDetail(variant: VariantSummary, code = 'ELEC-HP-001'): ProductDetailResponse {
  return {
    mall_slug: 'mallverse',
    store: { slug: 'nextech', name: 'NexTech', floor_code: 'G', floor_name: 'Arrival' },
    category: { slug: 'electronics', name: 'Electronics' },
    product_code: code,
    name: 'Headphones',
    description: null,
    price: variant.price,
    availability: variant.availability,
    media: [],
    variants: [variant],
  }
}

function makeBagRow(id: string, qty: number, unitMinor = 199900, overrides: Partial<ShoppingBagItem> = {}): ShoppingBagItem {
  const status = overrides.status ?? 'available'
  if (status === 'unavailable') {
    return {
      listing_id: id,
      mall_slug: null,
      store: null,
      product_code: null,
      name: null,
      sku: null,
      label: null,
      primary_media: null,
      quantity: qty,
      unit_price: null,
      added_unit_price: { amount_minor: unitMinor, currency: 'INR' },
      price_changed: false,
      availability: null,
      line_total: null,
      status: 'unavailable',
      ...overrides,
    }
  }
  const available = overrides.availability?.available_quantity ?? 10
  return {
    listing_id: id,
    mall_slug: 'mallverse',
    store: { slug: 'nextech', name: 'NexTech', floor_code: 'G' },
    product_code: 'ELEC-HP-001',
    name: 'Headphones',
    sku: 'NT-HP-1',
    label: 'Obsidian',
    primary_media: null,
    quantity: qty,
    unit_price: { amount_minor: unitMinor, currency: 'INR' },
    added_unit_price: { amount_minor: unitMinor, currency: 'INR' },
    price_changed: false,
    availability: { in_stock: available > 0, available_quantity: available },
    line_total: status === 'out_of_stock' ? null : { amount_minor: String(BigInt(unitMinor) * BigInt(qty)), currency: 'INR' },
    status,
    ...overrides,
  }
}

function makeWishRow(id: string, overrides: Partial<ShoppingWishlistItem> = {}): ShoppingWishlistItem {
  const status = overrides.status ?? 'available'
  if (status === 'unavailable') {
    return {
      listing_id: id,
      mall_slug: null,
      store: null,
      product_code: null,
      name: null,
      sku: null,
      label: null,
      primary_media: null,
      unit_price: null,
      availability: null,
      status: 'unavailable',
      ...overrides,
    }
  }
  return {
    listing_id: id,
    mall_slug: 'mallverse',
    store: { slug: 'nextech', name: 'NexTech', floor_code: 'G' },
    product_code: 'ELEC-HP-001',
    name: 'Headphones',
    sku: 'NT-HP-1',
    label: 'Obsidian',
    primary_media: null,
    unit_price: { amount_minor: 199900, currency: 'INR' },
    availability: { in_stock: true, available_quantity: 5 },
    status,
    ...overrides,
  }
}

function makeSnapshot(
  revision: number,
  bag: readonly ShoppingBagItem[] = [],
  wishlist: readonly ShoppingWishlistItem[] = [],
): ShoppingSnapshot {
  const incomplete = bag.some(b => b.status === 'unavailable' || b.status === 'out_of_stock' || b.status === 'exceeds_stock')
  const totalMinor = bag.reduce((sum, b) => sum + (b.line_total ? BigInt(b.line_total.amount_minor) : 0n), 0n)
  return {
    revision,
    limits: { max_bag_items: 50, max_item_quantity: 20, max_wishlist_items: 100 },
    retry_windows_seconds: { item_operation: 120, guest_merge: 3600 },
    summary: {
      bag_line_count: bag.length,
      bag_unit_count: bag.reduce((sum, b) => sum + b.quantity, 0),
      wishlist_count: wishlist.length,
      subtotal: bag.length === 0 || incomplete ? null : { amount_minor: String(totalMinor), currency: 'INR' },
      subtotal_status: bag.length === 0 ? 'empty' : incomplete ? 'incomplete' : 'ready',
      is_estimate: true,
    },
    bag,
    wishlist,
  }
}

function makeGetSnapshot(
  revision: number,
  ctx = CTX_1,
  bag: readonly ShoppingBagItem[] = [],
  wishlist: readonly ShoppingWishlistItem[] = [],
): ShoppingGetSnapshot {
  return { ...makeSnapshot(revision, bag, wishlist), merge_context: ctx }
}

function makeReceipt(overrides: Partial<MergeReceipt> = {}): MergeReceipt {
  return {
    policy: 'max',
    original_revision: 1,
    accepted: { bag: [], wishlist: [] },
    already_represented: { bag: [], wishlist: [] },
    adjusted: [],
    unavailable: [],
    unknown_listings: [],
    overflow: { bag: [], wishlist: [] },
    ...overrides,
  }
}

function memStorage(initial: Guest | null = emptyGuest, failWrite = false) {
  let raw: string | null = initial ? JSON.stringify(initial) : null
  let marker: string | null = null
  const storage: ShoppingStorage = {
    read: () => raw,
    write: next => {
      if (failWrite) throw new Error('QuotaExceededError')
      raw = next
    },
    readMarker: () => marker,
    writeMarker: next => {
      if (failWrite) throw new Error('QuotaExceededError')
      marker = next
    },
    removeMarker: () => { marker = null },
  }
  return {
    storage,
    setRaw: (v: string | null) => { raw = v },
    getRaw: () => raw,
    setMarker: (v: string | null) => { marker = v },
    getMarker: () => marker,
  }
}

function fakeLocks(): LockManagerLike {
  let chain: Promise<unknown> = Promise.resolve()
  return {
    request<T>(_name: string, cb: () => Promise<T> | T): Promise<T> {
      const next = chain.then(() => cb(), () => cb())
      chain = next.catch(() => undefined)
      return next
    },
  }
}

function fakeChannelPair() {
  const peers: BroadcastChannelLike[] = []
  const make = (): BroadcastChannelLike => {
    const ch: BroadcastChannelLike = {
      onmessage: null,
      postMessage(msg) {
        for (const peer of peers) {
          if (peer !== ch) peer.onmessage?.({ data: msg } as MessageEvent<unknown>)
        }
      },
      close() {
        const idx = peers.indexOf(ch)
        if (idx >= 0) peers.splice(idx, 1)
      },
    }
    peers.push(ch)
    return ch
  }
  return { make, sentMessages: [] as unknown[] }
}

function flush() {
  return new Promise(resolve => setTimeout(resolve, 10))
}

function problemResponse(status: number, code: string, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, request_id: 'req-1' }), {
    status,
    headers: { 'Content-Type': 'application/problem+json', ...headers },
  })
}

function keySequence(...keys: string[]) {
  let idx = 0
  return () => keys[idx++] ?? `99999999-9999-4999-8999-${String(idx).padStart(12, '0')}`
}

// ---------- PROXY & API PARSER TESTS ----------

test('Vite scoped cookie forwarding covers all shopping routes and blocks unrelated paths', () => {
  const proxy = apiProxy()
  const cookie = `mallverse_session_${proxy.scope}=live-cookie`
  const paths = [
    '/api/v1/account/shopping',
    '/api/v1/account/shopping/bag/items',
    `/api/v1/account/shopping/bag/items/${ID_1}`,
    `/api/v1/account/shopping/bag/items/${ID_1}?expected_revision=3`,
    '/api/v1/account/shopping/wishlist/items',
    `/api/v1/account/shopping/wishlist/items/${ID_1}?expected_revision=0`,
    `/api/v1/account/shopping/wishlist/items/${ID_1}/move-to-bag`,
    '/api/v1/account/shopping/merge',
  ]
  for (const path of paths) {
    const req = new IncomingMessage(new Socket())
    req.url = path
    req.headers = { cookie, 'x-mallverse-target': proxy.scope }
    const res = new ServerResponse(req)
    proxy.proxy.bypass!(req, res, proxy.proxy)
    assert.equal(req.headers.cookie, 'mallverse_session=live-cookie', path)
  }
  const blocked = ['/api/v1/account/shopping/../malls', '/api/v1/account/shopping//merge', '/api/v1/malls']
  for (const path of blocked) {
    const req = new IncomingMessage(new Socket())
    req.url = path
    req.headers = { cookie, 'x-mallverse-target': proxy.scope }
    const res = new ServerResponse(req)
    proxy.proxy.bypass!(req, res, proxy.proxy)
    assert.equal(req.headers.cookie, undefined, path)
  }
})

test('strict API parsers validate exact BigInt money, unavailable metadata privacy, and receipts', () => {
  const huge = '18014398509481982'
  const snap = makeGetSnapshot(4, CTX_1, [
    makeBagRow(ID_1, 2, Number.MAX_SAFE_INTEGER),
    makeBagRow(ID_2, 1, 50000, { status: 'unavailable' }),
  ])
  const parsed = parseShoppingGetSnapshot({ ...snap, summary: { ...snap.summary, subtotal: null, subtotal_status: 'incomplete' } })
  assert.ok(parsed)
  assert.equal(parsed.bag[0].line_total?.amount_minor, huge)
  assert.equal(formatExactMoney(parsed.bag[0].line_total!), '₹18,01,43,98,50,94,819.82')
  assert.equal(formatExactMoney({ amount_minor: '90071992547409930123', currency: 'INR' }), '₹9,00,71,99,25,47,40,99,301.23')
  assert.equal(formatExactMoney({ amount_minor: '0', currency: 'INR' }), '₹0.00')
  assert.match(formatExactMoney({ amount_minor: '1', currency: 'JPY' }), /0\.01$/)
  assert.equal(parseShoppingGetSnapshot({ ...snap, bag: [
    makeBagRow(ID_1, 2, 199900, { line_total: { amount_minor: huge, currency: 'INR' } }),
    snap.bag[1],
  ] }), null)

  // Reject unpublished metadata leaked on unavailable row.
  const leaked = structuredClone(snap) as Record<string, unknown>
  ;(leaked.bag as Record<string, unknown>[])[1].name = 'Secret Draft'
  assert.equal(parseShoppingGetSnapshot(leaked), null)

  // Reject unsafe asset key.
  const badMedia = makeGetSnapshot(1, CTX_1, [
    makeBagRow(ID_1, 1, 1000, {
      primary_media: { kind: 'image', asset_key: '../private/draft.png', licence_ref: 'LIC', alt_text: null, sort_order: 0 },
    }),
  ])
  assert.equal(parseShoppingGetSnapshot(badMedia), null)

  // Reject float or non-integer string totals.
  const badTotal = structuredClone(makeGetSnapshot(1, CTX_1, [makeBagRow(ID_1, 1, 1000)])) as Record<string, unknown>
  ;(badTotal.bag as Record<string, unknown>[])[0].line_total = { amount_minor: '10.00', currency: 'INR' }
  assert.equal(parseShoppingGetSnapshot(badTotal), null)

  // Reject missing merge_context on GET.
  assert.equal(parseShoppingGetSnapshot(makeSnapshot(1)), null)

  // Validate protected op response and merge response.
  assert.ok(parseProtectedOperationResponse({
    ...makeSnapshot(2),
    replayed: true,
    operation: { key: KEY_A, kind: 'bag_add', revision: 1, receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
  }, 'bag_add'))
  assert.ok(parseMergeResponse({
    ...makeSnapshot(3),
    replayed: false,
    merge_id: KEY_B,
    receipt: makeReceipt({ original_revision: 3, accepted: { bag: [{ listing_id: ID_1, applied_quantity: 2 }], wishlist: [ID_2] } }),
  }))
})

test('shopping API sends proper CSRF, empty DELETE body, query-only expected_revision, and enforces 8192-byte limit', async () => {
  const calls: Array<{ url: string; method: string; headers: Headers; body: BodyInit | null | undefined }> = []
  const api = createShoppingApi(async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body })
    return Response.json(makeSnapshot(1))
  })
  await api.removeBagItem(ID_1, 7)
  await api.removeWishlistItem(ID_2, 0)
  await api.addWishlistItem({ listing_id: ID_3, expected_revision: 1 })

  assert.equal(calls[0].url, `/api/v1/account/shopping/bag/items/${ID_1}?expected_revision=7`)
  assert.equal(calls[0].method, 'DELETE')
  assert.equal(calls[0].body, undefined)
  assert.equal(calls[0].headers.get('Content-Type'), null)
  assert.equal(calls[0].headers.get('X-MallVerse-CSRF'), '1')
  assert.equal(calls[1].url, `/api/v1/account/shopping/wishlist/items/${ID_2}?expected_revision=0`)
  assert.equal(calls[2].headers.get('Content-Type'), 'application/json')
  assert.deepEqual(JSON.parse(String(calls[2].body)), { listing_id: ID_3, expected_revision: 1 })

  // Oversized merge rejected locally before network call.
  const hugeList = Array.from({ length: 51 }, (_, i) => ({
    listing_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    quantity: 1,
  }))
  const tooBig = await api.merge({ merge_id: KEY_A, merge_context: CTX_1, expected_revision: 0, bag: hugeList, wishlist: [] })
  assert.equal(tooBig.ok, false)
  const bag = hugeList.slice(0, 50).map(item => ({ ...item, quantity: 20 }))
  const wishlist = Array.from({ length: 100 }, (_, i) => '00000000-0000-4000-9000-' + String(i).padStart(12, '0'))
  await api.merge({ merge_id: KEY_A, merge_context: CTX_1, expected_revision: Number.MAX_SAFE_INTEGER, bag, wishlist })
  assert.equal(new TextEncoder().encode(String(calls[3].body)).byteLength, 7492)
  assert.equal(calls[3].headers.get('X-MallVerse-CSRF'), '1')
})

// ---------- GUEST SHOPPING (1-7) ----------

test('guest storage compatibility, persistence, reload, corruption, write failure, and concurrent guest changes', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 10000, 5)
  const v2 = makeVariant(ID_2, 'SKU-2', 20000, 5)
  const item1 = itemFrom(makeDetail(v1, 'P1'), v1)
  const item2 = itemFrom(makeDetail(v2, 'P2'), v2)
  const store = memStorage({ version: 1, bag: [{ ...item1, quantity: 2 }], saved: [item2] })
  const channels = fakeChannelPair()
  const ctrl = createShoppingController({
    storage: store.storage,
    api: createShoppingApi(async () => problemResponse(401, 'authentication_required')),
    fetchDetail: async (_m, _s, code) => code === 'P1' ? makeDetail(v1, 'P1') : makeDetail(v2, 'P2'),
    locks: fakeLocks(),
    createChannel: channels.make,
  })
  ctrl.bindSession(null, 0, { state: 'guest' })
  await flush()
  assert.equal(ctrl.snapshot().guest.bag[0].quantity, 2)
  assert.equal(ctrl.snapshot().guest.saved.length, 1)

  // Concurrent guest wishlist + bag mutations preserve both writes under lock.
  await Promise.all([
    ctrl.toggleSaved(item1),
    ctrl.increase(item2, 'product'),
  ])
  const savedAfter = restoreGuest(store.getRaw())
  assert.equal(savedAfter.bag.length, 2)
  assert.equal(savedAfter.saved.length, 2)

  // Corrupted storage leaves both the last readable list and the raw value recoverable.
  store.setRaw('{bad-json')
  ctrl.restore()
  await flush()
  assert.deepEqual(ctrl.snapshot().guest, savedAfter)
  assert.ok(ctrl.snapshot().warning)
  await ctrl.toggleSaved(item1)
  assert.equal(store.getRaw(), '{bad-json')

  // Write failure still updates in-memory state and warns customer.
  const deniedStore = memStorage(emptyGuest, true)
  const deniedCtrl = createShoppingController({
    storage: deniedStore.storage,
    api: createShoppingApi(async () => problemResponse(401, 'authentication_required')),
    fetchDetail: async () => makeDetail(v1, 'P1'),
    locks: fakeLocks(),
  })
  deniedCtrl.bindSession(null, 0, { state: 'guest' })
  await deniedCtrl.increase(item1, 'product')
  assert.equal(deniedCtrl.snapshot().guest.bag.length, 1)
  assert.match(deniedCtrl.snapshot().warning!, /Storage unavailable/)
  assert.equal(parseGuestMergeMarker('{bad')?.state, 'interrupted')
})

// ---------- AUTHENTICATED SHOPPING (8-18) ----------

test('authenticated restoration, bag/wishlist CRUD, move-to-bag, logout isolation, account switch, and session expiry', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 15000, 5)
  const item1 = itemFrom(makeDetail(v1, 'P1'), v1)
  let serverSnap = makeGetSnapshot(0, CTX_1)
  let unauthorizedFired = 0
  const apiLog: Array<{ method: string; path: string; body?: Record<string, unknown> }> = []

  const api = createShoppingApi(async (url, init) => {
    const path = String(url)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    apiLog.push({ method, path, body })

    if (method === 'GET') return Response.json(serverSnap)
    if (path.endsWith('/bag/items') && method === 'POST') {
      assert.equal(body?.expected_revision, serverSnap.revision)
      assert.deepEqual(body?.expected_unit_price, { amount_minor: 15000, currency: 'INR' })
      serverSnap = makeGetSnapshot(serverSnap.revision + 1, serverSnap.merge_context, [makeBagRow(ID_1, 1, 15000)], serverSnap.wishlist)
      return Response.json({
        ...serverSnap,
        replayed: false,
        operation: { key: body?.operation_key, kind: 'bag_add', revision: serverSnap.revision, receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
      })
    }
    if (path.includes('/bag/items/') && method === 'PATCH') {
      serverSnap = makeGetSnapshot(serverSnap.revision + 1, serverSnap.merge_context, [makeBagRow(ID_1, Number(body?.quantity), 15000)], serverSnap.wishlist)
      return Response.json(serverSnap)
    }
    if (path.includes('/bag/items/') && method === 'DELETE') {
      assert.ok(path.endsWith(`expected_revision=${serverSnap.revision}`))
      serverSnap = makeGetSnapshot(serverSnap.revision + 1, serverSnap.merge_context, [], serverSnap.wishlist)
      return Response.json(serverSnap)
    }
    if (path.endsWith('/wishlist/items') && method === 'POST') {
      assert.equal(body?.expected_revision, serverSnap.revision)
      serverSnap = makeGetSnapshot(serverSnap.revision + 1, serverSnap.merge_context, serverSnap.bag, [makeWishRow(ID_1)])
      return Response.json(serverSnap)
    }
    if (path.endsWith('/move-to-bag') && method === 'POST') {
      serverSnap = makeGetSnapshot(serverSnap.revision + 1, serverSnap.merge_context, [makeBagRow(ID_1, 1, 15000)], [])
      return Response.json({
        ...serverSnap,
        replayed: false,
        operation: { key: body?.operation_key, kind: 'wishlist_move', revision: serverSnap.revision, receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
      })
    }
    if (path.includes('/wishlist/items/') && method === 'DELETE') {
      serverSnap = makeGetSnapshot(serverSnap.revision + 1, serverSnap.merge_context, serverSnap.bag, [])
      return Response.json(serverSnap)
    }
    return problemResponse(401, 'authentication_required')
  })

  const store = memStorage(emptyGuest)
  const ctrl = createShoppingController({
    storage: store.storage,
    api,
    locks: fakeLocks(),
    generateKey: keySequence(KEY_A, KEY_B, KEY_C),
    onUnauthorized: () => { unauthorizedFired++ },
  })

  ctrl.bindSession('cust-a', 1, { state: 'authenticated' })
  await flush()
  assert.equal(ctrl.snapshot().mode, 'auth-ready')
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.bag_unit_count, 0)

  // Add -> Qty 3 -> Save wishlist -> Remove bag -> Move wishlist to bag -> Remove bag.
  assert.equal(await ctrl.increase(item1, 'product'), undefined)
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.bag_unit_count, 1)
  assert.equal(await ctrl.updateAuthBagQuantity(ctrl.snapshot().auth.snapshot!.bag[0], 3), undefined)
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.subtotal?.amount_minor, '45000')
  assert.equal(await ctrl.toggleSaved(item1), undefined)
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.wishlist_count, 1)
  assert.equal(await ctrl.remove('bag', ID_1), undefined)
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.bag_unit_count, 0)
  assert.equal(await ctrl.moveAuthWishlistToBag(ID_1, 'Headphones'), undefined)
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.bag_unit_count, 1)
  assert.equal(ctrl.snapshot().auth.snapshot?.summary.wishlist_count, 0)

  // Ensure authenticated data NEVER enters guest localStorage.
  assert.deepEqual(restoreGuest(store.getRaw()), emptyGuest)

  // Switch to customer B clears A's state immediately.
  serverSnap = makeGetSnapshot(0, CTX_2, [makeBagRow(ID_2, 2, 99000)])
  ctrl.bindSession('cust-b', 2, { state: 'authenticated' })
  assert.equal(ctrl.snapshot().auth.snapshot, null)
  await flush()
  assert.equal(ctrl.snapshot().auth.snapshot?.bag[0].listing_id, ID_2)

  // Logout clears authenticated state completely.
  ctrl.bindSession(null, 3, { state: 'guest' })
  assert.equal(ctrl.snapshot().mode, 'guest')
  assert.equal(ctrl.snapshot().auth.snapshot, null)

  // Session expiry triggers unauthorized handler and clears state.
  ctrl.bindSession('cust-b', 4, { state: 'authenticated' })
  await flush()
  const origApi = createShoppingApi(async () => problemResponse(401, 'authentication_required'))
  const expCtrl = createShoppingController({
    storage: store.storage,
    api: origApi,
    locks: fakeLocks(),
    onUnauthorized: () => { unauthorizedFired++ },
  })
  expCtrl.bindSession('cust-b', 1, { state: 'authenticated' })
  await flush()
  assert.equal(unauthorizedFired, 1)
  assert.equal(expCtrl.snapshot().mode, 'guest')
})

// ---------- MERGE (19-33) ----------

test('Max merge reconciliation handles every receipt category, concurrent guest edits, and preserves unresolved intent', () => {
  const mk = (id: string, qty: number) => ({
    ...itemFrom(makeDetail(makeVariant(id, `SKU-${id.slice(0, 4)}`, 1000, 10)), makeVariant(id, `SKU-${id.slice(0, 4)}`, 1000, 10)),
    quantity: qty,
  })
  const wmk = (id: string) => itemFrom(makeDetail(makeVariant(id, `W-${id.slice(0, 4)}`, 1000, 10)), makeVariant(id, `W-${id.slice(0, 4)}`, 1000, 10))

  const frozen = {
    bag: [mk(ID_1, 2), mk(ID_2, 5), mk(ID_3, 1), mk(ID_4, 1), mk(ID_5, 3)],
    saved: [wmk(ID_1), wmk(ID_2), wmk(ID_3)],
  }
  // Simulate concurrent local change to ID_1 (qty changed 2->4) and a brand new item added during merge.
  const current: Guest = {
    version: 1,
    bag: [mk(ID_1, 4), mk(ID_2, 5), mk(ID_3, 1), mk(ID_4, 1), mk(ID_5, 3)],
    saved: [wmk(ID_1), wmk(ID_2), wmk(ID_3)],
  }
  const receipt = makeReceipt({
    accepted: { bag: [{ listing_id: ID_1, applied_quantity: 2 }], wishlist: [ID_1] },
    already_represented: { bag: [], wishlist: [] },
    adjusted: [{ listing_id: ID_2, reason: 'capped_to_stock', requested_quantity: 5, applied_quantity: 3 }],
    unavailable: [{ list: 'bag', listing_id: ID_3, reason: 'out_of_stock' }, { list: 'wishlist', listing_id: ID_2, reason: 'listing_unavailable' }],
    unknown_listings: [{ list: 'bag', listing_id: ID_4 }, { list: 'wishlist', listing_id: ID_3 }],
    overflow: { bag: [{ listing_id: ID_5, quantity: 3 }], wishlist: [] },
  })
  const { nextGuest, summary } = reconcileGuestWithReceipt(current, frozen, receipt)
  assert.equal(summary.removedWishlist, 1) // ID_1 wishlist cleared
  assert.equal(summary.removedBag, 0) // ID_1 bag modified 2->4 concurrently, so preserved!
  assert.equal(summary.keptModified, 1)
  assert.equal(summary.keptAdjusted, 1) // ID_2 kept with original desired qty 5
  assert.equal(summary.keptUnavailable, 2)
  assert.equal(summary.keptUnknown, 2)
  assert.equal(summary.keptOverflow, 1)
  assert.equal(nextGuest.bag.find(l => l.listingId === ID_1)?.quantity, 4)
  assert.equal(nextGuest.bag.find(l => l.listingId === ID_2)?.quantity, 5)
  assert.deepEqual(nextGuest.saved.map(i => i.listingId), [ID_2, ID_3])
})

test('auto-merge on interactive sign-in, interrupted merge blocks cross-session/same-customer transfer, and missing Web Locks disables auto-merge', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 10000, 10)
  const item1 = itemFrom(makeDetail(v1), v1)
  const store = memStorage({ version: 1, bag: [{ ...item1, quantity: 2 }], saved: [item1] })
  let mergeCalls = 0
  let failMerge = false
  let serverCtx = CTX_1

  const api = createShoppingApi(async (url, init) => {
    if (String(url).endsWith('/merge')) {
      mergeCalls++
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      assert.equal(body.merge_context, serverCtx)
      if (failMerge) return problemResponse(503, 'service_not_ready')
      return Response.json({
        ...makeSnapshot(2, [makeBagRow(ID_1, 3, 10000)], [makeWishRow(ID_1)]),
        replayed: mergeCalls > 1,
        merge_id: body.merge_id,
        receipt: makeReceipt({
          original_revision: 1,
          already_represented: { bag: [{ listing_id: ID_1, applied_quantity: 3 }], wishlist: [ID_1] },
        }),
      })
    }
    return Response.json(makeGetSnapshot(0, serverCtx, [makeBagRow(ID_1, 3, 10000)]))
  })

  // Missing Web Locks: automatic merge disabled, guest data untouched.
  const noLockCtrl = createShoppingController({ storage: store.storage, api, locks: null })
  noLockCtrl.bindSession('cust-a', 1, { state: 'authenticated', interactiveSignIn: true })
  await flush()
  assert.equal(mergeCalls, 0)
  assert.equal(noLockCtrl.snapshot().auth.merge.state, 'locks-unavailable')
  assert.equal(restoreGuest(store.getRaw()).bag.length, 1)

  // Interrupted merge under session 1 MUST NOT transfer into replacement session 2 (even same customer!).
  failMerge = true
  const ctrl = createShoppingController({ storage: store.storage, api, locks: fakeLocks(), generateKey: keySequence(KEY_A, KEY_B) })
  ctrl.bindSession('cust-a', 1, { state: 'authenticated', interactiveSignIn: true })
  await flush()
  assert.equal(mergeCalls, 1)
  assert.equal(ctrl.snapshot().auth.merge.state, 'uncertain')
  assert.equal(ctrl.snapshot().auth.merge.canRetrySameOperation, true)
  assert.ok(store.getMarker())

  // Replacement session for same customer (cust-a, epoch 2, new merge_context).
  serverCtx = CTX_2
  ctrl.bindSession('cust-a', 2, { state: 'authenticated', interactiveSignIn: true })
  await flush()
  assert.equal(mergeCalls, 1) // Must NOT auto-submit previous session's merge!
  assert.equal(ctrl.snapshot().auth.merge.state, 'interrupted')
  assert.equal(ctrl.snapshot().auth.merge.canRetrySameOperation, false)
  assert.equal(ctrl.snapshot().auth.merge.canStartFreshMerge, true)

  // Explicit approved merge under new session uses new merge_id and new merge_context.
  failMerge = false
  assert.equal(await ctrl.startExplicitMerge(), undefined)
  assert.equal(mergeCalls, 2)
  assert.deepEqual(restoreGuest(store.getRaw()), emptyGuest)
  assert.equal(store.getMarker(), null)
})

test('exact merge replay with newer snapshot still reconciles original guest snapshot safely', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 10000, 10)
  const item1 = itemFrom(makeDetail(v1), v1)
  const store = memStorage({ version: 1, bag: [{ ...item1, quantity: 2 }], saved: [] })
  let attempts = 0
  const sentIds: string[] = []

  const api = createShoppingApi(async (url, init) => {
    if (String(url).endsWith('/merge')) {
      attempts++
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      sentIds.push(String(body.merge_id))
      if (attempts === 1) throw new Error('Network lost after server commit')
      // Return newer snapshot (bag empty because customer removed item later),
      // while receipt still reflects the original accepted merge!
      return Response.json({
        ...makeSnapshot(5, [], []),
        replayed: true,
        merge_id: body.merge_id,
        receipt: makeReceipt({
          original_revision: 1,
          accepted: { bag: [{ listing_id: ID_1, applied_quantity: 2 }], wishlist: [] },
        }),
      })
    }
    return Response.json(makeGetSnapshot(0, CTX_1))
  })

  const ctrl = createShoppingController({ storage: store.storage, api, locks: fakeLocks(), generateKey: keySequence(KEY_A) })
  ctrl.bindSession('cust-a', 1, { state: 'authenticated', interactiveSignIn: true })
  await flush()
  assert.equal(attempts, 1)
  assert.equal(ctrl.snapshot().auth.merge.canRetrySameOperation, true)
  assert.equal(restoreGuest(store.getRaw()).bag.length, 1)

  assert.equal(await ctrl.retryMerge(), undefined)
  assert.equal(attempts, 2)
  assert.equal(sentIds[0], sentIds[1]) // Exact same merge_id replayed!
  assert.deepEqual(restoreGuest(store.getRaw()), emptyGuest)
  assert.equal(ctrl.snapshot().auth.snapshot?.revision, 5)
})

// ---------- CONCURRENCY, IDEMPOTENCY, PRICE, 429 & FAILURE (34-50) ----------

test('duplicate clicks, revision conflict, delayed wishlist add after removal, and stale response after logout', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 10000, 10)
  const item1 = itemFrom(makeDetail(v1), v1)
  let serverRev = 1
  let postCount = 0
  let releaseDelayed!: (res: Response) => void
  let scenario: 'normal' | 'conflict' | 'slow-logout' = 'normal'

  const api = createShoppingApi(async (_url, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return Response.json(makeGetSnapshot(serverRev, CTX_1, [], []))
    }
    postCount++
    if (scenario === 'conflict') {
      serverRev = 4
      return problemResponse(409, 'revision_conflict')
    }
    if (scenario === 'slow-logout') {
      return new Promise<Response>(resolve => { releaseDelayed = resolve })
    }
    serverRev++
    return Response.json({
      ...makeSnapshot(serverRev, [makeBagRow(ID_1, 1, 10000)]),
      replayed: false,
      operation: { key: KEY_A, kind: 'bag_add', revision: serverRev, receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
    })
  })

  const ctrl = createShoppingController({ storage: memStorage().storage, api, locks: fakeLocks(), generateKey: keySequence(KEY_A, KEY_B, KEY_C) })
  ctrl.bindSession('cust-a', 1, { state: 'authenticated' })
  await flush()

  // Duplicate clicks send only ONE add request.
  await Promise.all([ctrl.increase(item1, 'product'), ctrl.increase(item1, 'product')])
  assert.equal(postCount, 1)

  // Revision conflict refreshes authoritative state instead of blindly replaying.
  scenario = 'conflict'
  const conflictMsg = await ctrl.toggleSaved(item1)
  assert.match(conflictMsg!, /changed elsewhere/)
  assert.equal(ctrl.snapshot().auth.snapshot?.revision, 4)

  // Stale response completing after logout cannot repopulate snapshot.
  scenario = 'slow-logout'
  const pendingAdd = ctrl.increase(item1, 'product')
  await flush()
  ctrl.bindSession(null, 2, { state: 'guest' })
  releaseDelayed(Response.json({
    ...makeSnapshot(99, [makeBagRow(ID_1, 1, 10000)]),
    replayed: false,
    operation: { key: KEY_C, kind: 'bag_add', revision: 99, receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
  }))
  await pendingAdd
  assert.equal(ctrl.snapshot().mode, 'guest')
  assert.equal(ctrl.snapshot().auth.snapshot, null)
})

test('price change acknowledgement sends exact expected_unit_price and handles repeated price shifts safely', async () => {
  const sentPrices: unknown[] = []
  let stage = 0
  const api = createShoppingApi(async (url, init) => {
    if (init?.method === 'GET') {
      return Response.json(makeGetSnapshot(stage + 1, CTX_1, [
        makeBagRow(ID_1, 1, stage === 0 ? 25000 : 28000, {
          added_unit_price: { amount_minor: 20000, currency: 'INR' },
          price_changed: true,
          status: 'price_changed',
        }),
      ]))
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    sentPrices.push(body.expected_unit_price)
    if (stage === 0) {
      stage = 1
      return problemResponse(409, 'price_conflict')
    }
    return Response.json(makeSnapshot(10, [
      makeBagRow(ID_1, 1, 28000, {
        added_unit_price: { amount_minor: 28000, currency: 'INR' },
        price_changed: false,
        status: 'available',
      }),
    ]))
  })

  const ctrl = createShoppingController({ storage: memStorage().storage, api, locks: fakeLocks() })
  ctrl.bindSession('cust-a', 1, { state: 'authenticated' })
  await flush()

  // Increasing while price_changed is blocked until explicit acknowledgement.
  const line1 = ctrl.snapshot().auth.snapshot!.bag[0]
  assert.match((await ctrl.updateAuthBagQuantity(line1, 2))!, /updated price/)
  assert.equal(sentPrices.length, 0)

  // First accept hits repeated price_conflict -> refreshes to 28000.
  assert.match((await ctrl.acceptAuthPriceChange(line1))!, /price changed/i)
  assert.deepEqual(sentPrices[0], { amount_minor: 25000, currency: 'INR' })
  assert.equal(ctrl.snapshot().auth.snapshot?.bag[0].unit_price?.amount_minor, 28000)

  // Second accept confirms exact 28000.
  const line2 = ctrl.snapshot().auth.snapshot!.bag[0]
  assert.equal(await ctrl.acceptAuthPriceChange(line2), undefined)
  assert.deepEqual(sentPrices[1], { amount_minor: 28000, currency: 'INR' })
  assert.equal(ctrl.snapshot().auth.snapshot?.bag[0].price_changed, false)
})

test('HTTP 429 Retry-After, operation capacity, timeout replay preservation, and expired idempotency window', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 10000, 10)
  const item1 = itemFrom(makeDetail(v1), v1)
  let currentTime = 1_000_000
  const sentKeys: string[] = []
  let mode: '429-cap' | 'timeout' | 'replay-ok' = '429-cap'

  const api = createShoppingApi(async (_url, init) => {
    if (init?.method === 'GET') return Response.json(makeGetSnapshot(1, CTX_1))
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    sentKeys.push(String(body.operation_key))
    if (mode === '429-cap') {
      return problemResponse(429, 'operation_capacity', { 'Retry-After': '15' })
    }
    if (mode === 'timeout') {
      throw new Error('Request timeout')
    }
    return Response.json({
      ...makeSnapshot(2, [makeBagRow(ID_1, 1, 10000)]),
      replayed: true,
      operation: { key: body.operation_key, kind: 'bag_add', revision: 2, receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
    })
  })

  const ctrl = createShoppingController({
    storage: memStorage().storage,
    api,
    locks: fakeLocks(),
    now: () => currentTime,
    generateKey: keySequence(KEY_A, KEY_B, KEY_C),
  })
  ctrl.bindSession('cust-a', 1, { state: 'authenticated' })
  await flush()

  // 429 operation_capacity blocks immediate retry loop.
  assert.match((await ctrl.increase(item1, 'product'))!, /0:15/)
  assert.match((await ctrl.increase(item1, 'product'))!, /0:15/)
  assert.equal(sentKeys.length, 1)

  // Advance past Retry-After, hit timeout -> preserves exact operation_key!
  currentTime += 16_000
  mode = 'timeout'
  assert.ok(await ctrl.increase(item1, 'product'))
  assert.ok(ctrl.snapshot().auth.pendingRetryOp)
  const retryKey = sentKeys[1]

  // A throttled retry may follow an earlier commit. It must retain the frozen key.
  mode = '429-cap'
  assert.match((await ctrl.retryPendingProtectedOp())!, /0:15/)
  assert.equal(sentKeys[2], retryKey)
  assert.ok(ctrl.snapshot().auth.pendingRetryOp)
  currentTime += 16_000

  // Retry within 120s window replays the exact frozen key.
  mode = 'replay-ok'
  assert.equal(await ctrl.retryPendingProtectedOp(), undefined)
  assert.equal(sentKeys[3], retryKey)
  assert.equal(ctrl.snapshot().auth.pendingRetryOp, null)
  assert.equal(ctrl.snapshot().auth.snapshot?.bag.length, 1)

  // Timeout followed by TTL expiration forces refresh instead of blind replay.
  mode = 'timeout'
  assert.ok(await ctrl.increase(item1, 'product'))
  currentTime += 125_000
  assert.match((await ctrl.retryPendingProtectedOp())!, /timed out/)
  assert.equal(ctrl.snapshot().auth.pendingRetryOp, null)
})

test('delayed wishlist add after removal, offline recovery, and private-data-free BroadcastChannel signals', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1', 10000, 10)
  const item1 = itemFrom(makeDetail(v1), v1)
  const broadcastSent: unknown[] = []
  let online = true
  let serverRev = 2
  let wishRows: ShoppingWishlistItem[] = [makeWishRow(ID_1)]
  let rejectStaleWishAdd = false

  const api = createShoppingApi(async (url, init) => {
    const path = String(url)
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return Response.json(makeGetSnapshot(serverRev, CTX_1, [], wishRows))
    }
    if (path.includes('/wishlist/items/') && method === 'DELETE') {
      serverRev = 3
      wishRows = []
      return Response.json(makeSnapshot(serverRev, [], wishRows))
    }
    if (path.endsWith('/wishlist/items') && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      assert.equal(typeof body.expected_revision, 'number')
      if (rejectStaleWishAdd) {
        return problemResponse(409, 'revision_conflict')
      }
      serverRev++
      wishRows = [makeWishRow(ID_1)]
      return Response.json(makeSnapshot(serverRev, [], wishRows))
    }
    return problemResponse(503, 'service_not_ready')
  })

  const ctrl = createShoppingController({
    storage: memStorage().storage,
    api,
    locks: fakeLocks(),
    isOnline: () => online,
    createChannel: () => ({
      onmessage: null,
      postMessage(msg) { broadcastSent.push(msg) },
      close() {},
    }),
  })
  ctrl.bindSession('cust-a', 1, { state: 'authenticated' })
  await flush()
  assert.equal(ctrl.snapshot().auth.snapshot?.wishlist.length, 1)

  // Remove wishlist item, then simulate stale add conflict -> item stays removed!
  assert.equal(await ctrl.remove('saved', ID_1), undefined)
  assert.equal(ctrl.snapshot().auth.snapshot?.wishlist.length, 0)
  rejectStaleWishAdd = true
  assert.match((await ctrl.toggleSaved(item1))!, /changed elsewhere/)
  assert.equal(ctrl.snapshot().auth.snapshot?.wishlist.length, 0)

  // Every BroadcastChannel message carries only a signal type — zero private payloads.
  assert.ok(broadcastSent.length >= 1)
  for (const msg of broadcastSent) {
    assert.deepEqual(Object.keys(msg as object), ['type'])
  }

  // Offline marks state offline; reconnect refreshes cleanly.
  online = false
  ctrl.offline()
  assert.equal(ctrl.snapshot().auth.offline, true)
  online = true
  ctrl.markOnline()
  await flush()
  assert.equal(ctrl.snapshot().auth.offline, false)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

test('equal-looking replacement guest intent survives another tab’s confirmed merge', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const item = itemFrom(makeDetail(variant), variant)
  const store = memStorage({ version: 1, bag: [], saved: [item] })
  const locks = fakeLocks()
  const reply = deferred<Response>()
  const submitted = deferred<{ merge_id: string }>()
  const auth = createShoppingController({
    storage: store.storage, locks, generateKey: keySequence(KEY_A),
    api: createShoppingApi(async (_url, init) => {
      if (init?.method === 'GET') return Response.json(makeGetSnapshot(0))
      submitted.resolve(JSON.parse(String(init?.body)))
      return reply.promise
    }),
  })
  const guest = createShoppingController({ storage: store.storage, locks, api: createShoppingApi(async () => problemResponse(401, 'authentication_required')) })
  guest.bindSession(null, 0, { state: 'guest' })
  auth.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  const merge = auth.startExplicitMerge()
  const body = await submitted.promise
  await guest.toggleSaved(item)
  await guest.toggleSaved(item)
  assert.ok(restoreGuest(store.getRaw()).saved[0]?.intentId)
  reply.resolve(Response.json({ ...makeSnapshot(1, [], [makeWishRow(ID_1)]), replayed: false, merge_id: body.merge_id,
    receipt: makeReceipt({ accepted: { bag: [], wishlist: [ID_1] } }),
  }))
  await merge
  assert.equal(restoreGuest(store.getRaw()).saved[0]?.listingId, ID_1)
  assert.equal(auth.snapshot().auth.merge.summary?.keptModified, 1)
})

test('dismissed guest review is durable across reload and a different sign-in', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const store = memStorage({ version: 1, bag: [], saved: [itemFrom(makeDetail(variant), variant)] })
  let submitted = 0
  const api = createShoppingApi(async (_url, init) => {
    if (init?.method === 'POST') submitted++
    return Response.json(makeGetSnapshot(0))
  })
  const ctrl = createShoppingController({ storage: store.storage, api, locks: fakeLocks() })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  ctrl.dismissMergeBanner()
  await flush()
  assert.equal(parseGuestMergeMarker(store.getMarker())?.state, 'interrupted')
  const reloaded = createShoppingController({ storage: store.storage, api, locks: fakeLocks() })
  reloaded.bindSession('customer-b', 1, { state: 'authenticated', interactiveSignIn: true })
  await flush()
  assert.equal(submitted, 0)
  assert.equal(reloaded.snapshot().auth.merge.state, 'interrupted')
  assert.equal(restoreGuest(store.getRaw()).saved.length, 1)
})

test('a receipt waiting for the guest lock cannot reconcile after logout', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const store = memStorage({ version: 1, bag: [], saved: [itemFrom(makeDetail(variant), variant)] })
  const locks = fakeLocks()
  const submitted = deferred<{ merge_id: string }>()
  const reply = deferred<Response>()
  const held = deferred<void>()
  const entered = deferred<void>()
  const ctrl = createShoppingController({
    storage: store.storage, locks,
    api: createShoppingApi(async (_url, init) => {
      if (init?.method === 'GET') return Response.json(makeGetSnapshot(0))
      submitted.resolve(JSON.parse(String(init?.body)))
      return reply.promise
    }),
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  const merge = ctrl.startExplicitMerge()
  const body = await submitted.promise
  const hold = locks.request('mallverse.shopping.guest.v1', async () => {
    entered.resolve()
    await held.promise
  })
  await entered.promise
  reply.resolve(Response.json({ ...makeSnapshot(1, [], [makeWishRow(ID_1)]), replayed: false, merge_id: body.merge_id,
    receipt: makeReceipt({ accepted: { bag: [], wishlist: [ID_1] } }),
  }))
  await flush()
  ctrl.bindSession(null, 2, { state: 'guest' })
  held.resolve()
  await Promise.all([hold, merge])
  assert.equal(restoreGuest(store.getRaw()).saved.length, 1)
  assert.ok(store.getMarker())
  assert.equal(ctrl.snapshot().auth.snapshot, null)
})

test('a failed marker write never submits a merge and lock rejection never falls back to writing', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const item = itemFrom(makeDetail(variant), variant)
  const denied = memStorage({ version: 1, bag: [], saved: [item] }, true)
  let submits = 0
  const api = createShoppingApi(async (_url, init) => {
    if (init?.method === 'POST') submits++
    return Response.json(makeGetSnapshot(0))
  })
  const ctrl = createShoppingController({ storage: denied.storage, api, locks: fakeLocks() })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated', interactiveSignIn: true })
  await flush()
  assert.equal(submits, 0)
  assert.equal(restoreGuest(denied.getRaw()).saved.length, 1)
  assert.equal(denied.getMarker(), null)
  const writable = memStorage()
  const guest = createShoppingController({
    storage: writable.storage, api, locks: { request: async () => { throw new Error('lock denied') } },
  })
  guest.bindSession(null, 0, { state: 'guest' })
  assert.match((await guest.toggleSaved(item))!, /couldn’t be locked/)
  assert.deepEqual(restoreGuest(writable.getRaw()), emptyGuest)
})

test('an ambiguous merge survives throttled replay and a failed reconciliation write', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const store = memStorage({ version: 1, bag: [], saved: [itemFrom(makeDetail(variant), variant)] })
  const requests: string[] = []
  let clock = 100_000
  let failWrite = false
  const ctrl = createShoppingController({
    storage: { ...store.storage, write: raw => {
      if (failWrite) throw new Error('storage denied')
      store.storage.write(raw)
    } },
    now: () => clock, locks: fakeLocks(), generateKey: keySequence(KEY_A),
    api: createShoppingApi(async (_url, init) => {
      if (init?.method === 'GET') return Response.json(makeGetSnapshot(0))
      const raw = String(init?.body)
      requests.push(raw)
      if (requests.length === 1) throw new Error('connection lost after commit')
      if (requests.length === 2) return problemResponse(429, 'rate_limited', { 'Retry-After': '15' })
      return Response.json({ ...makeSnapshot(1, [], [makeWishRow(ID_1)]), replayed: true, merge_id: JSON.parse(raw).merge_id,
        receipt: makeReceipt({ accepted: { bag: [], wishlist: [ID_1] } }),
      })
    }),
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  await ctrl.startExplicitMerge()
  await ctrl.retryMerge()
  assert.ok(ctrl.snapshot().auth.merge.canRetrySameOperation)
  assert.ok(store.getMarker())
  await ctrl.retryMerge()
  assert.equal(requests.length, 2)
  clock += 16_000
  failWrite = true
  await ctrl.retryMerge()
  assert.equal(restoreGuest(store.getRaw()).saved.length, 1)
  assert.ok(ctrl.snapshot().auth.merge.canRetrySameOperation)
  failWrite = false
  await ctrl.retryMerge()
  assert.equal(requests.length, 4)
  assert.ok(requests.every(raw => raw === requests[0]))
  assert.deepEqual(restoreGuest(store.getRaw()), emptyGuest)
})

test('cookie guard blocks a queued write before cross-tab notification and rejects a wrong-customer initial snapshot', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const locks = fakeLocks()
  let cookieOwner = 'a'
  let writes = 0
  const announced = deferred<void>()
  const guard = {
    canWrite: () => true,
    run: <T>(work: () => Promise<T>) => locks.request('session', work),
    checkCustomer: async (id: string) => id === cookieOwner ? 'match' as const : 'changed' as const,
  }
  const api = createShoppingApi(async (_url, init) => {
    if (init?.method !== 'GET') writes++
    return Response.json(cookieOwner === 'a' ? makeGetSnapshot(0, CTX_1) : makeGetSnapshot(0, CTX_2, [makeBagRow(ID_2, 1)]))
  })
  const ctrl = createShoppingController({ storage: memStorage().storage, api, sessionGuard: guard, onUnauthorized: () => announced.resolve() })
  ctrl.bindSession('a', 1, { state: 'authenticated' })
  await flush()
  const hold = deferred<void>()
  const started = deferred<void>()
  const signIn = locks.request('session', async () => {
    started.resolve()
    await hold.promise
    cookieOwner = 'b'
  })
  await started.promise
  const stale = ctrl.increase(itemFrom(makeDetail(variant), variant), 'product')
  hold.resolve()
  await signIn
  assert.match((await stale)!, /sign-in changed/)
  assert.equal(writes, 0)
  assert.equal(ctrl.snapshot().auth.snapshot, null)
  ctrl.bindSession('a', 1, { state: 'authenticated', revalidate: true })
  await announced.promise
  assert.equal(ctrl.snapshot().auth.snapshot, null)
  ctrl.bindSession('b', 2, { state: 'authenticated' })
  await flush()
  assert.equal(ctrl.snapshot().auth.snapshot?.bag[0].listing_id, ID_2)
})

test('same-cookie revalidation preserves an uncertain item, but replacement context clears it', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  let ctx = CTX_1
  const ctrl = createShoppingController({
    storage: memStorage().storage,
    api: createShoppingApi(async (_url, init) => {
      if (init?.method === 'GET') return Response.json(makeGetSnapshot(1, ctx))
      return problemResponse(503, 'service_not_ready')
    }),
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  await ctrl.increase(itemFrom(makeDetail(variant), variant), 'product')
  const version = ctrl.sessionVersion()
  assert.ok(ctrl.snapshot().auth.pendingRetryOp)
  ctrl.bindSession('customer-a', 1, { state: 'authenticated', revalidate: true })
  await flush()
  assert.equal(ctrl.sessionVersion(), version)
  assert.ok(ctrl.snapshot().auth.pendingRetryOp)
  ctx = CTX_2
  ctrl.bindSession('customer-a', 1, { state: 'authenticated', revalidate: true })
  await flush()
  assert.ok(ctrl.sessionVersion() > version)
  assert.equal(ctrl.snapshot().auth.pendingRetryOp, null)
})

test('queued changes keep the revision the customer saw and do not rebase a delayed wishlist add', async () => {
  const v1 = makeVariant(ID_1, 'SKU-1')
  const v2 = makeVariant(ID_2, 'SKU-2')
  const first = deferred<Response>()
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  let rev = 3
  const ctrl = createShoppingController({
    storage: memStorage().storage, generateKey: keySequence(KEY_A),
    api: createShoppingApi(async (path, init) => {
      if (init?.method === 'GET') return Response.json(makeGetSnapshot(rev))
      const body = JSON.parse(String(init?.body))
      requests.push({ path: String(path), body })
      if (requests.length === 1) return first.promise
      if (body.expected_revision !== rev) return problemResponse(409, 'revision_conflict')
      return Response.json(makeSnapshot(++rev, [], [makeWishRow(ID_2)]))
    }),
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  const add = ctrl.increase(itemFrom(makeDetail(v1), v1), 'product')
  const save = ctrl.toggleSaved(itemFrom(makeDetail(v2), v2))
  rev = 4
  first.resolve(Response.json({ ...makeSnapshot(rev, [makeBagRow(ID_1, 1)]), replayed: false,
    operation: { key: KEY_A, revision: rev, kind: 'bag_add', receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } },
  }))
  assert.equal(await add, undefined)
  assert.match((await save)!, /changed elsewhere/)
  assert.deepEqual(requests.map(r => r.body.expected_revision), [3, 3])
  assert.deepEqual(ctrl.snapshot().auth.snapshot?.wishlist, [])
})

test('receipt must identify the submitted operation and classify every guest entry exactly once', async () => {
  let bad: 'duplicate' | 'missing' | 'short' | 'wrong-key' = 'duplicate'
  const api = createShoppingApi(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    if (body.operation_key) return Response.json({ ...makeSnapshot(2), replayed: true,
      operation: { key: KEY_C, revision: 1, kind: 'bag_add', receipt: { listing_id: ID_1, outcome: 'added', applied_quantity: 1 } } })
    return Response.json({ ...makeSnapshot(1), replayed: false, merge_id: bad === 'wrong-key' ? KEY_C : KEY_A,
      receipt: makeReceipt({
        accepted: { bag: bad === 'missing' ? [] : [{ listing_id: ID_1, applied_quantity: bad === 'short' ? 1 : 2 }], wishlist: [] },
        unavailable: bad === 'duplicate' ? [{ listing_id: ID_1, list: 'bag', reason: 'out_of_stock' }] : [],
      }),
    })
  })
  const input = { merge_id: KEY_A, merge_context: CTX_1, expected_revision: 0, bag: [{ listing_id: ID_1, quantity: 2 }], wishlist: [] }
  for (const fixture of ['duplicate', 'missing', 'short', 'wrong-key'] as const) {
    bad = fixture
    const result = await api.merge(input)
    assert.ok(!result.ok && result.code === 'invalid_response', fixture)
  }
  const result = await api.addBagItem({ listing_id: ID_1, operation_key: KEY_A, expected_revision: 0 })
  assert.ok(!result.ok && result.code === 'invalid_response')
})

test('guest edit grants that arrive during sign-in cannot write the frozen guest selection', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const storage = memStorage()
  const locks = fakeLocks()
  const hold = deferred<void>()
  const entered = deferred<void>()
  const ctrl = createShoppingController({ storage: storage.storage, locks, api: createShoppingApi(async () => Response.json(makeGetSnapshot(0))) })
  ctrl.bindSession(null, 0, { state: 'guest' })
  const lock = locks.request('mallverse.shopping.guest.v1', async () => {
    entered.resolve()
    await hold.promise
  })
  await entered.promise
  const delayed = ctrl.toggleSaved(itemFrom(makeDetail(variant), variant))
  ctrl.setGuestAuthPending(true)
  hold.resolve()
  await lock
  assert.match((await delayed)!, /sign-in/)
  assert.deepEqual(restoreGuest(storage.getRaw()), emptyGuest)
  ctrl.setGuestAuthPending(false)
  await ctrl.toggleSaved(itemFrom(makeDetail(variant), variant))
  assert.equal(restoreGuest(storage.getRaw()).saved.length, 1)
})

test('guest merge sends only supported quantities and capacity and retains every overflow or adjusted intent', async () => {
  const items = Array.from({ length: 52 }, (_, i) => {
    const id = 'aaaa1111-1111-4111-8111-' + String(i).padStart(12, '0')
    const v = makeVariant(id, 'SKU-' + i)
    return { ...itemFrom(makeDetail(v, 'P' + i), v), quantity: i === 0 ? 21 : 2 }
  })
  const store = memStorage({ version: 1, bag: items, saved: [] })
  const ctrl = createShoppingController({
    storage: store.storage, locks: fakeLocks(),
    api: createShoppingApi(async (_url, init) => {
      if (init?.method === 'GET') return Response.json(makeGetSnapshot(0))
      const body = JSON.parse(String(init?.body)) as { merge_id: string; bag: { listing_id: string; quantity: number }[] }
      assert.equal(body.bag.length, 50)
      assert.ok(body.bag.every(row => row.quantity === 2))
      const [adjusted, ...represented] = body.bag
      return Response.json({
        ...makeSnapshot(2), replayed: true, merge_id: body.merge_id,
        receipt: makeReceipt({
          accepted: { bag: represented.map(row => ({ listing_id: row.listing_id, applied_quantity: 2 })), wishlist: [] },
          adjusted: [{ ...adjusted, reason: 'capped_to_stock', requested_quantity: 2, applied_quantity: 1 }],
        }),
      })
    }),
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  await ctrl.startExplicitMerge()
  const remaining = restoreGuest(store.getRaw()).bag
  assert.deepEqual(remaining.map(row => row.listingId), [items[0].listingId, items[1].listingId, items[51].listingId])
  assert.deepEqual(remaining.map(row => row.quantity), [21, 2, 2])
})

test('failed sign-out keeps an unconfirmed operation for the original cookie', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  const sent = deferred<void>()
  const response = deferred<Response>()
  const api = createShoppingApi(async (_url, init) => {
    if (init?.method === 'GET') return Response.json(makeGetSnapshot(0))
    sent.resolve()
    return response.promise
  })
  const ctrl = createShoppingController({ storage: memStorage().storage, api })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  const pending = ctrl.increase(itemFrom(makeDetail(variant), variant), 'product')
  await sent.promise
  ctrl.pauseForAuthTransition()
  response.resolve(problemResponse(503, 'service_not_ready'))
  await pending
  ctrl.resumeAfterFailedLogout()
  await flush()
  assert.equal(ctrl.snapshot().mode, 'auth-ready')
  assert.ok(ctrl.snapshot().auth.pendingRetryOp)
})

test('ordinary session revalidation leaves the epoch stable while an account change advances it', async () => {
  let id = 'customer-a'
  const session = createSession(async () => Response.json({ id, email: 'test@example.com' }))
  await session.restore()
  const first = session.snapshot().sessionEpoch
  await session.revalidate()
  await session.restore()
  assert.equal(session.snapshot().sessionEpoch, first)
  id = 'customer-b'
  await session.revalidate()
  assert.equal(session.snapshot().sessionEpoch, first + 1)
  assert.equal(session.snapshot().customer?.id, 'customer-b')
})

test('a browser without reliable session locking can read the account list while writes stay blocked', async () => {
  const variant = makeVariant(ID_1, 'SKU-1')
  let writes = 0
  const ctrl = createShoppingController({
    storage: memStorage().storage,
    api: createShoppingApi(async (_url, init) => {
      if (init?.method !== 'GET') writes++
      return Response.json(makeGetSnapshot(0))
    }),
    sessionGuard: {
      canWrite: () => false,
      run: work => work(),
      checkCustomer: async () => 'match',
    },
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  assert.equal(ctrl.snapshot().mode, 'auth-ready')
  assert.match((await ctrl.increase(itemFrom(makeDetail(variant), variant), 'product'))!, /browser mode/)
  assert.equal(writes, 0)
})

test('a late shopping read at the same revision cannot overwrite fresher prices', async () => {
  const old = deferred<Response>()
  const started = deferred<void>()
  let calls = 0
  const ctrl = createShoppingController({
    storage: memStorage().storage,
    api: createShoppingApi(async () => {
      calls++
      if (calls === 2) {
        started.resolve()
        return old.promise
      }
      return Response.json(makeGetSnapshot(3, CTX_1, [makeBagRow(ID_1, 1, calls === 1 ? 1000 : 3000)]))
    }),
  })
  ctrl.bindSession('customer-a', 1, { state: 'authenticated' })
  await flush()
  ctrl.refresh(true, true)
  await started.promise
  ctrl.refresh(true, true)
  await flush()
  old.resolve(Response.json(makeGetSnapshot(3, CTX_1, [makeBagRow(ID_1, 1, 2000)])))
  await flush()
  assert.equal(ctrl.snapshot().auth.snapshot?.revision, 3)
  assert.equal(ctrl.snapshot().auth.snapshot?.bag[0].unit_price?.amount_minor, 3000)
})
