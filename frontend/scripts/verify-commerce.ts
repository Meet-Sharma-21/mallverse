import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ApiError,
  type FloorSummary,
  type MallSummary,
  type ProductSummary,
  type StoreSummary,
} from '../src/api/index.ts'
import {
  CANONICAL_MALL_SLUG,
  CANONICAL_STORE_SLUG,
  applyCommerceFailure,
  applyCommerceSuccess,
  beginCommerceLoad,
  createInitialCommerceState,
  fetchMallCommerceSnapshot,
  formatMinorCurrency,
  formatStoreStatusLabel,
  lookupStoreCommerce,
  makeProductKey,
  presentProductCommerce,
  summarizeStoreCounts,
  type CommerceCatalogueSource,
} from '../src/commerce/catalogueState.ts'
import type { ProductDefinition } from '../src/products/types.ts'

const knownDescriptors: readonly ProductDefinition[] = [
  {
    id: 'ELEC-HP-001',
    name: 'White Wireless Headphones',
    categoryId: 'electronics',
    storeId: 'nextech',
    modelUrl: '/models/electronics/headphones/white-wireless-headphones.glb',
    assetLicenceRef: 'ELEC-HP-001',
  },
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
    id: 'ELEC-EB-001',
    name: 'Wireless Earbuds',
    categoryId: 'electronics',
    storeId: 'nextech',
    modelUrl: '/models/electronics/earbuds/nextech-wireless-earbuds.glb',
    assetLicenceRef: 'ELEC-EB-001',
  },
]

const sampleMall: MallSummary = {
  slug: 'mallverse',
  name: 'MallVerse',
  status: 'active',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
}

const sampleFloors: readonly FloorSummary[] = [
  { code: 'G', ordinal: 0, name: 'Arrival', active_store_count: 1, planned_store_count: 4 },
  { code: 'L1', ordinal: 1, name: 'Style', active_store_count: 0, planned_store_count: 5 },
]

const sampleStores: readonly StoreSummary[] = [
  {
    slug: 'nextech',
    name: 'NexTech',
    status: 'active',
    floor: { code: 'G', ordinal: 0, name: 'Arrival' },
    published_product_count: 8,
  },
  {
    slug: 'lumen-jewels',
    name: 'Lumen Jewels',
    status: 'planned',
    floor: { code: 'G', ordinal: 0, name: 'Arrival' },
    published_product_count: 0,
  },
]

function makeSummary(
  productCode: string,
  name: string,
  amountMinor: number,
  quantity: number,
  assetPath: string,
  licenceRef = productCode,
): ProductSummary {
  return {
    listing_id: `listing-${productCode}`,
    product_code: productCode,
    name,
    description: null,
    category: { slug: 'electronics', name: 'Electronics' },
    store: { slug: 'nextech', name: 'NexTech', floor_code: 'G' },
    price: { amount_minor: amountMinor, currency: 'INR' },
    availability: { in_stock: quantity > 0, available_quantity: quantity },
    variant_count: 1,
    default_variant_sku: `${productCode}-DEFAULT`,
    primary_media: {
      kind: 'model_3d',
      asset_key: assetPath,
      licence_ref: licenceRef,
      alt_text: `${name} interactive 3D model`,
      sort_order: 0,
    },
  }
}

test('INR minor-unit currency formatting and store status labels match specification', () => {
  assert.equal(formatMinorCurrency(2499900, 'INR'), '₹24,999.00')
  assert.equal(formatMinorCurrency(249900, 'INR'), '₹2,499.00')
  assert.equal(formatMinorCurrency(0, 'INR'), '₹0.00')
  assert.equal(formatMinorCurrency(-1, 'INR'), null)

  assert.equal(formatStoreStatusLabel('active'), 'Active')
  assert.equal(formatStoreStatusLabel('planned'), 'Planned')
})

