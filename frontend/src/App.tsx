import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Arrival from './home/Arrival'
import type { ProductSummary } from './api/index.ts'
import { CatalogueView, CommerceProvider, CommerceStatusBar, useCommerce } from './commerce/index.ts'
import { ProductDetailsPanel } from './commerce/ProductDetailsPanel.tsx'
import { catalogueIdentity, type DefaultSkuCandidate } from './commerce/productDetail.ts'
import type { ProductDefinition } from './products/types'
import ProductViewer from './products/ProductViewer'
import { productCatalogue } from './products/catalog'
import { premiumPreviewMode, previewProduct } from './products/premiumPreview'
import './App.css'

const NexTechShowroom = lazy(() => import('./world/nextech/NexTechShowroom'))
const MallExterior = lazy(() => import('./world/exterior/MallExterior'))
const GrandAtrium = lazy(() => import('./world/atrium/GrandAtrium'))
const MallExperience = lazy(() => import('./world/mall/MallExperience'))
const isPreview = import.meta.env.DEV && import.meta.env.MODE === premiumPreviewMode
const [featuredProduct] = productCatalogue
const experiences = [
  ['explore', 'Explore Mall'],
  ['showroom', 'NexTech Showroom'],
  ['exterior', 'Mall Exterior'],
  ['atrium', 'Grand Atrium'],
  ['catalogue', 'Catalogue'],
  ['product', 'Product Experience'],
] as const
type Experience = typeof experiences[number][0]

function currentView() {
  if (location.hash.startsWith('#product/')) return 'product'
  return experiences.find(([id]) => location.hash === '#' + id)?.[0]
}

function currentProductId() {
  return location.hash.startsWith('#product/') ? location.hash.slice('#product/'.length) : undefined
}

function subscribeToNavigation(update: () => void) {
  window.addEventListener('hashchange', update)
  return () => window.removeEventListener('hashchange', update)
}

type CatalogueEntry = Readonly<{
  item: ProductSummary
  inspect: boolean
  descriptor?: ProductDefinition
  defaultSkuMeta?: DefaultSkuCandidate
}>

