import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ApiError,
  createApiClient,
  createCatalogueApi,
  type ProductListResponse,
  type ProductSummary,
  type StoreSummary,
} from '../src/api/index.ts'
import {
  CATALOGUE_MAX_SEARCH_LENGTH,
  CATALOGUE_PAGE_SIZE,
  CATALOGUE_SORT_OPTIONS,
  DEFAULT_CATALOGUE_QUERY,
  applyCataloguePageFailure,
  applyCataloguePageSuccess,
  beginCatalogueFetch,
  createInitialCatalogueBrowseState,
  formatCatalogueCardStock,
  formatCataloguePrice,
  hasActiveCatalogueFilters,
  isPurchasableStoreSelected,
  normalizeSearchInput,
  resolveInspectableDescriptor,
  toListProductsOptions,
  type CatalogueQueryParams,
} from '../src/commerce/catalogueBrowse.ts'
import type { ProductDefinition } from '../src/products/types.ts'

function makeProduct(
  code: string,
  name: string,
  amountMinor: number,
  quantity: number,
  assetPath: string,
  storeSlug = 'nextech',
): ProductSummary {
  return {
    listing_id: `listing-${storeSlug}-${code}`,
    product_code: code,
    name,
    description: `${name} description`,
    category: { slug: 'electronics', name: 'Electronics' },
    store: { slug: storeSlug, name: storeSlug === 'nextech' ? 'NexTech' : 'Signal Lab', floor_code: 'G' },
    price: { amount_minor: amountMinor, currency: 'INR' },
    availability: { in_stock: quantity > 0, available_quantity: quantity },
    variant_count: 1,
    default_variant_sku: `${code}-DEFAULT`,
    primary_media: {
      kind: 'model_3d',
      asset_key: assetPath,
      licence_ref: code,
      alt_text: `${name} 3D model`,
      sort_order: 0,
    },
  }
}

const sampleDescriptors: readonly ProductDefinition[] = [
  {
    id: 'ELEC-SP-001',
    name: 'Smartphone',
    categoryId: 'electronics',
    storeId: 'nextech',
    modelUrl: '/models/electronics/smartphones/nextech-smartphone-silver.glb',
    assetLicenceRef: 'ELEC-SP-001',
    camera: { displayAzimuthDegrees: -156, inspectionAzimuthDegrees: -167 },
  },
  {
    id: 'ELEC-HP-001',
    name: 'White Wireless Headphones',
    categoryId: 'electronics',
    storeId: 'nextech',
    modelUrl: '/models/electronics/headphones/white-wireless-headphones.glb',
    assetLicenceRef: 'ELEC-HP-001',
  },
]

test('search query normalization, filter serialization, and sort options match backend contracts', () => {
  assert.equal(normalizeSearchInput('   headphones   '), 'headphones')
  assert.equal(normalizeSearchInput('     '), '')
  assert.equal(normalizeSearchInput('a'.repeat(120)).length, CATALOGUE_MAX_SEARCH_LENGTH)

  assert.deepEqual(
    CATALOGUE_SORT_OPTIONS.map(option => option.value),
    ['product_code_asc', 'name_asc', 'price_asc', 'price_desc'],
  )

  const query: CatalogueQueryParams = {
    q: '  smartwatch  ',
    store: 'nextech',
    category: 'electronics',
    stockFilter: 'in_stock',
    sort: 'price_desc',
  }
  const serialized = toListProductsOptions(query, { cursor: '  opaqueCursorToken==  ' })
  assert.equal(serialized.q, 'smartwatch')
  assert.equal(serialized.store, 'nextech')
  assert.equal(serialized.category, 'electronics')
  assert.equal(serialized.inStock, true)
  assert.equal(serialized.sort, 'price_desc')
  assert.equal(serialized.limit, CATALOGUE_PAGE_SIZE)
  assert.equal(serialized.cursor, '  opaqueCursorToken==  ')

  const defaultSerialized = toListProductsOptions(DEFAULT_CATALOGUE_QUERY)
  assert.equal(defaultSerialized.q, undefined)
  assert.equal(defaultSerialized.store, undefined)
  assert.equal(defaultSerialized.category, undefined)
  assert.equal(defaultSerialized.inStock, undefined)
  assert.equal(defaultSerialized.limit, 24)
  assert.equal(hasActiveCatalogueFilters(DEFAULT_CATALOGUE_QUERY), false)
  assert.equal(hasActiveCatalogueFilters({ ...DEFAULT_CATALOGUE_QUERY, stockFilter: 'out_of_stock' }), true)
})

