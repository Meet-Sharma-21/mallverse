import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError, createApiClient, createCatalogueApi, getResponseSequence, resolveCacheControlTtlMs } from '../src/api/index.ts'
import { invalidateMallCatalogue } from '../src/api/catalogue.ts'

const validate = (raw: unknown) => raw

test('catalogue reads use the default 15 second memory cache and always bypass the HTTP cache', async () => {
  let now = 0
  let fetches = 0
  const client = createApiClient({ now: () => now, fetcher: async (_path, init) => {
    assert.equal(init?.cache, 'no-store')
    fetches++
    return Response.json({ mall_slug: 'mallverse', items: [], pagination: { limit: 24, has_more: false, next_cursor: null } },
      { headers: { Vary: '*', Expires: 'Thu, 01 Jan 1970 00:00:00 GMT' } })
  } })
  const { listProducts } = createCatalogueApi(client)
  const first = await listProducts('mallverse')
  assert.equal(await listProducts('mallverse'), first)
  now = 14_999
  assert.equal(await listProducts('mallverse'), first)
  assert.deepEqual([fetches, client.cacheSize()], [1, 1])
  now = 15_000
  const expired = await listProducts('mallverse')
  assert.notEqual(expired, first)
  const fresh = await listProducts('mallverse', { refreshCache: true })
  assert.notEqual(fresh, expired)
  assert.notEqual(await listProducts('mallverse', { skipCache: true }), fresh)
  assert.equal(await listProducts('mallverse'), fresh)
  assert.deepEqual([fetches, client.cacheSize()], [4, 1])
  invalidateMallCatalogue('mallverse', client)
  assert.equal(client.cacheSize(), 0)
})

test('the default 32-entry cache evicts the least recently used response', async () => {
  let reads = 0
  const client = createApiClient({ fetcher: async () => Response.json(++reads) })
  const read = (index: number) => client.getJson('/products?q=' + index, validate)
  for (let i = 0; i < 32; i++) await read(i)
  assert.equal(await read(0), 1)
  await read(32)
  assert.equal(client.cacheSize(), 32)
  assert.equal(await read(0), 1)
  assert.equal(await read(1), 34)
})

function controlledClient() {
  const calls: { url: string; signal?: AbortSignal | null; respond: (response: Response) => void; fail: (error: Error) => void }[] = []
  const client = createApiClient({ fetcher: (input, init) => new Promise((respond, fail) => {
    calls.push({ url: String(input), signal: init?.signal, respond, fail })
  }) })
  return { client, calls }
}

test('normalizes equivalent wrapper requests, preserving exact cursor and distinct scopes', async () => {
  const seen: URL[] = []
  const api = createCatalogueApi(createApiClient({ fetcher: async input => {
    const url = new URL(String(input), 'http://localhost')
    seen.push(url)
    return Response.json({ mall_slug: url.pathname.split('/')[4], items: [], pagination: { limit: 24, has_more: false, next_cursor: null } })
  } }))
  const cursor = '  opaque+%2F==  '
  const options = { q: ' laptop ', store: ' nextech ', category: ' electronics ', inStock: true, cursor }
  await Promise.all([
    api.listProducts(' mallverse ', options),
    api.listProducts('mallverse', { ...options, q: 'laptop', store: 'nextech', limit: 24, sort: 'product_code_asc' }),
  ])
  assert.equal(seen.length, 1)
  assert.equal(seen[0].searchParams.get('cursor'), cursor)
  for (const changed of [
    { cursor: cursor.trim() }, { sort: 'price_asc' as const }, { inStock: false }, { limit: 25 },
    { q: 'tablet' }, { category: 'audio' }, { store: 'other' },
  ]) await api.listProducts('mallverse', { ...options, ...changed })
  await api.listProducts('other', options)
  assert.equal(seen.length, 9)
})

test('deduplicates concurrent GETs independent of query ordering and caller cancellation', async () => {
  const { client, calls } = controlledClient()
  const departing = new AbortController()
  const abandoned = client.getJson('/products?store=nextech&limit=2', validate, { signal: departing.signal })
  const continuing = client.getJson('/products?limit=2&store=nextech', validate)
  assert.equal(calls.length, 1)
  departing.abort()
  await assert.rejects(abandoned, { name: 'AbortError' })
  assert.equal(calls[0].signal?.aborted, false)
  calls[0].respond(Response.json([]))
  assert.deepEqual(await continuing, [])
  assert.deepEqual(await client.getJson('/products?limit=2&store=nextech', validate), [])
  assert.equal(calls.length, 1)
})