function AppContent({ view, initialProductId }: { view: Experience; initialProductId?: string }) {
  // The experience hashes are routes, so the browser has no anchor to scroll to.
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [])
  const { getProductView } = useCommerce()
  const activeProduct = useMemo(
    () => (initialProductId ? productCatalogue.find(item => item.id === initialProductId) : undefined) ?? featuredProduct,
    [initialProductId],
  )
  const [catalogueEntry, setCatalogueEntry] = useState<CatalogueEntry | null>(null)
  const [directoryStore, setDirectoryStore] = useState('')
  const catalogueTrigger = useRef<HTMLButtonElement | null>(null)
  const catalogueBack = useRef<HTMLButtonElement>(null)
  const detailTitle = useId()
  const [usePremium, setUsePremium] = useState(true)
  const collection = useMemo(() => isPreview && usePremium
    ? productCatalogue.map(item => previewProduct(item, import.meta.env.BASE_URL)) : productCatalogue, [usePremium])

  const openCatalogueProduct = useCallback((
    item: ProductSummary,
    trigger: HTMLButtonElement,
    inspect: boolean,
    descriptor?: ProductDefinition,
    defaultSkuMeta?: DefaultSkuCandidate,
  ) => {
    catalogueTrigger.current = trigger
    setCatalogueEntry({ item, inspect, descriptor, defaultSkuMeta })
  }, [])

  useEffect(() => {
    if (view !== 'catalogue') return
    if (catalogueEntry) catalogueBack.current?.focus()
    else {
      catalogueTrigger.current?.focus({ preventScroll: true })
      catalogueTrigger.current = null
    }
  }, [catalogueEntry, view])

  const catalogueDescriptor = catalogueEntry?.descriptor
  const catalogueModel = catalogueEntry?.inspect && catalogueDescriptor
    ? collection.find(item => item.id === catalogueDescriptor.id && item.storeId === catalogueDescriptor.storeId)
    : undefined

  return (
    <div className="showcase">
      <header className="masthead">
        <a className="home-link" href="#" aria-label="MallVerse home" title="Return home">
          <svg aria-hidden="true" width="18" height="16" viewBox="0 0 18 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M17 8H2m6-6L2 8l6 6" />
          </svg>
          <span>Mall</span>Verse
        </a>
        <nav aria-label="Experience">
          {experiences.map(([id, label]) => (
            <button
              key={id}
              aria-pressed={view === id}
              onClick={event => {
                catalogueTrigger.current = null
                setCatalogueEntry(null)
                setDirectoryStore('')
                location.hash = id
                if (event.detail > 0) event.currentTarget.blur()
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main>
      <CommerceStatusBar onShowroom={() => {
        setCatalogueEntry(null)
        location.hash = 'showroom'
      }} onCatalogue={store => {
        catalogueTrigger.current = null
        setCatalogueEntry(null)
        setDirectoryStore(store)
        location.hash = 'catalogue'
      }} />
      {isPreview && (view === 'explore' || view === 'showroom' || view === 'product' || catalogueModel) && (
        <label className="product-picker">
          Local collection
          <select value={usePremium ? 'premium' : 'original'}
            onChange={event => setUsePremium(event.target.value === 'premium')}>
            <option value="premium">Premium candidates</option>
            <option value="original">Original collection</option>
          </select>
        </label>
      )}
      {view === 'catalogue' && <CatalogueView key={directoryStore} initialStore={directoryStore}
        descriptors={collection} onOpenProduct={openCatalogueProduct} hidden={!!catalogueEntry} />}
      {view === 'explore' ? (
        <Suspense key="explore" fallback={<p role="status">Loading Explore Mall…</p>}>
          <MallExperience products={collection} />
        </Suspense>
      ) : view === 'showroom' ? (
        <Suspense key="showroom" fallback={<p role="status">Loading NexTech Showroom…</p>}>
          <NexTechShowroom products={collection} />
        </Suspense>
      ) : view === 'exterior' ? (
        <Suspense key="exterior" fallback={<p role="status">Loading Mall Exterior…</p>}>
          <MallExterior />
        </Suspense>
      ) : view === 'atrium' ? (
        <Suspense key="atrium" fallback={<p role="status">Loading Grand Atrium…</p>}>
          <GrandAtrium />
        </Suspense>
      ) : view === 'catalogue' ? (
        catalogueEntry && <>
          <div className="catalogue-return-bar">
            <button ref={catalogueBack} type="button" className="catalogue-btn" onClick={() => setCatalogueEntry(null)}>
              Back to Catalogue
            </button>
          </div>
          {catalogueModel ? <ProductViewer product={catalogueModel} catalogueDefaultSku={catalogueEntry.item.default_variant_sku}
            catalogueDefault={catalogueEntry.defaultSkuMeta} /> : (
            <section className="catalogue-view catalogue-product-detail" aria-labelledby={detailTitle}>
              <p className="catalogue-eyebrow">Catalogue</p>
              <ProductDetailsPanel identity={catalogueIdentity(catalogueEntry.item)} fallbackName={catalogueEntry.item.name}
                titleId={detailTitle} declaredSku={catalogueEntry.item.default_variant_sku}
                declaredDefault={catalogueEntry.defaultSkuMeta} detailPage />
              {!catalogueEntry.descriptor && <p className="product-meta">3D preview unavailable for this product.</p>}
            </section>
          )}
        </>
      ) : (
        <>
          <label className="product-picker">
            Choose a product
            <select value={activeProduct.id} onChange={event => {
              const selection = collection.find(item => item.id === event.target.value)
              if (selection) location.hash = `product/${selection.id}`
            }}>
              {collection.map(item => {
                const commerce = getProductView(item.id, item.storeId)
                const optionName = commerce.name ?? item.name
                const optionLabel = commerce.priceLabel ? `${optionName} · ${commerce.priceLabel}` : optionName
                return <option key={item.id} value={item.id}>{optionLabel}</option>
              })}
            </select>
          </label>
          <ProductViewer product={collection.find(item => item.id === activeProduct.id) ?? activeProduct} />
        </>
      )}
      </main>
    </div>
  )
}

export default function App() {
  const view = useSyncExternalStore(subscribeToNavigation, currentView)
  const productId = useSyncExternalStore(subscribeToNavigation, currentProductId)
  if (!view) return <Arrival experiences={experiences} />
  return (
    <CommerceProvider knownDescriptors={productCatalogue}>
      <AppContent view={view} initialProductId={productId} />
    </CommerceProvider>
  )
}