test('pagination resets on criteria change, appends cleanly without duplicates, and preserves results on errors', () => {
  const page1Item = makeProduct(
    'ELEC-HP-001',
    'White Wireless Headphones',
    249900,
    12,
    'models/electronics/headphones/white-wireless-headphones.glb',
  )
  const page2Item = makeProduct(
    'ELEC-SP-001',
    'Smartphone',
    2499900,
    8,
    'models/electronics/smartphones/nextech-smartphone-silver.glb',
  )

  let state = beginCatalogueFetch(createInitialCatalogueBrowseState(), DEFAULT_CATALOGUE_QUERY, 'initial')
  state = applyCataloguePageSuccess(
    state,
    {
      mall_slug: 'mallverse',
      items: [page1Item],
      pagination: { limit: 24, has_more: true, next_cursor: 'cur_page_1==' },
    },
    'initial',
    '17:10:00',
  )
  assert.equal(state.hasMore, true)
  assert.equal(state.nextCursor, 'cur_page_1==')
  assert.equal(state.knownCategories.electronics?.name, 'Electronics')

  // Appending page 2 containing an overlapping item deduplicates cleanly.
  state = beginCatalogueFetch(state, state.query, 'more')
  assert.equal(state.status, 'loading_more')
  state = applyCataloguePageSuccess(
    state,
    {
      mall_slug: 'mallverse',
      items: [page1Item, page2Item],
      pagination: { limit: 24, has_more: true, next_cursor: 'cur_page_2==' },
    },
    'more',
    '17:10:05',
  )
  assert.deepEqual(
    state.items.map(item => item.product_code),
    ['ELEC-HP-001', 'ELEC-SP-001'],
  )
  assert.equal(state.nextCursor, 'cur_page_2==')

  // Failing Load More with invalid_cursor preserves existing items and clears broken cursor safely.
  state = beginCatalogueFetch(state, state.query, 'more')
  state = applyCataloguePageFailure(
    state,
    new ApiError({ status: 422, code: 'invalid_cursor', title: 'Invalid or incompatible pagination cursor.' }),
    'more',
  )
  assert.equal(state.items.length, 2)
  assert.equal(state.paginationError?.code, 'invalid_cursor')
  assert.equal(state.nextCursor, null)
  assert.equal(state.hasMore, false)

  // Changing sort resets cursor state and marks retained items stale while searching.
  const nextQuery: CatalogueQueryParams = { ...DEFAULT_CATALOGUE_QUERY, sort: 'price_asc' }
  const searching = beginCatalogueFetch(state, nextQuery, 'search')
  assert.equal(searching.status, 'searching')
  assert.equal(searching.nextCursor, null)
  assert.equal(searching.hasMore, false)
  assert.equal(searching.isStale, true)
  assert.equal(searching.paginationError, null)
})

test('request cancellation and stale/empty/error states protect UI truth', async () => {
  const abortedUrls: string[] = []
  const client = createApiClient({
    fetcher: (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      return new Promise((resolve, reject) => {
        if (init?.signal?.aborted) {
          abortedUrls.push(url)
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        init?.signal?.addEventListener('abort', () => {
          abortedUrls.push(url)
          reject(new DOMException('Aborted', 'AbortError'))
        })
        if (url.includes('q=headphones')) {
          setTimeout(() => {
            const payload: ProductListResponse = {
              mall_slug: 'mallverse',
              items: [],
              pagination: { limit: 24, has_more: false, next_cursor: null },
            }
            resolve(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }))
          }, 5)
        }
      })
    },
  })
  const api = createCatalogueApi(client)

  const controller1 = new AbortController()
  const slowSuperseded = api.listProducts(
    'mallverse',
    toListProductsOptions({ ...DEFAULT_CATALOGUE_QUERY, q: 'laptop' }, { signal: controller1.signal }),
  )
  controller1.abort()
  await assert.rejects(slowSuperseded, (err: unknown) => err instanceof Error && err.name === 'AbortError')
  assert.ok(abortedUrls[0]?.includes('q=laptop'))

  const emptyResult = await api.listProducts(
    'mallverse',
    toListProductsOptions({ ...DEFAULT_CATALOGUE_QUERY, q: 'headphones' }),
  )
  const emptyState = applyCataloguePageSuccess(
    beginCatalogueFetch(createInitialCatalogueBrowseState(), DEFAULT_CATALOGUE_QUERY, 'initial'),
    emptyResult,
    'initial',
    '17:12:00',
  )
  assert.equal(emptyState.status, 'ready')
  assert.equal(emptyState.items.length, 0)
  assert.equal(emptyState.hasMore, false)

  // Stale transition on offline failure never claims confirmed live stock.
  const loadedItem = makeProduct('ELEC-SP-001', 'Smartphone', 2499900, 8, 'models/electronics/smartphones/nextech-smartphone-silver.glb')
  let populated = applyCataloguePageSuccess(
    emptyState,
    { mall_slug: 'mallverse', items: [loadedItem], pagination: { limit: 24, has_more: false, next_cursor: null } },
    'search',
    '17:12:05',
  )
  assert.equal(formatCataloguePrice(loadedItem, false), '₹24,999.00')
  assert.equal(formatCatalogueCardStock(loadedItem, false).kind, 'in_stock')

  populated = applyCataloguePageFailure(
    beginCatalogueFetch(populated, populated.query, 'search'),
    new ApiError({ status: 503, code: 'service_not_ready', title: 'Unavailable', retryable: true }),
    'search',
  )
  assert.equal(populated.isStale, true)
  assert.equal(formatCataloguePrice(loadedItem, populated.isStale), '₹24,999.00 (stale)')
  assert.equal(formatCatalogueCardStock(loadedItem, populated.isStale).kind, 'stale')
  assert.equal(formatCatalogueCardStock(loadedItem, populated.isStale).label, 'Availability unconfirmed (stale)')

  const zeroStock = makeProduct('ELEC-SP-001', 'Smartphone', 2499900, 0, 'models/electronics/smartphones/nextech-smartphone-silver.glb')
  assert.equal(formatCatalogueCardStock(zeroStock, false).kind, 'out_of_stock')
})

