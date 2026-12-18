import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError, createApiClient, createCatalogueApi, type MediaSummary, type ProductDetailResponse, type ProductSummary, type VariantSummary } from '../src/api/index.ts'
import {
  approvedModelMedia,
  catalogueIdentity,
  chooseDefaultVariant,
  createProductDetailLoader,
  descriptorIdentity,
  presentDetailPrice,
  presentDetailStock,
  productIdentityKey,
  resolveDetailSelection,
  retainSelectedSku,
  type ProductDetailState,
} from '../src/commerce/productDetail.ts'
import { resolveInspectableDescriptor } from '../src/commerce/catalogueBrowse.ts'
import { previewProduct } from '../src/products/premiumPreview.ts'
import type { ProductDefinition } from '../src/products/types.ts'

const descriptor: ProductDefinition = Object.freeze({
  id: 'ELEC-SP-001', storeId: 'nextech', categoryId: 'electronics', name: 'Smartphone',
  modelUrl: '/models/electronics/smartphones/nextech-smartphone-silver.glb', assetLicenceRef: 'ELEC-SP-001',
})
const identity = descriptorIdentity(descriptor)
const media: MediaSummary = {
  kind: 'model_3d', asset_key: descriptor.modelUrl.slice(1), licence_ref: 'ELEC-SP-001',
  alt_text: 'Smartphone', sort_order: 0,
}

function offer(sku: string, price: number, quantity: number): VariantSummary {
  return {
    sku, label: sku, listing_id: `fixture-${sku}`, attributes: { finish: sku },
    price: { amount_minor: price, currency: 'INR' }, availability: { in_stock: quantity > 0, available_quantity: quantity },
    media: [media],
  }
}

const mainOffer = offer('STANDARD', 1000, 3)
const detail: ProductDetailResponse = {
  mall_slug: 'mallverse', product_code: 'ELEC-SP-001', name: 'Smartphone', description: null,
  store: { slug: 'nextech', name: 'NexTech', floor_code: 'G', floor_name: 'Ground' },
  category: { slug: 'electronics', name: 'Electronics' }, price: mainOffer.price,
  availability: mainOffer.availability, media: [media], variants: [mainOffer],
}
const card: ProductSummary = {
  listing_id: mainOffer.listing_id, product_code: detail.product_code, name: detail.name, description: null,
  store: detail.store, category: detail.category, price: mainOffer.price,
  availability: { in_stock: true, available_quantity: 3 }, variant_count: 1,
  default_variant_sku: mainOffer.sku, primary_media: media,
}
const first = offer('A', 1000, 0)
const second = offer('B', 1000, 4)
const third = offer('C', 2000, 2)
const multiple = { ...detail, variants: [third, second, first] }

function setupRequest() {
  const states: ProductDetailState[] = []
  const requests: { signal?: AbortSignal; refreshed?: boolean; resolve: (data: ProductDetailResponse) => void; reject: (error: unknown) => void }[] = []
  const loader = createProductDetailLoader(identity, state => states.push(state), (mall, store, code, options) => {
    assert.deepEqual({ mall, store, code }, identity)
    return new Promise((resolve, reject) => requests.push({ signal: options?.signal, refreshed: options?.refreshCache, resolve, reject }))
  })
  return { loader, states, requests }
}

test('maps catalogue and descriptor to the same scoped identity and distinguishes other scopes', () => {
  assert.deepEqual(catalogueIdentity(card), identity)
  assert.deepEqual(identity, { mall: 'mallverse', store: 'nextech', code: 'ELEC-SP-001' })
  for (const change of [{ mall: 'other' }, { store: 'other' }, { code: 'other' }]) {
    assert.notEqual(productIdentityKey({ ...identity, ...change }), productIdentityKey(identity))
  }
})

test('honours a valid backend-declared SKU even when it is not the cheapest', () => {
  assert.equal(resolveDetailSelection(multiple, null, 'C').variant, third)
})

test('falls back to the scoped snapshot or lowest price with SKU tie-breaking', () => {
  assert.equal(resolveDetailSelection(multiple, null, 'missing', 'B').defaultVariant, second)
  assert.equal(chooseDefaultVariant(multiple, 'missing'), first)
  assert.equal(chooseDefaultVariant({ ...multiple, variants: [third, second] }), second)
})

test('keeps an out-of-stock backend default selected', () => {
  assert.equal(resolveDetailSelection(multiple, null, 'A').variant, first)
  assert.equal(presentDetailStock(first.availability, false).kind, 'out_of_stock')
})