test('aborts orphaned operations, ignores their late results and recovers on a new request', async () => {
  const { client, calls } = controlledClient()
  const one = new AbortController()
  const two = new AbortController()
  const a = client.getJson('/stores', validate, { signal: one.signal })
  const b = client.getJson('/stores', validate, { signal: two.signal })
  one.abort()
  two.abort()
  await Promise.all([assert.rejects(a, { name: 'AbortError' }), assert.rejects(b, { name: 'AbortError' })])
  assert.equal(calls[0].signal?.aborted, true)
  const retry = client.getJson('/stores', validate)
  calls[0].respond(Response.json('retired'))
  calls[1].respond(Response.json('new'))
  assert.equal(await retry, 'new')
  assert.equal(await client.getJson('/stores', validate), 'new')
})

test('a caller timeout leaves another consumer running and bounded slots recover after failure', async () => {
  const { client, calls } = controlledClient()
  const short = client.getJson('/slow', validate, { timeoutMs: 5 })
  const long = client.getJson('/slow', validate, { timeoutMs: 1000 })
  await assert.rejects(short, { code: 'request_timeout' })
  assert.equal(calls[0].signal?.aborted, false)
  calls[0].fail(new Error('network failed'))
  await assert.rejects(long, { code: 'network_error' })
  assert.equal(client.cacheSize(), 0)
  const pending = Array.from({ length: 32 }, (_, i) => client.getJson(`/bounded/${i}`, validate))
  await assert.rejects(client.getJson('/overflow', validate), { code: 'request_limit' })
  for (const call of calls.slice(1)) call.respond(Response.json(true))
  await Promise.all(pending)
  const retry = client.getJson('/overflow', validate)
  calls.at(-1)?.respond(Response.json(true))
  assert.equal(await retry, true)
  assert.equal(client.cacheSize(), 32)
})

test('forced refresh replaces the ordinary operation and concurrent forced callers share the new request', async () => {
  const { client, calls } = controlledClient()
  const old = client.getJson('/detail', validate)
  const refresh = client.getJson('/detail', validate, { refreshCache: true })
  const refreshAgain = client.getJson('/detail', validate, { refreshCache: true })
  const ordinary = client.getJson('/detail', validate)
  assert.equal(calls.length, 2)
  await assert.rejects(old, { code: 'request_superseded' })
  assert.equal(calls[0].signal?.aborted, true)
  calls[1].respond(Response.json('new'))
  assert.deepEqual(await Promise.all([refresh, refreshAgain, ordinary]), ['new', 'new', 'new'])
  calls[0].respond(Response.json('old'))
  assert.equal(await client.getJson('/detail', validate), 'new')
})

test('mall invalidation retires old writes and isolates other malls, while bypass leaves cache untouched', async () => {
  const { client, calls } = controlledClient()
  const foreign = '/malls/mallverse-east/floors'
  const local = '/malls/mallverse/stores/nextech/products/ELEC-SP-001'
  const cached = client.getJson(foreign, validate)
  calls[0].respond(Response.json(1))
  await cached
  const retired = client.getJson(local, validate)
  invalidateMallCatalogue('mallverse', client)
  await assert.rejects(retired, { code: 'request_superseded' })
  assert.equal(await client.getJson(foreign, validate), 1)
  calls[1].respond(Response.json('invalidated'))
  const retried = client.getJson(local, validate)
  calls[2].respond(Response.json(2))
  await retried
  const bypass = client.getJson(local, validate, { skipCache: true })
  calls[3].respond(Response.json(3))
  assert.equal(await bypass, 3)
  assert.equal(await client.getJson(local, validate), 2)
  client.clearCache()
  assert.equal(client.cacheSize(), 0)
})

test('wrong-scope, malformed and private responses never become cached successes', async () => {
  const { client, calls } = controlledClient()
  const api = createCatalogueApi(client)
  const wrong = api.listFloors('mallverse')
  calls[0].respond(Response.json({ mall_slug: 'elsewhere', items: [] }))
  await assert.rejects(wrong, { code: 'invalid_response' })
  const malformed = api.listFloors('mallverse')
  calls[1].respond(new Response('{'))
  await assert.rejects(malformed, { code: 'invalid_response' })
  const privateResponse = api.listFloors('mallverse')
  calls[2].respond(Response.json({ mall_slug: 'mallverse', items: [] }, { headers: { 'Cache-Control': 'private' } }))
  await privateResponse
  assert.equal(client.cacheSize(), 0)
  const good = api.listFloors('mallverse')
  calls[3].respond(Response.json({ mall_slug: 'mallverse', items: [] }))
  await good
  assert.equal(client.cacheSize(), 1)
})

