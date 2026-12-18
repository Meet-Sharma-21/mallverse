import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ApiError,
  createApiClient,
  createCatalogueApi,
  isSafeAssetKey,
  resolveAssetUrl,
  type ProductDetailResponse,
  type ProductListResponse,
} from '../src/api/index.ts'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  })
}

function problemResponse(
  status: number,
  code: string,
  title: string,
  requestId: string,
): Response {
  return new Response(
    JSON.stringify({
      type: `urn:mallverse:problem:${code}`,
      title,
      status,
      code,
      request_id: requestId,
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/problem+json',
        'X-Request-ID': requestId,
      },
    },
  )
}

const sampleProduct = {
  listing_id: '11111111-2222-4333-8444-555555555555',
  product_code: 'ELEC-HP-001',
  name: 'White Wireless Headphones',
  description: 'Studio ANC headphones',
  category: { slug: 'electronics', name: 'Electronics' },
  store: { slug: 'nextech', name: 'NexTech', floor_code: 'G' },
  price: { amount_minor: 249900, currency: 'INR' },
  availability: { in_stock: true, available_quantity: 12 },
  variant_count: 1,
  default_variant_sku: 'ELEC-HP-001-DEFAULT',
  primary_media: {
    kind: 'model_3d',
    asset_key: 'models/electronics/headphones.glb',
    licence_ref: 'ELEC-HP-001',
    alt_text: 'White Wireless Headphones 3D model',
    sort_order: 0,
  },
} as const

test('asset key safety accepts safe relative paths and rejects unsafe inputs', () => {
  assert.equal(isSafeAssetKey('models/electronics/headphones.glb'), true)
  assert.equal(resolveAssetUrl('models/electronics/headphones.glb', { baseUrl: '/' }), '/models/electronics/headphones.glb')
  assert.equal(
    resolveAssetUrl('models/electronics/headphones.glb', { baseUrl: '/mallverse' }),
    '/mallverse/models/electronics/headphones.glb',
  )

  const rejected = [
    '',
    '   ',
    'http://example.com/a.glb',
    'https://example.com/a.glb',
    'data:text/plain;base64,AAAA',
    'javascript:alert(1)',
    '/models/electronics/headphones.glb',
    '//example.com/headphones.glb',
    '../models/headphones.glb',
    'models/../headphones.glb',
    'models\\..\\headphones.glb',
    'models/%2e%2e/headphones.glb',
    'models/%2f/headphones.glb',
    'models/elec\u0007/headphones.glb',
    '__premium-preview/premium-smartphone.glb',
  ]

  for (const candidate of rejected) {
    assert.equal(isSafeAssetKey(candidate), false, `Expected rejection for ${candidate}`)
    assert.throws(() => resolveAssetUrl(candidate), err => err instanceof ApiError && err.code === 'unsafe_asset_key')
  }

  assert.equal(
    isSafeAssetKey('__premium-preview/premium-smartphone.glb', { allowPremiumPreview: true }),
    true,
  )
  assert.equal(
    resolveAssetUrl('__premium-preview/premium-smartphone.glb', {
      allowPremiumPreview: true,
      baseUrl: '/mallverse/',
    }),
    '/mallverse/__premium-preview/premium-smartphone.glb',
  )
})

