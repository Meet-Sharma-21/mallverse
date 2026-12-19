import assert from 'node:assert/strict'
import test from 'node:test'
import type { FloorSummary, ProductDetailResponse, ProductSummary, StoreSummary } from '../src/api/index.ts'
import { createInitialCatalogueBrowseState, beginCatalogueFetch, applyCataloguePageSuccess,
  DEFAULT_CATALOGUE_QUERY, MAX_CATALOGUE_RESULTS, resolveInspectableDescriptor } from '../src/commerce/catalogueBrowse.ts'
import { createInitialCommerceState, applyCommerceSuccess, presentProductCommerce, fetchMallCommerceSnapshot } from '../src/commerce/catalogueState.ts'
import { createCommerceRefresh } from '../src/commerce/commerceRefresh.ts'
import { reconcileDirectory } from '../src/commerce/directory.ts'
import { createProductDetailLoader, resolveDetailSelection } from '../src/commerce/productDetail.ts'
import type { DirectoryStoreRecord } from '../src/world/atrium/layout.ts'

const floor: FloorSummary = { code: 'G', name: 'Arrival', ordinal: 0, active_store_count: 1, planned_store_count: 1 }
const upper: FloorSummary = { ...floor, code: 'L1', name: 'Style', ordinal: 1 }
const mall = { slug: 'mallverse', name: 'MallVerse', status: 'active', currency: 'INR', timezone: 'Asia/Kolkata' } as const
const spatial: DirectoryStoreRecord = Object.freeze({
  id: 'nextech', name: 'NexTech', level: 'G', floorIndex: 0, category: 'Electronics',
  boundsX: [-50, -30] as const, boundsZ: [-29, -11] as const, entrance: [-30, -20] as const, faces: 'east',
  status: 'showroom-preview', statusLabel: 'Showroom preview',
})
const shell: DirectoryStoreRecord = { ...spatial, id: 'shell', name: 'Shell', status: 'coming-soon' }
const active: StoreSummary = { slug: 'nextech', name: 'NexTech', status: 'active', floor, published_product_count: 8 }
const planned: StoreSummary = { ...active, slug: 'shell', name: 'Shell', status: 'planned', published_product_count: 0 }
const remoteOnly: StoreSummary = { ...active, slug: 'remote-shop', floor: upper }
const layout = { mallSlug: 'mallverse', floorCodes: ['G', 'L1'], stores: [spatial, shell] }
const backend = { mallSlug: 'mallverse', floors: [floor, upper], stores: [active, planned, remoteOnly] }

test('matches active and planned storefronts, preserves immutable layout and allows only the shipped showroom', () => {
  const { entries, floors } = reconcileDirectory(layout, backend)
  assert.deepEqual(entries.map(entry => [entry.slug, entry.match, entry.showroom]), [
    ['nextech', 'matched-active', true], ['shell', 'matched-planned', false], ['remote-shop', 'backend-only', false],
  ])
  assert.equal(entries[0].spatial, spatial)
  assert.equal(entries[0].spatial?.entrance, spatial.entrance)
  assert.equal(entries[2].commercial, remoteOnly)
  assert.deepEqual(floors.map(item => item.code), ['G', 'L1'])
  const plannedNexTech = reconcileDirectory(layout, { ...backend, stores: [{ ...active, status: 'planned' }] }).entries[0]
  assert.equal(plannedNexTech.match, 'matched-planned')
  assert.equal(plannedNexTech.showroom, true)
})

test('keeps a spatial directory with unconfirmed commercial identities when no validated metadata is available', () => {
  const grid = reconcileDirectory(layout, null)
  assert.deepEqual(grid.entries.map(entry => entry.match), ['spatial-only', 'spatial-only'])
  assert.equal(grid.entries[0].commercial, undefined)
  assert.equal(grid.entries[0].showroom, true)
  const mismatched = reconcileDirectory(layout, { ...backend, mallSlug: 'other-mall' }).entries
  assert.ok(mismatched.every(entry => entry.match === 'conflict' && !entry.showroom && !entry.commercial))
})

test('rejects duplicate identities and conflicting floor assignments, and groups unknown floors safely', () => {
  for (const fixtures of [
    { ...backend, stores: [active, { ...active, name: 'Duplicate' }] },
    { ...backend, stores: [{ ...active, floor: upper }] },
    { ...backend, stores: [{ ...active, floor: { ...floor, ordinal: 2 } }] },
    { ...backend, floors: [floor, { ...floor }], stores: [active] },
  ]) {
    const entry = reconcileDirectory(layout, fixtures).entries[0]
    assert.equal(entry.match, 'conflict')
    assert.equal(entry.showroom, false)
  }
  const unknown = { ...upper, code: 'L9', ordinal: 9 }
  const remote = { ...remoteOnly, floor: unknown }
  const withoutFloor = reconcileDirectory(layout, { ...backend, stores: [remote] }).entries[2]
  assert.equal(withoutFloor.match, 'conflict')
  assert.equal(withoutFloor.floorCode, null)
  const withFloor = reconcileDirectory(layout, { ...backend, floors: [floor, upper, unknown], stores: [remote] })
  assert.equal(withFloor.entries[2].match, 'backend-only')
  assert.equal(withFloor.floors.at(-1)?.spatial, false)
})

