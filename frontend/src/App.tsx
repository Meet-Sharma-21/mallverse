import { lazy, Suspense, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CustomerOverlay, type Overlay } from './customerOverlay'
import { SiteHeader } from './SiteHeader'
import { SiteFooter } from './SiteFooter'
import { sitePage, type SitePage } from './editorial/routes'
import Arrival from './home/Arrival'
import type { ProductSummary } from './api/index.ts'
import { CommerceProvider } from './commerce/CommerceContext'
import { CommerceStatusBar } from './commerce/CommerceStatusBar'
import { useCommerce } from './commerce/useCommerce'
import { ProductGallery } from './commerce/ProductGallery'
import { ProductDetailsPanel } from './commerce/ProductDetailsPanel.tsx'
import { catalogueIdentity, type DefaultSkuCandidate } from './commerce/productDetail.ts'
import type { ProductDefinition } from './products/types'
import ProductViewer from './products/ProductViewer'
import { productCatalogue } from './products/catalog'
import { premiumPreviewMode, previewProduct } from './products/premiumPreview'
import './App.css'

const Editorial = lazy(() => import('./editorial/Editorial'))
const CatalogueView = lazy(() => import('./commerce/CatalogueView').then(module => ({ default: module.CatalogueView })))
const NexTechShowroom = lazy(() => import('./world/nextech/NexTechShowroom'))
const MallExterior = lazy(() => import('./world/exterior/MallExterior'))
const GrandAtrium = lazy(() => import('./world/atrium/GrandAtrium'))
const isPreview = import.meta.env.DEV && import.meta.env.MODE === premiumPreviewMode
const [featuredProduct] = productCatalogue
const experiences = [
  ['explore', 'Walk in the mall'],
  ['discover', 'Explore'],
  ['showroom', 'NexTech Showroom'],
  ['exterior', 'Mall Exterior'],
  ['atrium', 'Grand Atrium'],
  ['catalogue', 'Catalogue'],
  ['product', 'Product Experience'],
] as const
type Experience = typeof experiences[number][0]

function currentHash() {
  return location.hash
}

function subscribeToNavigation(update: () => void) {
  window.addEventListener('hashchange', update)
  return () => window.removeEventListener('hashchange', update)
}

type CatalogueEntry = Readonly<{
  item: ProductSummary
  descriptor?: ProductDefinition
  defaultSkuMeta?: DefaultSkuCandidate
}>

