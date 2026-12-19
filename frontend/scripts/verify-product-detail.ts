import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError, createApiClient, createCatalogueApi, getResponseSequence, type MediaSummary, type ProductDetailResponse, type ProductSummary, type VariantSummary } from '../src/api/index.ts'
import { fetchMallCommerceSnapshot } from '../src/commerce/catalogueState.ts'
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
  selectAuthoritativeDefaultSku,
  type ProductDetailState,
} from '../src/commerce/productDetail.ts'
import { createCommerceRefresh } from '../src/commerce/commerceRefresh.ts'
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

test('selectAuthoritativeDefaultSku prefers the latest non-stale epoch/revision across catalogue and commerce snapshots', () => {
  const variants = [first, second, third]
  // Fresher global-refresh commerce snapshot beats stale click-time catalogue default even when old default remains valid.
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: 'A', epoch: 0, revision: 2, isStale: false },
      { sku: 'C', epoch: 1, revision: 3, isStale: false },
      1,
    ),
    'C',
  )
  // Within the same epoch, fresher catalogue response beats older initial commerce snapshot.
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: 'C', epoch: 0, revision: 2, isStale: false },
      { sku: 'A', epoch: 0, revision: 1, isStale: false },
      0,
    ),
    'C',
  )
  // A stale snapshot never overrides a fresh declaration.
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: 'C', epoch: 0, revision: 2, isStale: false },
      { sku: 'A', epoch: 0, revision: 9, isStale: true },
      0,
    ),
    'C',
  )
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: 'A', epoch: 0, revision: 9, isStale: true },
      { sku: 'B', epoch: 0, revision: 1, isStale: false },
      0,
    ),
    'B',
  )
})

test('MV-COM-001: removing a selected non-default SKU applies the refreshed default even if old default stays valid', async () => {
  const silver = offer('ELEC-SP-001-SLV-128', 2499900, 1)
  const obsidian = offer('ELEC-SP-001-OBS-256', 2899900, 6)
  const gold = offer('ELEC-SP-001-GLD-512', 3399900, 2)
  const initial: ProductDetailResponse = {
    ...detail,
    price: silver.price,
    availability: { in_stock: true, available_quantity: 9 },
    variants: [silver, obsidian, gold],
  }
  const refreshed: ProductDetailResponse = {
    ...initial,
    price: obsidian.price,
    availability: { in_stock: true, available_quantity: 7 },
    variants: [silver, obsidian],
  }

  let currentDetail = initial
  let invalidations = 0
  const refresh = createCommerceRefresh(() => { invalidations++ }, true)
  const catalogueDefault = { sku: silver.sku, epoch: refresh.epoch(), revision: refresh.nextRevision(), isStale: false }
  let commerceDefault = { sku: silver.sku, epoch: refresh.epoch(), revision: refresh.nextRevision(), isStale: false }
  let selectedSku: string | null = null
  const states: ProductDetailState[] = []

  const loader = createProductDetailLoader(identity, next => {
    states.push(next)
    if (next.status === 'ready' && next.detail) {
      selectedSku = retainSelectedSku(next.detail.variants, selectedSku)
    }
  }, async () => currentDetail)
  const unsubscribe = refresh.subscribe(event => {
    loader.cancel()
    if (event === 'refresh') void loader.load()
  })

  await loader.load()
  selectedSku = gold.sku

  // Global refresh: gold removed, backend default changed to obsidian while silver remains available.
  currentDetail = refreshed
  refresh.refresh()
  commerceDefault = { sku: obsidian.sku, epoch: refresh.epoch(), revision: refresh.nextRevision(), isStale: false }
  await new Promise(resolve => setTimeout(resolve, 10))

  assert.equal(invalidations, 1)
  assert.equal(selectedSku, null)
  const authDefault = selectAuthoritativeDefaultSku(states.at(-1)!.detail!.variants, catalogueDefault, commerceDefault, refresh.epoch())
  const selection = resolveDetailSelection(states.at(-1)!.detail!, selectedSku, authDefault ?? undefined)
  assert.equal(selection.defaultVariant?.sku, obsidian.sku)
  assert.equal(selection.variant?.sku, obsidian.sku)

  // Reconnect refresh behaves identically and retains an out-of-stock authoritative default.
  const obsidianOos = { ...obsidian, availability: { in_stock: false, available_quantity: 0 } }
  currentDetail = { ...refreshed, variants: [silver, obsidianOos] }
  refresh.setOnline(false)
  refresh.setOnline(true)
  commerceDefault = { sku: obsidian.sku, epoch: refresh.epoch(), revision: refresh.nextRevision(), isStale: false }
  await new Promise(resolve => setTimeout(resolve, 10))
  const oosAuth = selectAuthoritativeDefaultSku(states.at(-1)!.detail!.variants, catalogueDefault, commerceDefault, refresh.epoch())
  const oosSel = resolveDetailSelection(states.at(-1)!.detail!, selectedSku, oosAuth ?? undefined)
  assert.equal(oosSel.variant?.sku, obsidian.sku)
  assert.equal(presentDetailStock(oosSel.variant?.availability, false).kind, 'out_of_stock')

  // Individual refresh keeps a valid explicit selection even when backend default changed.
  selectedSku = silver.sku
  await loader.load(true)
  assert.equal(selectedSku, silver.sku)
  const keptSel = resolveDetailSelection(states.at(-1)!.detail!, selectedSku, oosAuth ?? undefined)
  assert.equal(keptSel.variant?.sku, silver.sku)
  assert.equal(keptSel.defaultVariant?.sku, obsidian.sku)

  unsubscribe()
})

