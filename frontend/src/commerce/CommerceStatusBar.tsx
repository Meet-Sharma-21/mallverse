import { atriumDirectoryStores } from '../world/atrium/layout.ts'
import { formatStoreStatusLabel, summarizeStoreCounts } from './catalogueState.ts'
import { useCommerce } from './useCommerce.ts'
import './commerce.css'

const spatialCategoryBySlug = new Map(atriumDirectoryStores.map(store => [store.id, store.category]))

export function CommerceStatusBar() {
  const { state, retry } = useCommerce()
  const counts = summarizeStoreCounts(state)
  const nextech = state.storesBySlug.nextech

  return (
    <section className="commerce-bar" aria-label="Live mall catalogue status">
      <div className="commerce-bar-row">
        <div className="commerce-bar-summary" role="status" aria-live="polite">
          {state.status === 'loading' && !state.hasLoadedOnce && (
            <span className="commerce-badge" data-tone="loading">
              Syncing live MallVerse catalogue…
            </span>
          )}
          {state.status === 'loading' && state.hasLoadedOnce && (
            <span className="commerce-badge" data-tone="stale">
              Refreshing live catalogue (cached values shown are stale)…
            </span>
          )}
          {state.status === 'ready' && state.mall && (
            <span className="commerce-badge" data-tone="ready">
              {state.mall.name} · {counts.activeCount} active store ({nextech?.name ?? 'NexTech'}:{' '}
              {counts.activeProductCount} products) · {counts.plannedCount} planned · {state.mall.currency}
              {state.lastUpdatedAt ? ` · Updated ${state.lastUpdatedAt}` : ''}
            </span>
          )}
          {state.status === 'error' && !state.hasLoadedOnce && (
            <span className="commerce-badge" data-tone="offline">
              Live catalogue offline — viewing local 3D showroom ({state.error?.title ?? 'Service unavailable'})
            </span>
          )}
          {state.status === 'error' && state.hasLoadedOnce && (
            <span className="commerce-badge" data-tone="stale">
              Live catalogue offline — retained pricing is stale and unconfirmed ({state.error?.title ?? 'Service unavailable'})
            </span>
          )}
          {state.assetMismatches.length > 0 && (
            <span className="commerce-mismatch-note">
              {state.assetMismatches.length} asset reference check notice{state.assetMismatches.length === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className="commerce-bar-actions">
          {state.hasLoadedOnce && (
            <details className="commerce-directory">
              <summary>
                Directory ({state.floors.length} floors · {counts.activeCount} active / {counts.plannedCount} planned)
              </summary>
              <div className="commerce-directory-panel">
                {state.mall && (
                  <p className="commerce-directory-meta">
                    {state.mall.name} ({state.mall.slug}) · Currency {state.mall.currency} · Timezone {state.mall.timezone}
                  </p>
                )}
                {state.floors.map(floor => {
                  const floorStores = state.storeOrder
                    .map(slug => state.storesBySlug[slug])
                    .filter(store => store && store.floor.code === floor.code)
                  return (
                    <div key={floor.code} className="commerce-floor-group">
                      <div className="commerce-floor-heading">
                        <strong>
                          {floor.code} · {floor.name}
                        </strong>
                        <span>
                          {floor.active_store_count} active · {floor.planned_store_count} planned
                        </span>
                      </div>
                      <ul className="commerce-store-list">
                        {floorStores.map(store => {
                          if (!store) return null
                          const category = spatialCategoryBySlug.get(store.slug)
                          return (
                            <li key={store.slug} className="commerce-store-item" data-status={store.status}>
                              <span>
                                {store.name}
                                {category ? ` · ${category}` : ''}
                              </span>
                              <span>
                                {store.status === 'active'
                                  ? `${formatStoreStatusLabel(store.status)} · ${store.published_product_count} items`
                                  : formatStoreStatusLabel(store.status)}
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )
                })}
              </div>
            </details>
          )}
          <button
            type="button"
            className="commerce-retry-btn"
            disabled={state.status === 'loading'}
            onClick={retry}
          >
            {state.status === 'loading' ? 'Syncing…' : state.status === 'error' ? 'Retry' : 'Refresh'}
          </button>
        </div>
      </div>
    </section>
  )
}
