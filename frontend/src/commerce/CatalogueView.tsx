import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ApiError, getResponseSequence, isApiError, listProducts, type ListProductsOptions, type ProductListResponse, type ProductSort, type ProductSummary } from '../api/index.ts'
import { productCatalogue } from '../products/catalog'
import type { ProductDefinition } from '../products/types.ts'
import {
  CATALOGUE_MAX_SEARCH_LENGTH,
  CATALOGUE_SEARCH_DEBOUNCE_MS,
  CATALOGUE_SORT_OPTIONS,
  DEFAULT_CATALOGUE_QUERY,
  MAX_CATALOGUE_RESULTS,
  applyCataloguePageFailure,
  applyCataloguePageSuccess,
  beginCatalogueFetch,
  createInitialCatalogueBrowseState,
  formatCatalogueCardStock,
  formatCataloguePrice,
  hasActiveCatalogueFilters,
  isPurchasableStoreSelected,
  makeCatalogueItemKey,
  normalizeSearchInput,
  resolveInspectableDescriptor,
  toListProductsOptions,
  type CatalogueLoadMode,
  type CatalogueQueryParams,
  type CatalogueStockFilter,
} from './catalogueBrowse.ts'
import { CANONICAL_MALL_SLUG } from './catalogueState.ts'
import type { DefaultSkuCandidate } from './productDetail.ts'
import { useCommerce } from './useCommerce.ts'
import './catalogue.css'

export type ProductsFetcher = (
  mall: string,
  options?: ListProductsOptions,
) => Promise<ProductListResponse>