test('storefront eligibility blocks planned stores and descriptor resolution enforces 3D safety', () => {
  const storesBySlug: Readonly<Record<string, StoreSummary>> = {
    nextech: {
      slug: 'nextech',
      name: 'NexTech',
      status: 'active',
      floor: { code: 'G', ordinal: 0, name: 'Arrival' },
      published_product_count: 8,
    },
    'lumen-jewels': {
      slug: 'lumen-jewels',
      name: 'Lumen Jewels',
      status: 'planned',
      floor: { code: 'G', ordinal: 0, name: 'Arrival' },
      published_product_count: 0,
    },
  }
  assert.equal(isPurchasableStoreSelected('', storesBySlug), true)
  assert.equal(isPurchasableStoreSelected('nextech', storesBySlug), true)
  assert.equal(isPurchasableStoreSelected('lumen-jewels', storesBySlug), false)

  const descriptorCopyBefore = sampleDescriptors.map(item => ({ ...item }))

  // Known valid commercial product matches exact approved descriptor reference.
  const validPhone = makeProduct(
    'ELEC-SP-001',
    'Smartphone',
    2499900,
    8,
    'models/electronics/smartphones/nextech-smartphone-silver.glb',
  )
  const validMatch = resolveInspectableDescriptor(validPhone, sampleDescriptors, 'mallverse')
  assert.equal(validMatch.status, 'inspectable')
  if (validMatch.status === 'inspectable') {
    assert.equal(validMatch.descriptor, sampleDescriptors[0])
  }

  // Unknown product safely stays unavailable without modifying descriptors.
  const unknownItem = makeProduct('ELEC-FUTURE-999', 'Quantum Display', 99900, 5, 'models/electronics/new.glb')
  const unknownMatch = resolveInspectableDescriptor(unknownItem, sampleDescriptors, 'mallverse')
  assert.equal(unknownMatch.status, 'unavailable')

  // Unsafe external asset URL or wrong path fails safety check.
  const tamperedMedia: ProductSummary = {
    ...validPhone,
    primary_media: {
      kind: 'model_3d',
      asset_key: 'https://evil.example/payload.glb',
      licence_ref: 'ELEC-SP-001',
      alt_text: null,
      sort_order: 0,
    },
  }
  assert.equal(resolveInspectableDescriptor(tamperedMedia, sampleDescriptors, 'mallverse').status, 'unavailable')

  // Cross-mall mismatch rejected safely.
  assert.equal(resolveInspectableDescriptor(validPhone, sampleDescriptors, 'other-mall').status, 'unavailable')

  // Local preview descriptor retains localPreview URL cleanly.
  const previewDescriptors: readonly ProductDefinition[] = [
    {
      ...sampleDescriptors[0],
      modelUrl: '/__premium-preview/premium-smartphone.glb',
      assetLicenceRef: null,
      localPreview: true,
    },
  ]
  const previewMatch = resolveInspectableDescriptor(validPhone, previewDescriptors, 'mallverse', sampleDescriptors)
  assert.equal(previewMatch.status, 'inspectable')
  if (previewMatch.status === 'inspectable') {
    assert.equal(previewMatch.descriptor.modelUrl, '/__premium-preview/premium-smartphone.glb')
    assert.equal(previewMatch.descriptor.localPreview, true)
  }

  assert.deepEqual(sampleDescriptors, descriptorCopyBefore)
})