test('product code mapping, out-of-stock, missing data, unknown items, and 3D descriptor identity preservation', () => {
  const snapshotBefore = knownDescriptors.map(item => ({ ...item }))
  const loading = beginCommerceLoad(createInitialCommerceState(CANONICAL_MALL_SLUG))
  assert.equal(loading.status, 'loading')
  assert.equal(presentProductCommerce(loading, 'ELEC-SP-001').priceLabel, null)
  assert.equal(presentProductCommerce(loading, 'ELEC-SP-001').stockKind, 'unavailable')

  const products: readonly ProductSummary[] = [
    makeSummary('ELEC-HP-001', 'White Wireless Headphones', 249900, 12, 'models/electronics/headphones/white-wireless-headphones.glb'),
    makeSummary('ELEC-SP-001', 'Smartphone', 2499900, 0, 'models/electronics/wrong-path.glb', 'ELEC-SP-001'),
    makeSummary('ELEC-NEW-999', 'Unknown Unplaced Device', 99900, 4, 'models/electronics/unknown.glb'),
  ]

  const ready = applyCommerceSuccess(
    loading,
    { mall: sampleMall, floors: sampleFloors, stores: sampleStores, products, updatedAt: '16:30:00' },
    knownDescriptors,
  )

  assert.equal(ready.status, 'ready')
  assert.equal(ready.hasLoadedOnce, true)
  assert.equal(ready.isStale, false)

  // Verify indexed lookup & INR/availability formatting.
  assert.ok(ready.productsByKey[makeProductKey('ELEC-HP-001', CANONICAL_STORE_SLUG, CANONICAL_MALL_SLUG)])
  const headphones = presentProductCommerce(ready, 'ELEC-HP-001')
  assert.equal(headphones.priceLabel, '₹2,499.00')
  assert.equal(headphones.stockKind, 'in_stock')
  assert.equal(headphones.stockLabel, 'In stock (12 available)')
  assert.equal(headphones.assetMismatchWarning, null)

  // Verify live 0-stock is distinctly reported as out_of_stock, while asset path mismatch is safely flagged.
  const phone = presentProductCommerce(ready, 'ELEC-SP-001')
  assert.equal(phone.priceLabel, '₹24,999.00')
  assert.equal(phone.stockKind, 'out_of_stock')
  assert.equal(phone.stockLabel, 'Out of stock')
  assert.ok(phone.assetMismatchWarning?.includes('ELEC-SP-001'))

  // Verify missing commercial data on a known 3D descriptor stays unavailable (never zero stock).
  const earbuds = presentProductCommerce(ready, 'ELEC-EB-001')
  assert.equal(earbuds.priceLabel, null)
  assert.equal(earbuds.stockKind, 'unavailable')
  assert.equal(earbuds.stockLabel, 'Stock information unavailable')

  // Unknown backend items are tracked safely without altering known 3D descriptors.
  assert.deepEqual(ready.unmappedProducts, ['ELEC-NEW-999'])
  assert.deepEqual(knownDescriptors, snapshotBefore)

  // Store summary preserves active vs planned distinction.
  assert.equal(lookupStoreCommerce(ready, 'nextech')?.status, 'active')
  assert.equal(lookupStoreCommerce(ready, 'lumen-jewels')?.status, 'planned')
  assert.deepEqual(summarizeStoreCounts(ready), {
    activeCount: 1,
    plannedCount: 1,
    activeProductCount: 8,
  })
})

test('loading/offline transitions never fabricate stock and explicitly mark stale snapshots', () => {
  const initial = beginCommerceLoad(createInitialCommerceState())
  const offlineInitial = applyCommerceFailure(
    initial,
    new ApiError({ status: 503, code: 'service_not_ready', title: 'Unavailable', retryable: true }),
  )
  assert.equal(offlineInitial.status, 'error')
  assert.equal(offlineInitial.hasLoadedOnce, false)
  assert.equal(offlineInitial.isStale, false)

  const initialView = presentProductCommerce(offlineInitial, 'ELEC-HP-001')
  assert.equal(initialView.priceLabel, null)
  assert.equal(initialView.stockKind, 'unavailable')
  assert.equal(initialView.stockLabel, 'Stock information unavailable')

  // First load succeeds -> subsequent retry fails -> cached values retained ONLY as explicitly stale.
  const loaded = applyCommerceSuccess(
    offlineInitial,
    {
      mall: sampleMall,
      floors: sampleFloors,
      stores: sampleStores,
      products: [
        makeSummary(
          'ELEC-HP-001',
          'White Wireless Headphones',
          249900,
          12,
          'models/electronics/headphones/white-wireless-headphones.glb',
        ),
      ],
      updatedAt: '16:31:00',
    },
    knownDescriptors,
  )

  const retrying = beginCommerceLoad(loaded)
  assert.equal(retrying.status, 'loading')
  assert.equal(retrying.isStale, true)

  const failedAfterLoad = applyCommerceFailure(
    retrying,
    new ApiError({ status: 0, code: 'network_error', title: 'Offline', retryable: true }),
  )
  assert.equal(failedAfterLoad.status, 'error')
  assert.equal(failedAfterLoad.isStale, true)

  const staleView = presentProductCommerce(failedAfterLoad, 'ELEC-HP-001')
  assert.equal(staleView.isStale, true)
  assert.equal(staleView.stockKind, 'stale')
  assert.equal(staleView.priceLabel, '₹2,499.00 (stale)')
  assert.equal(staleView.stockLabel, 'Availability unconfirmed (offline · stale snapshot)')
})