function AppContent({ view, page, initialProductId, menuOpen, onMenu }: {
  page?: SitePage
  view?: Experience
  initialProductId?: string
  menuOpen: boolean
  onMenu: (open: boolean) => void
}) {
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [settings, setSettings] = useState<HTMLDivElement | null>(null)
  const [searchRequest, requestSearch] = useState(0)
  const immersive = !page && (!view || view === 'explore' || view === 'discover')
  // The experience hashes are routes, so the browser has no anchor to scroll to.
  useLayoutEffect(() => {
    if (!immersive && !page) window.scrollTo({ top: 0, behavior: 'instant' })
  }, [view, immersive, page])
  const { getProductView } = useCommerce()
  const activeProduct = useMemo(
    () => (initialProductId ? productCatalogue.find(item => item.id === initialProductId) : undefined) ?? featuredProduct,
    [initialProductId],
  )
  const [catalogueEntry, setCatalogueEntry] = useState<CatalogueEntry | null>(null)
  const browsing = view === 'catalogue' && !catalogueEntry
  const [directoryStore, setDirectoryStore] = useState('')
  const catalogueTrigger = useRef<HTMLButtonElement | null>(null)
  const catalogueScroll = useRef(0)
  const catalogueBack = useRef<HTMLButtonElement>(null)
  const detailTitle = useId()
  const [usePremium, setUsePremium] = useState(true)
  const collection = useMemo(() => isPreview && usePremium
    ? productCatalogue.map(item => previewProduct(item, import.meta.env.BASE_URL)) : productCatalogue, [usePremium])

  const openCatalogueProduct = useCallback((
    item: ProductSummary,
    trigger: HTMLButtonElement,
    descriptor?: ProductDefinition,
    defaultSkuMeta?: DefaultSkuCandidate,
  ) => {
    catalogueTrigger.current = trigger
    catalogueScroll.current = window.scrollY
    setCatalogueEntry({ item, descriptor, defaultSkuMeta })
  }, [])

  useLayoutEffect(() => {
    if (view !== 'catalogue') return
    if (catalogueEntry) {
      window.scrollTo({ top: 0, behavior: 'instant' })
      catalogueBack.current?.focus({ preventScroll: true })
    } else if (catalogueTrigger.current) {
      window.scrollTo({ top: catalogueScroll.current, behavior: 'instant' })
      catalogueTrigger.current.focus({ preventScroll: true })
      catalogueTrigger.current = null
    }
  }, [catalogueEntry, view])

  const catalogueDescriptor = catalogueEntry?.descriptor
  const catalogueModel = catalogueDescriptor
    ? collection.find(item => item.id === catalogueDescriptor.id && item.storeId === catalogueDescriptor.storeId)
    : undefined

  const directory = (
    <CommerceStatusBar compact onShowroom={() => {
      setCatalogueEntry(null)
      location.hash = 'showroom'
    }} onCatalogue={store => {
      catalogueTrigger.current = null
      setCatalogueEntry(null)
      requestSearch(0)
      setDirectoryStore(store)
      location.hash = 'catalogue'
    }} />
  )

  const previewSelector = (
    <label className="product-picker">
      Local collection
      <select value={usePremium ? 'premium' : 'original'}
        onChange={event => setUsePremium(event.target.value === 'premium')}>
        <option value="premium">Premium candidates</option>
        <option value="original">Original collection</option>
      </select>
    </label>
  )

  // Home and the walk-in mall share a visit. Leave any previous product
  // inspection behind when the customer opens the shop again.
  const resetShop = () => {
    catalogueTrigger.current = null
    setCatalogueEntry(null)
    setDirectoryStore('')
    if (browsing) window.scrollTo({ top: 0, behavior: 'instant' })
  }

  const openShop = () => { requestSearch(0); resetShop() }

  return <CustomerOverlay value={overlay}>
    <SiteHeader journal={page?.section === 'blog'} shopping={view === 'catalogue'} discovering={view === 'discover'}
      onOverlay={setOverlay} onMenu={onMenu} onSettings={setSettings} onShop={openShop} onSearch={() => {
        if (!browsing) resetShop()
        location.hash = 'catalogue'
        requestSearch(value => value + 1)
      }}>
      {directory}
      <a href="#about">About MallVerse</a>
      <a href="#help">Help Centre</a>
      <a href="#contact">Contact</a>
      <details>
        <summary>Destinations</summary>
        {experiences.map(([id, label]) => id !== 'catalogue' && id !== 'discover' && id !== view &&
          !(id === 'explore' && view === 'discover') && <a key={id} href={`#${id}`}>{label}</a>)}
      </details>
      {isPreview && (immersive || view === 'showroom' || view === 'product' || catalogueModel) && previewSelector}
    </SiteHeader>
    {page ? (
      <Suspense fallback={<main className="showcase" aria-busy="true" />}>
        <Editorial key={page.section + '/' + page.slug} page={page} onShop={openShop} />
      </Suspense>
    ) : immersive ? (
      <Arrival exploring={!!view} discovering={view === 'discover'} products={collection} menuOpen={menuOpen || !!overlay} settings={settings} />
    ) : (
    <div className={browsing ? 'showcase boutique' : 'showcase'}>
      <main>
      {view === 'catalogue' && (
        <Suspense fallback={<p role="status">Opening Shop Online…</p>}>
          <CatalogueView key={directoryStore} initialStore={directoryStore} searchRequest={searchRequest}
            descriptors={collection} onOpenProduct={openCatalogueProduct} hidden={!!catalogueEntry} />
        </Suspense>
      )}
      {view === 'showroom' ? (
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
              <span aria-hidden="true">←</span> Back to Catalogue
            </button>
          </div>
          <section className="boutique-detail" aria-labelledby={detailTitle}>
            {catalogueModel && <ProductGallery key={catalogueModel.id} product={catalogueModel} name={catalogueEntry.item.name} />}
            <div className="boutique-information">
              <p className="catalogue-eyebrow">{catalogueEntry.item.store.name}</p>
              <ProductDetailsPanel identity={catalogueIdentity(catalogueEntry.item)} fallbackName={catalogueEntry.item.name}
                titleId={detailTitle} declaredSku={catalogueEntry.item.default_variant_sku} model={catalogueModel}
                declaredDefault={catalogueEntry.defaultSkuMeta} detailPage />
              {!catalogueModel && <p className="product-meta">3D preview unavailable for this product.</p>}
            </div>
          </section>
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
    )}
    {(page || view === 'catalogue' || view === 'product') && <SiteFooter onShop={openShop} />}
  </CustomerOverlay>
}

export default function App() {
  const [menuOpen, setMenuOpen] = useState(false)
  const hash = useSyncExternalStore(subscribeToNavigation, currentHash)
  const page = sitePage(hash)
  const productId = hash.startsWith('#product/') ? hash.slice('#product/'.length) : undefined
  const view = productId !== undefined ? 'product' : experiences.find(([id]) => hash === '#' + id)?.[0]
  return (
    <CommerceProvider enabled={!!view || menuOpen} knownDescriptors={productCatalogue}>
      <AppContent page={page} menuOpen={menuOpen} onMenu={setMenuOpen} view={view} initialProductId={productId} />
    </CommerceProvider>
  )
}