export type CatalogueViewProps = Readonly<{
  descriptors: readonly ProductDefinition[]
  onOpenProduct: (
    product: ProductSummary,
    trigger: HTMLButtonElement,
    inspect: boolean,
    descriptor?: ProductDefinition,
    defaultSkuMeta?: DefaultSkuCandidate,
  ) => void
  hidden?: boolean
  initialStore?: string
  fetchProducts?: ProductsFetcher
}>

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function currentTimeStamp(): string {
  return new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function CatalogueView({
  descriptors,
  onOpenProduct,
  hidden,
  initialStore = '',
  fetchProducts = listProducts,
}: CatalogueViewProps) {
  const titleId = useId()
  const searchInputId = useId()
  const storeSelectId = useId()
  const categorySelectId = useId()
  const stockSelectId = useId()
  const sortSelectId = useId()

  const { state: mallState, refresh } = useCommerce()

  const [searchInput, setSearchInput] = useState('')
  const [browseState, setBrowseState] = useState(() =>
    beginCatalogueFetch(createInitialCatalogueBrowseState(), { ...DEFAULT_CATALOGUE_QUERY, store: initialStore }, 'initial'),
  )

  const fetcherRef = useRef(fetchProducts)
  const latestQueryRef = useRef<CatalogueQueryParams>({ ...DEFAULT_CATALOGUE_QUERY, store: initialStore })
  const requestSeqRef = useRef(0)
  const activeAbortRef = useRef<AbortController | null>(null)
  const inFlightModeRef = useRef<CatalogueLoadMode | null>(null)
  const refreshOnReturn = useRef(true)
  const itemMetaRef = useRef(new WeakMap<ProductSummary, Readonly<{ epoch: number; revision: number }>>())
  const latestItemsRef = useRef(new Map<string, Readonly<{ item: ProductSummary; epoch: number; revision: number }>>())

  useEffect(() => {
    fetcherRef.current = fetchProducts
  }, [fetchProducts])

  const executeFetch = useCallback(
    (
      nextQuery: CatalogueQueryParams,
      mode: CatalogueLoadMode,
      options?: Readonly<{ cursor?: string | null; refreshCache?: boolean }>,
    ) => {
      if (mode === 'more' && inFlightModeRef.current === 'more') return

      activeAbortRef.current?.abort()
      const controller = new AbortController()
      activeAbortRef.current = controller
      inFlightModeRef.current = mode
      const seq = ++requestSeqRef.current
      const fetchEpoch = refresh.epoch()
      const fallbackRevision = refresh.nextRevision()
      latestQueryRef.current = nextQuery

      if (!refresh.isOnline()) {
        controller.abort()
        activeAbortRef.current = null
        inFlightModeRef.current = null
        setBrowseState(previous => applyCataloguePageFailure(previous,
          new ApiError({ status: 0, code: 'offline', title: 'Browser is offline.', retryable: true }), 'search'))
        return
      }

      void fetcherRef
        .current(
          CANONICAL_MALL_SLUG,
          toListProductsOptions(nextQuery, {
            cursor: options?.cursor,
            signal: controller.signal,
            refreshCache: options?.refreshCache,
          }),
        )
        .then(response => {
          if (controller.signal.aborted || seq !== requestSeqRef.current) return
          activeAbortRef.current = null
          inFlightModeRef.current = null
          const originSeq = getResponseSequence(response) ?? fallbackRevision
          const reconciledItems = response.items.map(item => {
            const key = makeCatalogueItemKey(item)
            const known = latestItemsRef.current.get(key)
            if (known && known.epoch === fetchEpoch && known.revision > originSeq) {
              return known.item
            }
            const meta = { epoch: fetchEpoch, revision: originSeq }
            itemMetaRef.current.set(item, meta)
            if (latestItemsRef.current.has(key)) latestItemsRef.current.delete(key)
            else if (latestItemsRef.current.size >= MAX_CATALOGUE_RESULTS) {
              const oldest = latestItemsRef.current.keys().next().value
              if (oldest !== undefined) latestItemsRef.current.delete(oldest)
            }
            latestItemsRef.current.set(key, { item, ...meta })
            return item
          })
          setBrowseState(previous => applyCataloguePageSuccess(
            previous,
            { ...response, items: reconciledItems },
            mode,
            currentTimeStamp(),
          ))
        })
        .catch(error => {
          if (controller.signal.aborted || isAbortError(error) || seq !== requestSeqRef.current) return
          activeAbortRef.current = null
          inFlightModeRef.current = null
          const apiError = isApiError(error)
            ? error
            : new ApiError({
                status: 0,
                code: 'catalogue_unavailable',
                title: 'Catalogue service could not be reached.',
                requestId: null,
                retryable: true,
              })
          setBrowseState(previous => applyCataloguePageFailure(previous, apiError, mode))
        })
    },
    [refresh],
  )

  useEffect(() => {
    const cancel = () => {
      if (activeAbortRef.current) refreshOnReturn.current = true
      activeAbortRef.current?.abort()
      activeAbortRef.current = null
      inFlightModeRef.current = null
    }
    const reload = () => {
      if (hidden) return
      refreshOnReturn.current = false
      const query = latestQueryRef.current
      setBrowseState(previous => beginCatalogueFetch(previous, query, 'search'))
      executeFetch(query, 'search')
    }
    const unsubscribe = refresh.subscribe(event => {
      cancel()
      refreshOnReturn.current = true
      if (event === 'refresh') latestItemsRef.current.clear()
      if (event === 'offline') {
        setBrowseState(previous => applyCataloguePageFailure(previous,
          new ApiError({ status: 0, code: 'offline', title: 'Browser is offline.', retryable: true }), 'search'))
      } else if (hidden) {
        setBrowseState(previous => beginCatalogueFetch(previous, previous.query, 'search'))
      } else reload()
    })
    if (refreshOnReturn.current) reload()
    return () => {
      unsubscribe()
      cancel()
    }
  }, [executeFetch, hidden, refresh])

  // Debounce free-text search input before firing backend search queries.
  useEffect(() => {
    if (hidden) return
    const normalized = normalizeSearchInput(searchInput)
    if (normalized === latestQueryRef.current.q) return

    const timer = window.setTimeout(() => {
      const nextQuery: CatalogueQueryParams = { ...latestQueryRef.current, q: normalized }
      setBrowseState(previous => beginCatalogueFetch(previous, nextQuery, 'search'))
      executeFetch(nextQuery, 'search')
    }, CATALOGUE_SEARCH_DEBOUNCE_MS)

    return () => window.clearTimeout(timer)
  }, [executeFetch, hidden, searchInput])

  const updateFilter = useCallback(
    (patch: Partial<CatalogueQueryParams>, mode: CatalogueLoadMode = 'search') => {
      const nextQuery: CatalogueQueryParams = { ...latestQueryRef.current, ...patch }
      if (patch.store !== undefined && !isPurchasableStoreSelected(patch.store, mallState.storesBySlug)) {
        return
      }
      setBrowseState(previous => beginCatalogueFetch(previous, nextQuery, mode))
      executeFetch(nextQuery, mode)
    },
    [executeFetch, mallState.storesBySlug],
  )

  const handleClearSearch = useCallback(() => {
    setSearchInput('')
    if (latestQueryRef.current.q !== '') {
      updateFilter({ q: '' }, 'search')
    }
  }, [updateFilter])

  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      const normalized = normalizeSearchInput(searchInput)
      if (normalized !== latestQueryRef.current.q) {
        updateFilter({ q: normalized }, 'search')
      }
    },
    [searchInput, updateFilter],
  )

  const handleResetFilters = useCallback(() => {
    setSearchInput('')
    setBrowseState(previous => beginCatalogueFetch(previous, DEFAULT_CATALOGUE_QUERY, 'search'))
    executeFetch(DEFAULT_CATALOGUE_QUERY, 'search')
  }, [executeFetch])

  const handleRetry = useCallback(() => {
    const mode: CatalogueLoadMode = browseState.hasLoadedOnce ? 'search' : 'initial'
    setBrowseState(previous => beginCatalogueFetch(previous, latestQueryRef.current, mode))
    executeFetch(latestQueryRef.current, mode, { refreshCache: true })
  }, [browseState.hasLoadedOnce, executeFetch])

  const handleLoadMore = useCallback(() => {
    if (
      inFlightModeRef.current === 'more' ||
      !browseState.hasMore ||
      !browseState.nextCursor ||
      browseState.status === 'loading_more'
    ) {
      return
    }
    const currentCursor = browseState.nextCursor
    setBrowseState(previous => beginCatalogueFetch(previous, previous.query, 'more'))
    executeFetch(browseState.query, 'more', { cursor: currentCursor })
  }, [browseState.hasMore, browseState.nextCursor, browseState.query, browseState.status, executeFetch])

  const { activeStores, plannedStores } = useMemo(() => {
    const active = []
    const planned = []
    for (const slug of mallState.storeOrder) {
      const store = mallState.storesBySlug[slug]
      if (!store) continue
      if (store.status === 'active') active.push(store)
      else planned.push(store)
    }
    return { activeStores: active, plannedStores: planned }
  }, [mallState.storeOrder, mallState.storesBySlug])

  const categoryOptions = useMemo(
    () =>
      Object.values(browseState.knownCategories).sort((a, b) => a.name.localeCompare(b.name)),
    [browseState.knownCategories],
  )

  const activeFiltersApplied = hasActiveCatalogueFilters({
    ...browseState.query,
    q: normalizeSearchInput(searchInput) || browseState.query.q,
  })
  const isBusy = browseState.status === 'loading' || browseState.status === 'searching'
  const isLoadingMore = browseState.status === 'loading_more'

  return (
    <section className="catalogue-view" aria-labelledby={titleId} hidden={hidden}>
      <header className="catalogue-header">
        <div>
          <p className="catalogue-eyebrow">Commercial Catalogue</p>
          <h1 id={titleId}>MallVerse Directory &amp; Catalogue</h1>
        </div>
        <p className="catalogue-subtitle">
          Search, filter, and sort published demonstration products from active stores, then inspect supported assets in the single-canvas 3D studio.
        </p>
      </header>

      <div className="catalogue-controls" role="search" aria-label="Search and filter catalogue">
        <div className="catalogue-field catalogue-field-search">
          <label htmlFor={searchInputId}>Search products</label>
          <div className="catalogue-search-row">
            <input
              id={searchInputId}
              type="search"
              value={searchInput}
              maxLength={CATALOGUE_MAX_SEARCH_LENGTH}
              placeholder="Name, product code, or keyword…"
              onChange={event => setSearchInput(event.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
            {(searchInput.length > 0 || browseState.query.q.length > 0) && (
              <button type="button" className="catalogue-btn" onClick={handleClearSearch}>
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="catalogue-field">
          <label htmlFor={storeSelectId}>Storefront</label>
          <select
            id={storeSelectId}
            value={browseState.query.store}
            onChange={event => updateFilter({ store: event.target.value })}
          >
            <option value="">
              All active stores
            </option>
            {browseState.query.store && !mallState.storesBySlug[browseState.query.store] && (
              <option value={browseState.query.store}>{browseState.query.store}</option>
            )}
            {activeStores.length > 0 && (
              <optgroup label="Active storefronts">
                {activeStores.map(store => (
                  <option key={store.slug} value={store.slug}>
                    {store.name} · Floor {store.floor.code} ({store.published_product_count})
                  </option>
                ))}
              </optgroup>
            )}
            {plannedStores.length > 0 && (
              <optgroup label="Planned stores (No inventory yet)">
                {plannedStores.map(store => (
                  <option key={store.slug} value={store.slug} disabled>
                    {store.name} · Floor {store.floor.code} (Planned)
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div className="catalogue-field">
          <label htmlFor={categorySelectId}>Category</label>
          <select
            id={categorySelectId}
            value={browseState.query.category}
            onChange={event => updateFilter({ category: event.target.value })}
          >
            <option value="">All categories</option>
            {browseState.query.category && !browseState.knownCategories[browseState.query.category] && (
              <option value={browseState.query.category}>{browseState.query.category}</option>
            )}
            {categoryOptions.map(category => (
              <option key={category.slug} value={category.slug}>
                {category.name}
              </option>
            ))}
          </select>
        </div>

        <div className="catalogue-field">
          <label htmlFor={stockSelectId}>Availability</label>
          <select
            id={stockSelectId}
            value={browseState.query.stockFilter}
            onChange={event =>
              updateFilter({ stockFilter: event.target.value as CatalogueStockFilter })
            }
          >
            <option value="all">All availability</option>
            <option value="in_stock">In stock only</option>
            <option value="out_of_stock">Out of stock only</option>
          </select>
        </div>

        <div className="catalogue-field">
          <label htmlFor={sortSelectId}>Sort by</label>
          <select
            id={sortSelectId}
            value={browseState.query.sort}
            onChange={event => updateFilter({ sort: event.target.value as ProductSort })}
          >
            {CATALOGUE_SORT_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="catalogue-status-strip" role="status" aria-live="polite">
        <div className="catalogue-status-badges">
          {browseState.status === 'loading' && (
            <span className="catalogue-pill">Loading live product catalogue…</span>
          )}
          {browseState.status === 'searching' && (
            <span className="catalogue-pill" data-tone={browseState.isStale ? 'stale' : undefined}>
              Updating catalogue results…
            </span>
          )}
          {browseState.status === 'ready' && (
            <span className="catalogue-pill">
              Showing {browseState.items.length} {browseState.items.length === 1 ? 'product' : 'products'}
              {browseState.hasMore ? ' (more available)' : ''}
              {browseState.lastUpdatedAt ? ` · Synced ${browseState.lastUpdatedAt}` : ''}
            </span>
          )}
          {browseState.isStale && browseState.status === 'error' && (
            <span className="catalogue-pill" data-tone="stale">
              Showing last known results. Prices and availability are unconfirmed.
            </span>
          )}
        </div>

        {activeFiltersApplied && (
          <button type="button" className="catalogue-btn" onClick={handleResetFilters}>
            Reset filters
          </button>
        )}
      </div>

      {browseState.status === 'error' && browseState.error && (
        <div className="catalogue-banner" data-tone="error" role="alert">
          <div className="catalogue-banner-text">
            <strong>Live catalogue unavailable: {browseState.error.title}</strong>
            <p>
              {browseState.isStale
                ? 'Previously loaded items remain visible below as stale snapshots. Other 3D MallVerse views remain fully usable.'
                : 'Other 3D MallVerse views remain fully usable while offline.'}
              {browseState.error.requestId ? ` (Request ${browseState.error.requestId})` : ''}
            </p>
          </div>
          <button type="button" className="catalogue-btn catalogue-btn-primary" onClick={handleRetry}>
            Retry
          </button>
        </div>
      )}

      {browseState.items.length > 0 ? (
        <ul className="catalogue-grid">
          {browseState.items.map(item => {
            const match = resolveInspectableDescriptor(item, descriptors, CANONICAL_MALL_SLUG, productCatalogue)
            const stock = formatCatalogueCardStock(item, browseState.isStale)
            const formattedPrice = formatCataloguePrice(item, browseState.isStale)

            return (
              <li
                key={`${item.store.slug}::${item.product_code}`}
                className="catalogue-card"
                data-stale={browseState.isStale}
                data-listing-id={item.listing_id}
              >
                <div className="catalogue-card-body">
                  <div className="catalogue-card-visual">
                    <span className="catalogue-card-category">{item.category.name}</span>
                    <span
                      className="catalogue-card-3d-badge"
                      data-ready={match.status === 'inspectable'}
                    >
                      {match.status === 'inspectable' ? '3D Ready' : '3D preview unavailable'}
                    </span>
                  </div>
                  <h2>{item.name}</h2>
                  <p className="catalogue-card-code">{item.product_code}</p>
                  <p className="catalogue-card-store">
                    {item.store.name} · Floor {item.store.floor_code}
                  </p>
                  {item.description && <p className="catalogue-card-description">{item.description}</p>}
                </div>

                <div className="catalogue-card-commerce">
                  <div className="catalogue-card-price-row">
                    {formattedPrice && <span className="catalogue-card-price">{formattedPrice}</span>}
                    <span className="catalogue-card-stock" data-stock={stock.kind}>
                      {stock.label}
                    </span>
                  </div>
                  <span className="catalogue-card-sku">
                    SKU {item.default_variant_sku} · {item.variant_count}{' '}
                    {item.variant_count === 1 ? 'variant' : 'variants'}
                  </span>
                  <div className="catalogue-card-actions">
                    {match.status === 'inspectable' && (
                      <button
                        type="button"
                        className="catalogue-btn catalogue-btn-primary"
                        onClick={event => {
                          const meta = itemMetaRef.current.get(item)
                          const defaultSkuMeta = meta ? { sku: item.default_variant_sku, ...meta, isStale: browseState.isStale } : undefined
                          onOpenProduct(item, event.currentTarget, true, match.descriptor, defaultSkuMeta)
                        }}
                      >
                        Inspect in 3D
                      </button>
                    )}
                    <button type="button" className="catalogue-btn" onClick={event => {
                      const meta = itemMetaRef.current.get(item)
                      const defaultSkuMeta = meta ? { sku: item.default_variant_sku, ...meta, isStale: browseState.isStale } : undefined
                      onOpenProduct(item, event.currentTarget, false, match.status === 'inspectable' ? match.descriptor : undefined, defaultSkuMeta)
                    }}>
                      View details
                    </button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        browseState.status === 'ready' && (
          <div className="catalogue-empty">
            <p>No published products match your search or filter criteria.</p>
            {activeFiltersApplied && (
              <button type="button" className="catalogue-btn catalogue-btn-primary" onClick={handleResetFilters}>
                Reset search &amp; filters
              </button>
            )}
          </div>
        )
      )}

      {browseState.paginationError && (
        <div className="catalogue-banner" data-tone="error" role="alert">
          <div className="catalogue-banner-text">
            <strong>Could not load additional products: {browseState.paginationError.title}</strong>
            <p>
              {browseState.paginationError.code === 'invalid_cursor'
                ? 'This pagination cursor expired or no longer matches the active query.'
                : 'Existing results remain preserved above.'}
            </p>
          </div>
          {browseState.paginationError.code === 'invalid_cursor' ? (
            <button type="button" className="catalogue-btn catalogue-btn-primary" onClick={handleRetry}>
              Reload from start
            </button>
          ) : (
            <button type="button" className="catalogue-btn catalogue-btn-primary" onClick={handleLoadMore}>
              Retry page
            </button>
          )}
        </div>
      )}

      {(browseState.hasMore || isLoadingMore) && (
        <div className="catalogue-pagination">
          <span className="catalogue-pagination-meta">
            Loaded {browseState.items.length} products
          </span>
          <button
            type="button"
            className="catalogue-btn catalogue-btn-primary"
            disabled={isBusy || isLoadingMore || !browseState.nextCursor}
            onClick={handleLoadMore}
          >
            {isLoadingMore ? 'Loading more…' : 'Load more'}
          </button>
        </div>
      )}
      {browseState.resultLimitReached && !isBusy && (
        <p className="catalogue-pagination-meta" role="status">Refine your filters to see results beyond the display limit.</p>
      )}
    </section>
  )
}