test('catalogue wrappers construct URLs, omit empties, preserve cursor, and validate bounds', async () => {
  const seenUrls: string[] = []
  const client = createApiClient({
    fetcher: async input => {
      const url = typeof input === 'string' ? input : input.url
      seenUrls.push(url)
      if (url.startsWith('/api/v1/health/live')) return jsonResponse({ status: 'live' })
      if (url.startsWith('/api/v1/health/ready')) return jsonResponse({ status: 'ready' })
      if (url === '/api/v1/malls') {
        return jsonResponse({
          items: [{ slug: 'mallverse', name: 'MallVerse', status: 'active', currency: 'INR', timezone: 'Asia/Kolkata' }],
        })
      }
      if (url === '/api/v1/malls/mallverse/floors') {
        return jsonResponse({
          mall_slug: 'mallverse',
          items: [{ code: 'G', ordinal: 0, name: 'Arrival', active_store_count: 1, planned_store_count: 4 }],
        })
      }
      if (url.startsWith('/api/v1/malls/mallverse/stores?')) {
        return jsonResponse({
          mall_slug: 'mallverse',
          items: [{
            slug: 'nextech',
            name: 'NexTech',
            status: 'active',
            floor: { code: 'G', ordinal: 0, name: 'Arrival' },
            published_product_count: 8,
          }],
        })
      }
      if (url.startsWith('/api/v1/malls/mallverse/products')) {
        const body: ProductListResponse = {
          mall_slug: 'mallverse',
          items: [sampleProduct],
          pagination: { limit: 1, has_more: true, next_cursor: 'cur_abc==' },
        }
        return jsonResponse(body)
      }
      if (url === '/api/v1/malls/mallverse/stores/nextech/products/ELEC-HP-001') {
        const detail: ProductDetailResponse = {
          mall_slug: 'mallverse',
          store: { slug: 'nextech', name: 'NexTech', floor_code: 'G', floor_name: 'Arrival' },
          category: { slug: 'electronics', name: 'Electronics' },
          product_code: 'ELEC-HP-001',
          name: 'White Wireless Headphones',
          description: 'Studio ANC headphones',
          price: { amount_minor: 249900, currency: 'INR' },
          availability: { in_stock: true, available_quantity: 12 },
          media: [sampleProduct.primary_media],
          variants: [{
            listing_id: sampleProduct.listing_id,
            sku: 'ELEC-HP-001-DEFAULT',
            label: 'Standard',
            attributes: { color: 'White' },
            price: { amount_minor: 249900, currency: 'INR' },
            availability: { in_stock: true, available_quantity: 12 },
            media: [sampleProduct.primary_media],
          }],
        }
        return jsonResponse(detail)
      }
      if (url === '/api/v1/malls/mallverse/stores/nextech/products/ELEC-HP-001/variants') {
        return jsonResponse({
          mall_slug: 'mallverse',
          store_slug: 'nextech',
          product_code: 'ELEC-HP-001',
          items: [],
        })
      }
      return problemResponse(404, 'not_found', 'Missing route', 'req-missing')
    },
  })

  const api = createCatalogueApi(client)

  assert.deepEqual(await api.getHealthLive(), { status: 'live' })
  assert.deepEqual(await api.getHealthReady(), { status: 'ready' })
  assert.equal((await api.listMalls()).items[0]?.slug, 'mallverse')
  assert.equal((await api.listFloors('mallverse')).items[0]?.code, 'G')

  const stores = await api.listStores('mallverse', { floor: 'G', status: 'active' })
  assert.equal(stores.items[0]?.slug, 'nextech')

  const products = await api.listProducts('mallverse', {
    q: '  headphones  ',
    category: '  ',
    store: 'nextech',
    inStock: true,
    sort: 'price_asc',
    limit: 1,
    cursor: '  rawCursorToken== ',
  })
  assert.equal(products.items[0]?.product_code, 'ELEC-HP-001')

  const detail = await api.getProductDetail('mallverse', 'nextech', 'ELEC-HP-001')
  assert.equal(detail.variants[0]?.listing_id, sampleProduct.listing_id)

  const variants = await api.listProductVariants('mallverse', 'nextech', 'ELEC-HP-001')
  assert.equal(variants.product_code, 'ELEC-HP-001')

  const productRequestUrl = seenUrls.find(url => url.startsWith('/api/v1/malls/mallverse/products?'))
  assert.ok(productRequestUrl)
  const parsedParams = new URLSearchParams(productRequestUrl.split('?')[1])
  assert.equal(parsedParams.get('q'), 'headphones')
  assert.equal(parsedParams.has('category'), false)
  assert.equal(parsedParams.get('store'), 'nextech')
  assert.equal(parsedParams.get('in_stock'), 'true')
  assert.equal(parsedParams.get('sort'), 'price_asc')
  assert.equal(parsedParams.get('limit'), '1')
  assert.equal(parsedParams.get('cursor'), '  rawCursorToken== ')

  await assert.rejects(
    () => api.listProducts('mallverse', { limit: 0 }),
    err => err instanceof ApiError && err.code === 'invalid_parameter',
  )
  await assert.rejects(
    () => api.listProducts('mallverse', { limit: 101 }),
    err => err instanceof ApiError && err.code === 'invalid_parameter',
  )
  await assert.rejects(
    () => api.listProducts('mallverse', { q: 'x'.repeat(81) }),
    err => err instanceof ApiError && err.code === 'invalid_parameter',
  )
  await assert.rejects(
    () => api.listProducts('mallverse', { sort: 'invalid_sort' as never }),
    err => err instanceof ApiError && err.code === 'invalid_parameter',
  )
  await assert.rejects(
    () => api.listStores('mallverse', { status: 'closed' as never }),
    err => err instanceof ApiError && err.code === 'invalid_parameter',
  )
  await assert.rejects(
    () => api.listFloors('../etc'),
    err => err instanceof ApiError && err.code === 'invalid_parameter',
  )

  const boundaryOne = await api.listProducts('mallverse', { limit: 1 })
  const boundaryMax = await api.listProducts('mallverse', { limit: 100, cursor: '' })
  assert.equal(boundaryOne.items.length, 1)
  assert.equal(boundaryMax.items.length, 1)
  assert.equal(seenUrls.some(url => url.includes('cursor=') && url.endsWith('limit=100')), false)
})

