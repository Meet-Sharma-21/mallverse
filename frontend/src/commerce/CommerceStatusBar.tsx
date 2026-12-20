import { useMemo, useRef } from 'react'
import { atriumDirectoryStores, atriumFloorIdentificationSigns } from '../world/atrium/layout.ts'
import { CANONICAL_MALL_SLUG, formatStoreStatusLabel, summarizeStoreCounts } from './catalogueState.ts'
import { reconcileDirectory } from './directory.ts'
import { useCommerce } from './useCommerce.ts'
import './commerce.css'

const layout = {
  mallSlug: CANONICAL_MALL_SLUG,
  floorCodes: atriumFloorIdentificationSigns.map(floor => floor.code),
  stores: atriumDirectoryStores,
}

export function CommerceStatusBar({ onShowroom, onCatalogue, compact = false }: {
  compact?: boolean
  onShowroom: () => void
  onCatalogue: (store: string) => void
}) {
  const { state, retry } = useCommerce()
  const menu = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const { mall, floors, stores } = state
  const directory = useMemo(() => reconcileDirectory(layout, mall ? {
    mallSlug: mall.slug, floors, stores,
  } : null), [mall, floors, stores])
  const counts = summarizeStoreCounts(state)
  const groups = [...directory.floors, { code: null, name: 'Unassigned floor' }]
  const navigate = (open: () => void) => {
    if (menu.current) menu.current.open = false
    summary.current?.focus({ preventScroll: true })
    open()
  }

  return (
    <section className="commerce-bar" aria-label={compact ? 'Shopping options' : 'Live mall catalogue status'}>
      <div className="commerce-bar-row">
        {!compact && <div className="commerce-bar-summary" role="status" aria-live="polite">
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
              {state.mall.name} · {counts.activeCount} active · {counts.activeProductCount} published products ·{' '}
              {counts.plannedCount} planned · {state.mall.currency}
              {state.lastUpdatedAt ? ` · Updated ${state.lastUpdatedAt}` : ''}
            </span>
          )}
          {state.status === 'error' && !state.hasLoadedOnce && (
            <span className="commerce-badge" data-tone="offline">
              Catalogue service unavailable — local showroom available ({state.error?.title ?? 'Service unavailable'})
            </span>
          )}
          {state.status === 'error' && state.hasLoadedOnce && (
            <span className="commerce-badge" data-tone="stale">
              Catalogue service unavailable — retained pricing is unconfirmed ({state.error?.title ?? 'Service unavailable'})
            </span>
          )}
          {state.productScanLimited && (
            <span className="commerce-mismatch-note">Some showroom listings were outside the summary scan. Use the catalogue for a full search.</span>
          )}
          {state.assetMismatches.length > 0 && (
            <span className="commerce-mismatch-note">
              {state.assetMismatches.length} asset reference check notice{state.assetMismatches.length === 1 ? '' : 's'}
            </span>
          )}
        </div>}

        <div className="commerce-bar-actions">
          <details ref={menu} className="commerce-directory">
            <summary ref={summary}>{compact ? 'Mall directory' : `Directory (${directory.floors.length} floors)`}</summary>
            <div className="commerce-directory-panel">
              <p className="commerce-directory-meta">
                {state.isStale ? 'Last known commercial directory' : state.hasLoadedOnce ? 'Commercial directory' : 'Commercial metadata unavailable'}
              </p>
              {groups.map(floor => {
                const entries = directory.entries.filter(entry => entry.floorCode === floor.code)
                if (!entries.length) return null
                return (
                  <div key={floor.code ?? 'unassigned'} className="commerce-floor-group">
                    <div className="commerce-floor-heading">
                      <strong>{[floor.code, floor.name].filter(Boolean).join(' · ')}</strong>
                    </div>
                    <ul className="commerce-store-list">
                      {entries.map(entry => {
                        const { commercial, spatial, match } = entry
                        const status = match === 'conflict' ? 'Directory mismatch'
                          : commercial ? `${state.isStale ? 'Last known: ' : ''}${formatStoreStatusLabel(commercial.status)}`
                            : 'Commercial status unconfirmed'
                        return (
                          <li key={entry.slug} className="commerce-store-item"
                            data-status={!state.isStale && match !== 'conflict' ? commercial?.status : undefined}>
                            <span>
                              {commercial?.name ?? spatial?.name ?? entry.slug}
                              {spatial && match !== 'conflict' ? ` · ${spatial.category}` : ''}
                            </span>
                            <span>
                              {status}
                              {commercial?.status === 'active' && match !== 'conflict' && (
                                <> · {commercial.published_product_count} published</>
                              )}
                              {entry.showroom ? ' · Walk-in via West Concourse' : ' · 3D destination unavailable'}
                            </span>
                            {entry.showroom && (
                              <button type="button" className="commerce-retry-btn" onClick={() => navigate(onShowroom)}>Open NexTech preview</button>
                            )}
                            {match !== 'conflict' && commercial?.status === 'active' && !state.isStale && (
                              <button type="button" className="commerce-retry-btn" onClick={() => navigate(() => onCatalogue(entry.slug))}>
                                Browse {commercial.name}
                              </button>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )
              })}
            </div>
          </details>
          <button
            type="button"
            className="commerce-retry-btn"
            disabled={state.status === 'loading'}
            onClick={retry}
          >
            {state.status === 'loading' ? 'Syncing…' : state.status === 'error' ? 'Retry' : compact ? 'Refresh catalogue' : 'Refresh'}
          </button>
        </div>
      </div>
    </section>
  )
}