test('cache hits move entries to the LRU tail and expired entries require a fresh request', async () => {
  let now = 100
  let reads = 0
  const client = createApiClient({ maxCacheEntries: 2, defaultCacheTtlMs: 15, now: () => now,
    fetcher: async () => Response.json(++reads) })
  const get = (path: string) => client.getJson(path, validate)
  assert.equal(await get('/first'), 1)
  assert.equal(await get('/second'), 2)
  assert.equal(await get('/first'), 1)
  assert.equal(await get('/third'), 3)
  assert.equal(await get('/first'), 1)
  assert.equal(await get('/second'), 4)
  now += 15
  assert.equal(await get('/first'), 5)
  assert.equal(client.cacheSize(), 2)
})

test('MV-CACHE-001: Cache-Control directives handle no-cache, max-age, case-insensitivity, quotes, and empty lists safely', async () => {
  assert.equal(resolveCacheControlTtlMs(null, 15_000), 15_000)
  assert.equal(resolveCacheControlTtlMs('NO-STORE', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('Private="Set-Cookie", max-age=60', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('No-Cache', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('no-cache="X-Custom", max-age=30', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('max-age=0', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('max-age="0"', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('max-age=abc', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('max-age=-5', 15_000), 0)
  assert.equal(resolveCacheControlTtlMs('MAX-AGE=5', 15_000), 5_000)
  assert.equal(resolveCacheControlTtlMs('max-age="60"', 15_000), 15_000)
  assert.equal(resolveCacheControlTtlMs('public, max-age=10', 3_000), 3_000)
  assert.equal(resolveCacheControlTtlMs('max-age=30, max-age=4', 15_000), 4_000)
  assert.equal(resolveCacheControlTtlMs('x-note="no-store, private", max-age=5', 15_000), 5_000)

  let now = 0
  let fetches = 0
  let header: string | null = 'no-cache'
  const client = createApiClient({
    defaultCacheTtlMs: 15_000,
    now: () => now,
    fetcher: async () => {
      fetches++
      return Response.json(
        { mall_slug: 'mallverse', items: [], pagination: { limit: 24, has_more: false, next_cursor: null } },
        header ? { headers: { 'Cache-Control': header } } : undefined,
      )
    },
  })
  const api = createCatalogueApi(client)

  await api.listProducts('mallverse', { q: 'nc' })
  assert.equal(client.cacheSize(), 0)
  header = 'max-age=0'
  await api.listProducts('mallverse', { q: 'z' })
  assert.equal(client.cacheSize(), 0)
  header = 'max-age=5'
  const short = await api.listProducts('mallverse', { q: 'empty-ok' })
  assert.deepEqual(short.items, [])
  assert.equal(client.cacheSize(), 1)
  now += 4_999
  await api.listProducts('mallverse', { q: 'empty-ok' })
  assert.equal(fetches, 3)
  now += 1
  await api.listProducts('mallverse', { q: 'empty-ok' })
  assert.equal(fetches, 4)
})

test('MV-CACHE-002: rejects conflicting skipCache and refreshCache without disturbing existing cache or in-flight work', async () => {
  const { client, calls } = controlledClient()
  const cached = client.getJson('/stable', validate)
  calls[0].respond(Response.json({ v: 1 }))
  assert.deepEqual(await cached, { v: 1 })
  assert.equal(client.cacheSize(), 1)

  const ongoing = client.getJson('/inflight', validate)
  await assert.rejects(
    client.getJson('/inflight', validate, { skipCache: true, refreshCache: true }),
    err => err instanceof ApiError && err.code === 'invalid_parameter' && err.retryable === false,
  )
  assert.equal(calls.length, 2)
  assert.equal(calls[1].signal?.aborted, false)
  assert.deepEqual(await client.getJson('/stable', validate), { v: 1 })
  calls[1].respond(Response.json({ v: 2 }))
  assert.deepEqual(await ongoing, { v: 2 })
})

test('MV-COM-002: response origin sequence is assigned at request start, shared by dedup/cache hits, and preserves out-of-order freshness', async () => {
  const { client, calls } = controlledClient()
  const pSlowFirst = client.getJson('/first-started', validate)
  const pSlowFirstDup = client.getJson('/first-started', validate)
  const pFastSecond = client.getJson('/second-started', validate)

  // Complete second-started request before first-started request.
  calls[1].respond(Response.json({ id: 'second' }))
  const second = await pFastSecond
  calls[0].respond(Response.json({ id: 'first' }))
  const [first, firstDup] = await Promise.all([pSlowFirst, pSlowFirstDup])
  const firstFromCache = await client.getJson('/first-started', validate)

  const seqFirst = getResponseSequence(first)
  const seqSecond = getResponseSequence(second)
  assert.equal(typeof seqFirst, 'number')
  assert.equal(typeof seqSecond, 'number')
  assert.ok(seqFirst! < seqSecond!)
  assert.equal(getResponseSequence(firstDup), seqFirst)
  assert.equal(getResponseSequence(firstFromCache), seqFirst)
})