test('selects the actual single listing', () => {
  assert.equal(resolveDetailSelection(detail, null).variant, mainOffer)
  assert.equal(resolveDetailSelection(detail, null).defaultVariant?.listing_id, card.listing_id)
})

test('allows a product to have an empty variant list', () => {
  assert.deepEqual(resolveDetailSelection({ ...detail, variants: [] }, 'A'), { defaultVariant: undefined, variant: undefined })
})

test('formats the selected variant price, including zero, and rejects inconsistent currency or minor units', () => {
  assert.equal(presentDetailPrice(resolveDetailSelection(multiple, 'C').variant!.price), '₹20.00')
  assert.equal(presentDetailPrice({ amount_minor: 0, currency: 'INR' }), '₹0.00')
  assert.match(presentDetailPrice({ amount_minor: 123, currency: 'USD' })!, /1\.23/)
  assert.equal(presentDetailPrice({ amount_minor: 123, currency: 'USD' }, 'INR'), null)
  assert.equal(presentDetailPrice({ amount_minor: -1, currency: 'INR' }), null)
  assert.equal(presentDetailPrice({ amount_minor: 1.5, currency: 'INR' }), null)
})

test('presents selected availability, not total product availability', () => {
  const variant = resolveDetailSelection(multiple, 'B').variant
  assert.deepEqual(presentDetailStock(variant?.availability, false), { kind: 'in_stock', label: '4 available' })
})

test('missing or inconsistent stock stays unknown, including at the API parsing boundary', async () => {
  const withoutInventory = { ...mainOffer, availability: undefined }
  const api = createCatalogueApi(createApiClient({ fetcher: async () => Response.json({
    ...detail, availability: null, variants: [withoutInventory],
  }) }))
  const parsed = await api.getProductDetail(identity.mall, identity.store, identity.code)
  assert.equal(parsed.availability, null)
  assert.equal(parsed.variants[0].availability, null)
  for (const stock of [undefined, parsed.availability, parsed.variants[0].availability, { in_stock: false, available_quantity: 2 }]) {
    assert.equal(presentDetailStock(stock, false).kind, 'unavailable')
  }
})

test('withholds previously confirmed quantities from stale summaries and variants', () => {
  assert.deepEqual(presentDetailStock(detail.availability, true), { kind: 'stale', label: 'Availability unconfirmed' })
  assert.equal(presentDetailStock(first.availability, true).kind, 'stale')
})

test('keeps an explicit SKU through refresh even if the default changes', () => {
  const sku = retainSelectedSku([third, first], 'C')
  const refreshedThird = offer('C', 2100, 1)
  const refreshed = { ...detail, variants: [first, refreshedThird] }
  assert.equal(resolveDetailSelection(refreshed, sku, 'A').variant, refreshedThird)
})

test('drops an invalid selected SKU so it is safe to apply the new default', () => {
  assert.equal(retainSelectedSku([first, second], 'C'), null)
  assert.equal(resolveDetailSelection({ ...detail, variants: [first, second] }, 'C', 'B').variant, second)
})

test('aborts pending work when closed and ignores the late response', async () => {
  const { loader, states, requests } = setupRequest()
  const work = loader.load()
  loader.cancel()
  assert.equal(requests[0].signal?.aborted, true)
  requests[0].resolve(detail)
  await work
  assert.deepEqual(states.map(state => state.status), ['loading'])
})

test('separates rapid product switches and rejects a mismatched response identity', async () => {
  const { loader, requests, states } = setupRequest()
  const firstWork = loader.load()
  loader.cancel()
  const nextIdentity = { ...identity, code: 'ELEC-LP-001' }
  const nextStates: ProductDetailState[] = []
  const next = createProductDetailLoader(nextIdentity, state => nextStates.push(state), async () => detail)
  await next.load()
  requests[0].resolve(detail)
  await firstWork
  assert.deepEqual(nextStates.map(state => state.status), ['loading', 'error'])
  assert.equal(nextStates.at(-1)?.detail, null)
  assert.equal(states.at(-1)?.detail, null)
})

test('an older completion cannot overwrite a successful newer response after cancellation', async () => {
  const { loader, states, requests } = setupRequest()
  const older = loader.load()
  loader.cancel()
  const newer = loader.load()
  requests[1].resolve(multiple)
  await newer
  requests[0].resolve(detail)
  await older
  assert.equal(states.at(-1)?.detail, multiple)
})