test('missing, malformed, or epoch-expired authoritative defaults fall back safely without reviving stale SKUs', () => {
  const variants = [third, second, first] // C (2000), B (1000), A (1000)
  // Newer missing declaration does not revive older declaration in same epoch.
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: 'C', epoch: 0, revision: 1, isStale: false },
      { sku: 'MISSING', epoch: 0, revision: 2, isStale: false },
      0,
    ),
    null,
  )
  // Whitespace/empty SKU rejected safely and falls back to lowest price + SKU.
  assert.equal(retainSelectedSku(variants, '   '), null)
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: '   ', epoch: 1, revision: 2, isStale: false },
      { sku: 'C', epoch: 0, revision: 1, isStale: false },
      1,
    ),
    null,
  )
  const fallback = resolveDetailSelection(multiple, null, undefined)
  assert.equal(fallback.defaultVariant, first)
  assert.equal(fallback.variant, first)
})

test('unmapped product rejects 3D inspection while allowing valid commercial detail parsing', () => {
  const unmapped: ProductSummary = {
    ...card,
    product_code: 'ELEC-DOCK-900',
    primary_media: null,
    default_variant_sku: 'ELEC-DOCK-900-STD',
  }
  assert.deepEqual(resolveInspectableDescriptor(unmapped, [descriptor]), {
    status: 'unavailable',
    reason: '3D preview unavailable',
  })
  assert.equal(approvedModelMedia([], undefined), undefined)
  assert.equal(resolveInspectableDescriptor({ ...card, primary_media: { ...media, licence_ref: 'MISMATCH' } }, [descriptor]).status, 'unavailable')
})

test('API boundary rejects malformed empty-SKU variant responses safely', async () => {
  const invalidApi = createCatalogueApi(createApiClient({
    fetcher: async () => Response.json({ ...detail, variants: [{ ...mainOffer, sku: '' }] }),
  }))
  await assert.rejects(
    () => invalidApi.getProductDetail(identity.mall, identity.store, identity.code),
    err => err instanceof ApiError && err.code === 'invalid_response',
  )
})

test('going offline does not advance the refresh epoch while reconnecting does', () => {
  const events: string[] = []
  const refresh = createCommerceRefresh(() => events.push('invalidate'), true)
  assert.equal(refresh.epoch(), 0)
  refresh.setOnline(false)
  assert.equal(refresh.epoch(), 0)
  refresh.refresh()
  assert.equal(refresh.epoch(), 0)
  refresh.setOnline(true)
  assert.equal(refresh.epoch(), 1)
  refresh.refresh()
  assert.equal(refresh.epoch(), 2)
  assert.equal(events.length, 4)
})

