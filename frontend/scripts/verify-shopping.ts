import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError, createApiClient, createCatalogueApi, type ProductDetailResponse, type VariantSummary } from '../src/api/index.ts'
import { createProductDetailLoader, productIdentityKey } from '../src/commerce/productDetail.ts'
import { createShoppingSession } from '../src/shopping/session.ts'
import {
  addOne, emptyGuest, inspect, itemFrom, money, restoreGuest, subtotal, type Guest,
} from '../src/shopping/shopping.ts'

const offer: VariantSummary = {
  listing_id: 'fixture-a', sku: 'A', label: 'Black', attributes: {}, media: [],
  price: { amount_minor: 1001, currency: 'INR' }, availability: { in_stock: true, available_quantity: 2 },
}
const second = { ...offer, listing_id: 'fixture-b', sku: 'B', label: 'Blue' }
const product: ProductDetailResponse = {
  mall_slug: 'mallverse', product_code: 'TEST', name: 'Fixture', description: null,
  store: { slug: 'nextech', name: 'NexTech', floor_code: 'G', floor_name: 'Arrival' },
  category: { slug: 'electronics', name: 'Electronics' }, media: [], price: offer.price,
  availability: offer.availability, variants: [offer, second],
}
const item = itemFrom(product, offer)
const other = itemFrom(product, second)
const key = productIdentityKey(item)
const line = { ...item, quantity: 1 }
const guest: Guest = { version: 1, bag: [line], saved: [other] }
function storage(initial: Guest = emptyGuest) {
  let raw = JSON.stringify(initial)
  return { read: () => raw, write: (value: string) => { raw = value } }
}

test('listing identity survives persistence and merges quantities across product surfaces', async () => {
  const db = storage()
  const online = createShoppingSession(db, async () => product)
  online.toggleSaved(other)
  await online.increase(item, 'product')
  const mall = createShoppingSession(db, async () => product)
  assert.deepEqual(mall.snapshot().guest, guest)
  await mall.increase(item, 'product')
  await mall.increase(other, 'saved')
  assert.deepEqual(mall.snapshot().guest.bag.map(row => [row.listingId, row.sku, row.quantity]),
    [['fixture-a', 'A', 2], ['fixture-b', 'B', 1]])
  assert.equal(mall.snapshot().guest.saved.length, 0)
  assert.ok(await mall.increase(item, 'product'))
  mall.decrease(mall.snapshot().guest.bag[0])
  assert.equal(mall.snapshot().guest.bag[0].quantity, 1)
  mall.toggleSaved(other)
  mall.toggleSaved(other)
  mall.remove('bag', other.listingId)
  assert.deepEqual(restoreGuest(db.read()), { ...guest, saved: [] })
})

test('damaged storage is rejected and blocked storage leaves the session usable', async () => {
  for (const raw of ['{', '{}', '{"version":0}', ...[
    [line, line], [null], [{ ...line, quantity: -1 }], [{ ...line, quantity: 0.5 }],
    [{ ...line, store: '..' }], [{ ...line, seenPrice: null }], [{ ...line, listingId: other.listingId }],
  ].map(bag => JSON.stringify({ ...guest, bag }))]) {
    assert.throws(() => restoreGuest(raw))
  }
  const denied = () => { throw new Error('Storage denied') }
  const session = createShoppingSession({ read: denied, write: denied }, async () => product)
  await session.increase(item, 'product')
  assert.match(session.snapshot().warning!, /Storage unavailable/)
  assert.deepEqual(session.snapshot().guest.bag, [line])
})

test('saved prices never establish a subtotal and changed prices require another explicit increase', () => {
  const edited = { ...item, seenPrice: { ...offer.price, amount_minor: 1 } }
  const bag = [{ ...edited, quantity: 2 }]
  assert.equal(subtotal(bag, new Map()), null)
  assert.equal(subtotal(bag, new Map([[key, product]])), '₹20.02')
  assert.match(addOne(guest, edited, product).error!, /Price changed/)
  assert.equal(money(offer.price, 900719925474099301n).replace(/,/g, ''), '₹9007199254740993.01')
  const otherCurrency = { ...product, product_code: 'ALT', price: { amount_minor: 200, currency: 'EUR' as const } }
  const alt = { ...second, price: otherCurrency.price }
  const altLine = { ...itemFrom(otherCurrency, alt), quantity: 1 }
  assert.equal(subtotal([line, altLine], new Map([[key, product],
    [productIdentityKey(altLine), { ...otherCurrency, variants: [alt] }]])), null)
})