const product: ProductSummary = {
  product_code: 'ELEC-SP-001', name: 'Test Product', description: null, listing_id: 'listing-fixture',
  store: { slug: 'nextech', name: 'NexTech', floor_code: 'G' }, category: { slug: 'electronics', name: 'Electronics' },
  price: { amount_minor: 100, currency: 'INR' }, availability: { in_stock: true, available_quantity: 2 },
  primary_media: null, variant_count: 1, default_variant_sku: 'standard',
}
const payload = (items: ProductSummary[], hasMore = false, next = 'cursor') => ({
  mall_slug: mall.slug, items, pagination: { limit: 24, has_more: hasMore, next_cursor: hasMore ? next : null },
})

test('refresh preserves catalogue query while bounding results and suppressing repeat cursors', () => {
  const query = { ...DEFAULT_CATALOGUE_QUERY, q: 'phone', store: 'nextech', sort: 'price_asc' as const }
  const initial = beginCatalogueFetch(createInitialCatalogueBrowseState(), query, 'search')
  const ready = applyCataloguePageSuccess(initial, payload([product], true), 'search', 'first')
  const refresh = beginCatalogueFetch(ready, ready.query, 'search')
  assert.equal(refresh.query, query)
  assert.equal(refresh.items, ready.items)
  assert.equal(refresh.isStale, true)
  const repeated = applyCataloguePageSuccess(ready, payload([product], true), 'more', 'second')
  assert.equal(repeated.hasMore, false)
  assert.equal(repeated.paginationError?.code, 'invalid_cursor')
  const many = Array.from({ length: MAX_CATALOGUE_RESULTS + 1 }, (_, i) => ({ ...product, product_code: `fixture-${i}` }))
  const limited = applyCataloguePageSuccess(initial, payload(many, true), 'search', 'first')
  assert.equal(limited.items.length, MAX_CATALOGUE_RESULTS)
  assert.equal(limited.hasMore, false)
  assert.equal(limited.resultLimitReached, true)
})

test('one connectivity coordinator invalidates once per event and reloads only a subscribed detail', async () => {
  const events: string[] = []
  const refresh = createCommerceRefresh(() => events.push('invalidate'), true)
  const detail: ProductDetailResponse = {
    mall_slug: mall.slug, product_code: product.product_code, name: product.name, description: null, category: product.category,
    store: { ...product.store, floor_name: floor.name }, media: [], price: product.price, availability: product.availability,
    variants: [{ sku: 'standard', label: 'Standard', listing_id: product.listing_id, attributes: {}, media: [],
      price: product.price, availability: product.availability }],
  }
  const loader = createProductDetailLoader({ mall: mall.slug, store: active.slug, code: product.product_code }, state => {
    events.push(state.status)
    if (state.detail) assert.equal(resolveDetailSelection(state.detail, 'standard').variant?.sku, 'standard')
  }, async () => { events.push('request detail'); return detail })
  const unregister = refresh.subscribe(event => {
    if (event === 'offline') loader.markOffline()
    else void loader.load()
  })
  refresh.setOnline(false)
  refresh.setOnline(false)
  refresh.setOnline(true)
  refresh.setOnline(true)
  await Promise.resolve()
  assert.deepEqual(events, ['invalidate', 'offline', 'invalidate', 'loading', 'request detail', 'ready'])
  unregister()
  refresh.refresh()
  assert.equal(events.at(-1), 'invalidate')
  assert.equal(events.filter(event => event === 'request detail').length, 1)
})

test('showroom summaries keep only approved identities and report when the safety limit prevented a full scan', async () => {
  let pages = 0
  const snapshot = await fetchMallCommerceSnapshot({
    listMalls: async () => ({ items: [mall] }),
    listFloors: async () => ({ mall_slug: mall.slug, items: [floor] }),
    listStores: async () => ({ mall_slug: mall.slug, items: [active] }),
    listProducts: async () => payload([{ ...product, product_code: `unknown-${++pages}` }], true, String(pages)),
  }, { productCodes: [product.product_code] })
  assert.equal(pages, 10)
  assert.deepEqual(snapshot.products, [])
  assert.equal(snapshot.productScanLimited, true)
  const other = { ...product, store: { ...product.store, slug: remoteOnly.slug }, name: 'Other store' }
  const state = applyCommerceSuccess(createInitialCommerceState(), { ...snapshot, products: [product, other] }, [])
  assert.equal(presentProductCommerce(state, product.product_code).name, product.name)
  assert.equal(presentProductCommerce(state, product.product_code, other.store.slug).name, other.name)
  assert.equal(resolveInspectableDescriptor(other, []).status, 'unavailable')
})