test('cache respects capacity, TTL, query keys, non-caching of errors, and AbortSignal', async () => {
  let currentMs = 1000
  let fetchCount = 0
  let shouldFailNext = false

  const client = createApiClient({
    maxCacheEntries: 2,
    defaultCacheTtlMs: 5000,
    now: () => currentMs,
    fetcher: async input => {
      const url = typeof input === 'string' ? input : input.url
      fetchCount++
      if (shouldFailNext) {
        shouldFailNext = false
        return problemResponse(503, 'service_not_ready', 'Catalogue service is not ready.', 'req-503')
      }
      return jsonResponse({
        mall_slug: 'mallverse',
        items: [{ ...sampleProduct, name: `${sampleProduct.name} ${url}` }],
        pagination: { limit: 24, has_more: false, next_cursor: null },
      })
    },
  })
  const api = createCatalogueApi(client)

  await api.listProducts('mallverse', { sort: 'product_code_asc' })
  await api.listProducts('mallverse', { sort: 'product_code_asc' })
  assert.equal(fetchCount, 1)

  await api.listProducts('mallverse', { sort: 'price_asc' })
  assert.equal(fetchCount, 2)

  // Adding a third distinct query evicts the oldest entry (maxCacheEntries: 2).
  await api.listProducts('mallverse', { sort: 'name_asc' })
  assert.equal(fetchCount, 3)
  assert.equal(client.cacheSize(), 2)

  // Advance clock past TTL.
  currentMs += 6000
  await api.listProducts('mallverse', { sort: 'name_asc' })
  assert.equal(fetchCount, 4)

  // Pre-aborted signal must reject even when cached.
  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(
    () => api.listProducts('mallverse', { sort: 'name_asc', signal: preAborted.signal }),
    (err: unknown) => err instanceof Error && err.name === 'AbortError',
  )

  // Errors are parsed into safe ApiError and never cached.
  shouldFailNext = true
  await assert.rejects(
    () => api.listProducts('mallverse', { sort: 'price_desc' }),
    err => err instanceof ApiError && err.status === 503 && err.requestId === 'req-503' && err.retryable === true,
  )
  await api.listProducts('mallverse', { sort: 'price_desc' })
  assert.equal(fetchCount, 6)

  // Mid-flight caller AbortController abort propagates as AbortError and never caches.
  const midFlightClient = createApiClient({
    fetcher: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))
      }),
  })
  const controller = new AbortController()
  const pending = createCatalogueApi(midFlightClient).listMalls({ signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, (err: unknown) => err instanceof Error && err.name === 'AbortError')
  assert.equal(midFlightClient.cacheSize(), 0)
})

test('client handles timeouts, malformed payloads, and non-JSON proxy errors safely', async () => {
  const timeoutClient = createApiClient({
    defaultTimeoutMs: 25,
    fetcher: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
  })
  await assert.rejects(
    () => createCatalogueApi(timeoutClient).listMalls(),
    err => err instanceof ApiError && err.code === 'request_timeout' && err.retryable === true,
  )

  const malformedClient = createApiClient({
    fetcher: async () => jsonResponse({ items: [{ slug: 'mallverse', name: 'MallVerse', status: 'planned' }] }),
  })
  await assert.rejects(
    () => createCatalogueApi(malformedClient).listMalls(),
    err => err instanceof ApiError && err.code === 'invalid_response' && err.retryable === false,
  )

  const proxyErrorClient = createApiClient({
    fetcher: async () => new Response('SQLITE secret://stacktrace should never appear', {
      status: 502,
      headers: { 'Content-Type': 'text/plain', 'X-Request-ID': 'proxy-123' },
    }),
  })
  await assert.rejects(
    () => createCatalogueApi(proxyErrorClient).listMalls(),
    err =>
      err instanceof ApiError &&
      err.status === 502 &&
      err.requestId === 'proxy-123' &&
      err.retryable === true &&
      !err.message.includes('secret://'),
  )
})