test('unlisted, ambiguous or remapped variants never fall back to the product default', () => {
  for (const variants of [[], [second], [offer, offer], [{ ...offer, sku: 'NEW' }], [{ ...offer, listing_id: 'NEW' }]]) {
    assert.ok(addOne(guest, item, { ...product, variants }).error)
  }
  assert.ok(inspect(item, { ...product, product_code: 'OTHER' }).problem)
  const states: string[] = []
  const loader = createProductDetailLoader(item, state => states.push(state.status))
  loader.accept(product, second)
  loader.accept({ ...product, variants: [offer] }, second)
  assert.deepEqual(states, ['ready', 'changed'])
})

test('unknown, inconsistent, depleted and reduced inventory withhold totals and block moves', () => {
  for (const availability of [null, { in_stock: false, available_quantity: 2 },
    { in_stock: true, available_quantity: 0 }, { in_stock: false, available_quantity: 0 },
    { in_stock: true, available_quantity: 1 }]) {
    const fresh = { ...product, variants: [{ ...offer, availability }] }
    assert.equal(subtotal([{ ...line, quantity: 2 }], new Map([[key, fresh]])), null)
    assert.ok(addOne({ ...guest, saved: [item] }, item, fresh, true).error)
  }
})

test('bag increases recheck price and stock even with a warm catalogue cache', async () => {
  let current = offer
  let requests = 0
  const client = createApiClient({ fetcher: async (_path, init) => {
    assert.equal(init?.cache, 'no-store')
    requests++
    return Response.json({ ...product, price: current.price, availability: current.availability, variants: [current] })
  } })
  const { getProductDetail } = createCatalogueApi(client)
  const session = createShoppingSession(storage(guest), getProductDetail)
  await getProductDetail(item.mall, item.store, item.code)
  assert.equal(client.cacheSize(), 1)

  current = { ...offer, price: { ...offer.price, amount_minor: 1200 } }
  assert.match((await session.increase(item, 'bag'))!, /Price changed/)
  current = { ...offer, availability: { in_stock: false, available_quantity: 0 } }
  assert.ok(await session.increase(item, 'bag'))
  assert.deepEqual(session.snapshot().guest, guest)
  assert.equal(subtotal(session.snapshot().guest.bag, session.snapshot().reviews), null)
  assert.equal(requests, 3)
})

test('one fresh request covers variants in both lists, failure preserves intent, retry recovers', async () => {
  let calls = 0
  const session = createShoppingSession(storage(guest), async (_mall, _store, _code, options) => {
    assert.equal(options?.refreshCache, true)
    calls++
    if (calls <= 2) throw new ApiError({ status: calls === 1 ? 500 : 404, code: 'fixture', title: 'Fixture' })
    return product
  })
  session.refresh()
  await session.increase(other, 'saved')
  assert.equal(calls, 1)
  assert.equal(session.snapshot().reviews.get(key), 'failed')
  await session.increase(other, 'saved')
  assert.deepEqual(session.snapshot().guest, guest)
  assert.equal(session.snapshot().reviews.get(key), 'missing')
  await session.increase(other, 'saved')
  assert.equal(session.snapshot().guest.bag.length, 2)
  session.offline()
  assert.equal(subtotal(session.snapshot().guest.bag, session.snapshot().reviews), null)
})

test('late responses cannot undo removal, overwrite another tab, or duplicate an increment', async () => {
  const db = storage(guest)
  let finish!: (detail: ProductDetailResponse) => void
  const session = createShoppingSession(db, () => new Promise(resolve => { finish = resolve }))
  const move = session.increase(other, 'saved')
  session.remove('saved', other.listingId)
  finish(product)
  await move
  assert.deepEqual(session.snapshot().guest.bag, [line])
  const both = [session.increase(item, 'bag'), session.increase(item, 'bag')]
  finish(product)
  await Promise.all(both)
  assert.equal(session.snapshot().guest.bag[0].quantity, 2)
  const late = session.increase(other, 'product')
  db.write(JSON.stringify(emptyGuest))
  session.restore()
  finish(product)
  await late
  assert.deepEqual(session.snapshot().guest, emptyGuest)
})