test('rejects unknown media, URLs, traversal, wrong licences and premium asset keys', () => {
  assert.equal(approvedModelMedia([media], descriptor), media)
  for (const asset_key of ['models/unknown.glb', 'https://external.example/model.glb', '../secret.glb', 'models/%2e%2e/a.glb', '__premium-preview/candidate.glb']) {
    assert.equal(approvedModelMedia([{ ...media, asset_key }], descriptor), undefined)
  }
  assert.equal(approvedModelMedia([{ ...media, licence_ref: 'different' }], descriptor), undefined)
  assert.equal(approvedModelMedia([{ ...media, kind: 'image' }], descriptor), undefined)
})

test('matches commercial media against the original while preserving the premium descriptor', () => {
  const premium = Object.freeze(previewProduct(descriptor, '/'))
  const match = resolveInspectableDescriptor(card, [premium], identity.mall, [descriptor])
  assert.equal(match.status, 'inspectable')
  if (match.status === 'inspectable') assert.equal(match.descriptor, premium)
  assert.equal(premium.localPreview, true)
  assert.match(premium.modelUrl, /__premium-preview/)
  assert.equal(premium.assetLicenceRef, null)
  assert.equal(approvedModelMedia([media], premium), undefined)
  assert.equal(resolveInspectableDescriptor({ ...card, primary_media: { ...media, asset_key: 'models/unknown.glb' } },
    [premium], identity.mall, [descriptor]).status, 'unavailable')
})

test('an approved catalogue action holds the original immutable 3D descriptor across variant changes', () => {
  const match = resolveInspectableDescriptor(card, [descriptor])
  assert.equal(match.status, 'inspectable')
  if (match.status !== 'inspectable') return
  assert.equal(match.descriptor, descriptor)
  assert.equal(resolveDetailSelection(multiple, 'B').variant, second)
  assert.equal(match.descriptor, descriptor)
  assert.equal(match.descriptor.modelUrl, `/${media.asset_key}`)
})

test('handles a missing product, deduplicates retry, and recovers', async () => {
  const { loader, requests, states } = setupRequest()
  const task = loader.load()
  requests[0].reject(new ApiError({ status: 404, code: 'product_not_found', title: 'Internal fixture detail' }))
  await task
  assert.deepEqual(states.at(-1), { status: 'missing', detail: null, receivedAt: null })
  const retry = loader.load(true)
  await loader.load(true)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].refreshed, true)
  requests[1].resolve(detail)
  await retry
  assert.equal(states.at(-1)?.status, 'ready')
  assert.equal(states.at(-1)?.detail, detail)
  assert.ok(Number.isSafeInteger(states.at(-1)?.receivedAt))
})

test('keeps only same-product data on refresh failure, cancels on offline, and recovers', async () => {
  const { loader, requests, states } = setupRequest()
  const cold = loader.load()
  requests[0].resolve(detail)
  await cold
  const refresh = loader.load(true)
  assert.equal(states.at(-1)?.detail, detail)
  requests[1].reject(new Error('private server error fixture'))
  await refresh
  assert.equal(states.at(-1)?.status, 'error')
  assert.equal(states.at(-1)?.detail, detail)
  const retiring = loader.load(true)
  loader.markOffline()
  assert.equal(requests[2].signal?.aborted, true)
  requests[2].resolve(multiple)
  await retiring
  assert.equal(states.at(-1)?.status, 'offline')
  assert.equal(states.at(-1)?.detail, detail)
  const recover = loader.load(true)
  requests[3].resolve(multiple)
  await recover
  assert.equal(states.at(-1)?.status, 'ready')
  assert.equal(states.at(-1)?.detail, multiple)
})

test('refresh replaces the cached response and a failed refresh does not revive old stock', async () => {
  let reads = 0
  const client = createApiClient({ fetcher: async () => {
    reads++
    return reads === 3 ? new Response(null, { status: 503 }) : Response.json({ reads })
  } })
  const get = (refreshCache = false) => client.getJson('/detail', raw => raw, { refreshCache })
  assert.deepEqual(await get(), { reads: 1 })
  assert.deepEqual(await get(), { reads: 1 })
  assert.deepEqual(await get(true), { reads: 2 })
  assert.deepEqual(await get(), { reads: 2 })
  await assert.rejects(get(true), { status: 503 })
  assert.deepEqual(await get(), { reads: 4 })
})