test('MV-COM-002: cache hit keeps its original provenance and cannot beat a newer network response in the same epoch', async () => {
  let activeDefault = 'A'
  let netCalls = 0
  const client = createApiClient({
    defaultCacheTtlMs: 15_000,
    fetcher: async () => {
      netCalls++
      return Response.json({
        mall_slug: 'mallverse',
        items: [{ ...card, default_variant_sku: activeDefault }],
        pagination: { limit: 24, has_more: false, next_cursor: null },
      })
    },
  })
  const api = createCatalogueApi(client)
  // t0: Commerce snapshot caches /products?store=nextech with default A.
  const cachedRes = await api.listProducts('mallverse', { store: 'nextech' })
  // t1: Backend switches default to C; unfiltered /products returns fresh C.
  activeDefault = 'C'
  const freshRes = await api.listProducts('mallverse')
  // t2: Later filter reuses t0 cache (still A, zero network call).
  const reusedCachedRes = await api.listProducts('mallverse', { store: 'nextech' })
  assert.equal(netCalls, 2)

  const cachedSeq = getResponseSequence(reusedCachedRes)!
  const freshSeq = getResponseSequence(freshRes)!
  assert.equal(cachedSeq, getResponseSequence(cachedRes))
  assert.ok(cachedSeq < freshSeq)

  // Neither direction (fresh catalogue vs older commerce cache, or fresh commerce vs older catalogue cache) lets A win.
  const variants = [first, second, third]
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: reusedCachedRes.items[0].default_variant_sku, epoch: 0, revision: cachedSeq, isStale: false },
      { sku: freshRes.items[0].default_variant_sku, epoch: 0, revision: freshSeq, isStale: false },
      0,
    ),
    'C',
  )
  assert.equal(
    selectAuthoritativeDefaultSku(
      variants,
      { sku: freshRes.items[0].default_variant_sku, epoch: 0, revision: freshSeq, isStale: false },
      { sku: reusedCachedRes.items[0].default_variant_sku, epoch: 0, revision: cachedSeq, isStale: false },
      0,
    ),
    'C',
  )
})

test('MV-COM-002: multi-page commerce snapshot retains per-page response provenance instead of promoting page 1', async () => {
  const page1Item = { ...card, product_code: 'P1', default_variant_sku: 'A' }
  const page2Item = { ...card, product_code: 'P2', default_variant_sku: 'C' }
  const mall = { slug: 'mallverse', name: 'MallVerse', status: 'active' as const, currency: 'INR' as const, timezone: 'Asia/Kolkata' }
  const floor = { code: 'G', ordinal: 0, name: 'Arrival', active_store_count: 1, planned_store_count: 0 }
  const store = { slug: 'nextech', name: 'NexTech', status: 'active' as const, floor: { code: 'G', ordinal: 0, name: 'Arrival' }, published_product_count: 2 }

  const client = createApiClient({
    fetcher: async input => {
      const url = String(input)
      if (url.endsWith('/malls')) return Response.json({ items: [mall] })
      if (url.endsWith('/floors')) return Response.json({ mall_slug: 'mallverse', items: [floor] })
      if (url.endsWith('/stores')) return Response.json({ mall_slug: 'mallverse', items: [store] })
      if (url.includes('cursor=p2')) {
        return Response.json({ mall_slug: 'mallverse', items: [page2Item], pagination: { limit: 24, has_more: false, next_cursor: null } })
      }
      return Response.json({ mall_slug: 'mallverse', items: [page1Item], pagination: { limit: 24, has_more: true, next_cursor: 'p2' } })
    },
  })
  const api = createCatalogueApi(client)
  const snapshot = await fetchMallCommerceSnapshot(api, { productCodes: ['P1', 'P2'] })
  const seq1 = snapshot.productOriginSeqs?.[JSON.stringify(['mallverse', 'nextech', 'P1'])]
  const seq2 = snapshot.productOriginSeqs?.[JSON.stringify(['mallverse', 'nextech', 'P2'])]
  assert.equal(typeof seq1, 'number')
  assert.equal(typeof seq2, 'number')
  assert.ok(seq1! < seq2!)
})