test('fetchMallCommerceSnapshot supports pagination, retry skipCache, and AbortController cancellation', async () => {
  const skipCacheCalls: boolean[] = []
  let abortTarget: Promise<unknown> | null = null

  const source: CommerceCatalogueSource = {
    listMalls: async () => ({ items: [sampleMall] }),
    listFloors: async mall => ({ mall_slug: mall, items: sampleFloors }),
    listStores: async mall => ({ mall_slug: mall, items: sampleStores }),
    listProducts: async (mall, options) => {
      skipCacheCalls.push(Boolean(options?.skipCache))
      if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      if (!options?.cursor) {
        return {
          mall_slug: mall,
          items: [
            makeSummary(
              'ELEC-HP-001',
              'White Wireless Headphones',
              249900,
              12,
              'models/electronics/headphones/white-wireless-headphones.glb',
            ),
          ],
          pagination: { limit: 24, has_more: true, next_cursor: 'page-2' },
        }
      }
      return {
        mall_slug: mall,
        items: [
          makeSummary(
            'ELEC-EB-001',
            'Wireless Earbuds',
            349900,
            15,
            'models/electronics/earbuds/nextech-wireless-earbuds.glb',
          ),
        ],
        pagination: { limit: 24, has_more: false, next_cursor: null },
      }
    },
  }

  const snapshot = await fetchMallCommerceSnapshot(source, { skipCache: true })
  assert.equal(snapshot.products.length, 2)
  assert.deepEqual(skipCacheCalls, [true, true])

  const cancellableSource: CommerceCatalogueSource = {
    ...source,
    listMalls: options => {
      abortTarget = new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))
      })
      return abortTarget as Promise<{ items: readonly MallSummary[] }>
    },
  }

  const controller = new AbortController()
  const pending = fetchMallCommerceSnapshot(cancellableSource, { signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, (err: unknown) => err instanceof Error && err.name === 'AbortError')
})

test('premium-preview 3D descriptors keep localPreview URLs intact during commerce sync', () => {
  const previewDescriptors: readonly ProductDefinition[] = [
    {
      id: 'ELEC-SP-001',
      name: 'Smartphone',
      categoryId: 'electronics',
      storeId: 'nextech',
      modelUrl: '/__premium-preview/premium-smartphone.glb',
      assetLicenceRef: null,
      localPreview: true,
    },
  ]
  const refBefore = previewDescriptors[0]

  const ready = applyCommerceSuccess(
    createInitialCommerceState(),
    {
      mall: sampleMall,
      floors: sampleFloors,
      stores: sampleStores,
      products: [
        makeSummary(
          'ELEC-SP-001',
          'Smartphone',
          2499900,
          8,
          'models/electronics/smartphones/nextech-smartphone-silver.glb',
        ),
      ],
      updatedAt: '16:32:00',
    },
    previewDescriptors,
  )

  assert.equal(previewDescriptors[0], refBefore)
  assert.equal(previewDescriptors[0]?.modelUrl, '/__premium-preview/premium-smartphone.glb')
  assert.equal(previewDescriptors[0]?.localPreview, true)
  assert.equal(ready.assetMismatches.length, 0)
  assert.equal(presentProductCommerce(ready, 'ELEC-SP-001').priceLabel, '₹24,999.00')
})
