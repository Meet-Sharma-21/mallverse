import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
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
import { CANONICAL_MALL_SLUG, CANONICAL_STORE_SLUG } from './catalogueState.ts'
import type { DefaultSkuCandidate } from './productDetail.ts'
import { useCommerce } from './useCommerce.ts'
import { BoutiqueVisual } from './BoutiqueVisual'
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
    descriptor?: ProductDefinition,
    defaultSkuMeta?: DefaultSkuCandidate,
  ) => void
  navigation: ReactNode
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
  navigation,
  hidden,
  initialStore = '',
  fetchProducts = listProducts,
}: CatalogueViewProps) {
  const titleId = useId()
  const menuId = useId()
  const filtersId = useId()
  const [filtersOpen, setFiltersOpen] = useState(false)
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

  const activeStores = mallState.storeOrder.map(slug => mallState.storesBySlug[slug])
    .filter(store => store?.status === 'active')
  const categories = useMemo(() => {
    const published = new Map(Object.values(mallState.productsByKey).map(item => [item.category.slug, item.category.name]))
    for (const category of Object.values(browseState.knownCategories)) published.set(category.slug, category.name)
    return [...published].sort((a, b) => a[1].localeCompare(b[1]))
  }, [browseState.knownCategories, mallState.productsByKey])

  const { query, items, status, isStale, paginationError } = browseState
  const isBusy = status === 'loading' || status === 'searching'
  const isLoadingMore = status === 'loading_more'
  const applied: { key: 'store' | 'category' | 'stockFilter'; label: string }[] = []
  if (query.store) applied.push({ key: 'store', label: mallState.storesBySlug[query.store]?.name ?? 'Selected store' })
  if (query.category) {
    const category = categories.find(([slug]) => slug === query.category)
    applied.push({ key: 'category', label: category?.[1] ?? 'Selected category' })
  }
  if (query.stockFilter !== 'all') {
    applied.push({ key: 'stockFilter', label: query.stockFilter === 'in_stock' ? 'In stock' : 'Out of stock' })
  }
  const filtered = hasActiveCatalogueFilters(query)
  const cards = useMemo(() => items.map(item => {
    const match = resolveInspectableDescriptor(item, descriptors, CANONICAL_MALL_SLUG, productCatalogue)
    return { item, descriptor: match.status === 'inspectable' ? match.descriptor : undefined }
  }), [items, descriptors])
  const feature = !filtered && cards.find(({ descriptor }) =>
    descriptor?.storeId === CANONICAL_STORE_SLUG && descriptor.id === 'ELEC-HP-001')
  const open = ({ item, descriptor }: typeof cards[number], trigger: HTMLButtonElement) => {
    const meta = itemMetaRef.current.get(item)
    onOpenProduct(item, trigger, descriptor, meta && { sku: item.default_variant_sku, ...meta, isStale })
  }

  return (
    <section className="catalogue-view" aria-labelledby={titleId} hidden={hidden}>
      {!hidden && <header className="boutique-header boutique-wrap">
        <a href="#" className="boutique-brand" aria-label="MallVerse home">
          <svg aria-hidden="true" width="40" height="34" viewBox="0 0 44 36" fill="none"
            stroke="currentColor" strokeWidth="1.65">
            <path d="M2 32 10 4l12 21L34 4l8 28M9 32l4-14 9 15 9-15 4 14" />
          </svg>
          MallVerse
        </a>
        <div className="boutique-search" role="search">
          <svg aria-hidden="true" width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="6.5" /><path d="m13 13 5.5 5.5" />
          </svg>
          <input type="search" aria-label="Search products" placeholder="Search products" value={searchInput}
            maxLength={CATALOGUE_MAX_SEARCH_LENGTH} onChange={event => setSearchInput(event.target.value)}
            onKeyDown={handleSearchKeyDown} />
          {searchInput && <button type="button" aria-label="Clear search" onClick={handleClearSearch}>×</button>}
        </div>
        <nav aria-label="Shopping">
          <a href="#explore">Enter the Mall <span aria-hidden="true">↗</span></a>
          <button type="button" popoverTarget={menuId}>Menu
            <svg aria-hidden="true" width="22" height="16" viewBox="0 0 22 16" stroke="currentColor" strokeWidth="1.5">
              <path d="M0 4h22M0 12h22" />
            </svg>
          </button>
          <div id={menuId} className="boutique-menu" popover="auto" onClick={event => {
            if ((event.target as Element).closest('a, button')) event.currentTarget.hidePopover()
          }}>
            {navigation}
          </div>
        </nav>
      </header>}

      {feature && (
        <div className="boutique-feature">
          <div className="boutique-wrap">
            <div className="boutique-portrait">
              <BoutiqueVisual product={feature.descriptor} featured />
            </div>
            <div className="boutique-feature-copy">
              <p>In focus · {feature.item.store.name}</p>
              <h1 id={titleId}>Discover the <em>extraordinary.</em></h1>
              <button type="button" onClick={event => open(feature, event.currentTarget)}>
                <span>{feature.item.name}</span>
                <span>{priceLabel(feature.item, isStale)}</span>
                <svg aria-hidden="true" width="24" height="16" viewBox="0 0 24 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                  <path d="M0 8h22M15 1l7 7-7 7" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="boutique-wrap boutique-results">
        <div className="boutique-toolbar">
          {feature ? <h2>The collection</h2> : <h1 id={titleId}>{query.q ? 'Search results' : 'The collection'}</h1>}
          <span role="status">
            {isBusy ? (items.length ? 'Updating…' : 'Loading…') :
              status !== 'error' && `${items.length}${browseState.hasMore || browseState.resultLimitReached ? '+' : ''} ${items.length === 1 ? 'item' : 'items'}`}
          </span>
          <div className="boutique-tools">
            <button type="button" aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen(!filtersOpen)}>
              <svg aria-hidden="true" width="19" height="18" viewBox="0 0 20 18" stroke="currentColor" fill="none" strokeWidth="1.4">
                <path d="M0 5h4m4 0h12M0 13h12m4 0h4"/><circle cx="6" cy="5" r="2"/><circle cx="14" cy="13" r="2"/>
              </svg>
              Filters{applied.length > 0 && ` (${applied.length})`}
            </button>
            <label className="boutique-sort">
              {query.sort === DEFAULT_CATALOGUE_QUERY.sort ? 'Sort by' : CATALOGUE_SORT_OPTIONS.find(o => o.value === query.sort)?.label}
              <svg aria-hidden="true" width="12" height="8" viewBox="0 0 12 8" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="m1 1 5 5 5-5"/>
              </svg>
              <select aria-label="Sort by" value={query.sort} onChange={event => updateFilter({ sort: event.target.value as ProductSort })}>
                {CATALOGUE_SORT_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.value === DEFAULT_CATALOGUE_QUERY.sort ? 'Default order' : option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div id={filtersId} className="boutique-filters" hidden={!filtersOpen}>
          <label>Store
            <select value={query.store} onChange={event => updateFilter({ store: event.target.value })}>
              <option value="">All stores</option>
              {query.store && !activeStores.some(store => store.slug === query.store) &&
                <option value={query.store}>Selected store</option>}
              {activeStores.map(store => <option key={store.slug} value={store.slug}>{store.name}</option>)}
            </select>
          </label>
          <label>Category
            <select value={query.category} onChange={event => updateFilter({ category: event.target.value })}>
              <option value="">All categories</option>
              {query.category && !categories.some(([slug]) => slug === query.category) &&
                <option value={query.category}>Selected category</option>}
              {categories.map(([slug, name]) => <option key={slug} value={slug}>{name}</option>)}
            </select>
          </label>
          <label>Availability
            <select value={query.stockFilter} onChange={event => updateFilter({ stockFilter: event.target.value as CatalogueStockFilter })}>
              <option value="all">All availability</option>
              <option value="in_stock">In stock</option>
              <option value="out_of_stock">Out of stock</option>
            </select>
          </label>
        </div>

        {filtered && (
          <div className="boutique-applied">
            {applied.map(({ key, label }) => (
              <button type="button" key={key} onClick={() => updateFilter({ [key]: DEFAULT_CATALOGUE_QUERY[key] })}
                aria-label={`Remove ${label} filter`}>
                {label} <span aria-hidden="true">×</span>
              </button>
            ))}
            <button type="button" onClick={handleResetFilters}>Clear all</button>
          </div>
        )}

        {status === 'error' && (
          <div className="catalogue-banner" role="alert">
            <span>{isStale ? 'Showing your last results. Prices and availability may have changed.' : 'We couldn’t load the collection. Please try again.'}</span>
            <button type="button" className="catalogue-btn" onClick={handleRetry}>Retry</button>
          </div>
        )}

        {items.length > 0 ? (
          <ul className="catalogue-grid" aria-busy={isBusy || isLoadingMore}>
            {cards.map(card => {
              const { item, descriptor } = card
              const stock = formatCatalogueCardStock(item, isStale)
              return (
                <li key={makeCatalogueItemKey(item)}>
                  <button type="button" className="catalogue-card" onClick={event => open(card, event.currentTarget)}>
                    <span className="catalogue-card-visual">
                      <BoutiqueVisual product={descriptor} />
                    </span>
                    <span className="catalogue-card-name">{item.name}</span>
                    <span className="catalogue-card-price">{priceLabel(item, isStale)}</span>
                    <span className="catalogue-card-stock" data-stock={stock.kind}>
                      {stock.kind === 'in_stock' ? 'In stock' : stock.kind === 'stale' ? 'Stock unconfirmed' : stock.label}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : status === 'ready' && (
          <div className="catalogue-empty">
            <p>{filtered ? 'No products match your selection.' : 'There are no products available right now.'}</p>
            {filtered && <button type="button" className="catalogue-btn" onClick={handleResetFilters}>View all products</button>}
          </div>
        )}

        {paginationError ? (
          <div className="catalogue-banner" role="alert">
            <span>We couldn’t load more products.</span>
            {paginationError.code === 'invalid_cursor'
              ? <button type="button" className="catalogue-btn" onClick={handleRetry}>Reload collection</button>
              : <button type="button" className="catalogue-btn" onClick={handleLoadMore}>Retry</button>}
          </div>
        ) : (browseState.hasMore || isLoadingMore) && (
          <div className="catalogue-pagination">
            <button type="button" className="catalogue-btn" disabled={isBusy || isLoadingMore || !browseState.nextCursor} onClick={handleLoadMore}>
              {isLoadingMore ? 'Loading more…' : 'Load more'}
            </button>
          </div>
        )}
        {browseState.resultLimitReached && !isBusy && (
          <p role="status">Refine your filters to see more products.</p>
        )}
      </div>
    </section>
  )
}

function priceLabel(item: ProductSummary, stale: boolean) {
  const price = formatCataloguePrice(item, false)?.replace(/\.00$/, '')
  if (!price) return 'Price unavailable'
  return stale ? `${price} last known` : price
}
