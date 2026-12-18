import { lazy, Suspense, useMemo, useState } from 'react'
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

export default function App() {
  const [view, setView] = useState<'explore' | 'showroom' | 'product' | 'exterior' | 'atrium'>('showroom')
  const [product, setProduct] = useState<ProductDefinition>(featuredProduct)
  const [usePremium, setUsePremium] = useState(true)
  const collection = useMemo(() => isPreview && usePremium
    ? productCatalogue.map(item => previewProduct(item, import.meta.env.BASE_URL)) : productCatalogue, [usePremium])
  return (
    <main className="showcase">
      <header className="masthead">
        <div><span>Mall</span>Verse</div>
        <nav aria-label="Experience">
          {(
            [
              ['explore', 'Explore Mall'],
              ['showroom', 'NexTech Showroom'],
              ['exterior', 'Mall Exterior'],
              ['atrium', 'Grand Atrium'],
              ['product', 'Product Experience'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              aria-pressed={view === id}
              onClick={event => {
                setView(id)
                if (event.detail > 0) event.currentTarget.blur()
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      {isPreview && (view === 'explore' || view === 'showroom' || view === 'product') && (
        <label className="product-picker">
          Local collection
          <select value={usePremium ? 'premium' : 'original'}
            onChange={event => setUsePremium(event.target.value === 'premium')}>
            <option value="premium">Premium candidates</option>
            <option value="original">Original collection</option>
          </select>
        </label>
      )}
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
      ) : (
        <>
          <label className="product-picker">
            Choose a product
            <select value={product.id} onChange={event => {
              const selection = productCatalogue.find(item => item.id === event.target.value)
              if (selection) setProduct(selection)
            }}>
              {productCatalogue.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <ProductViewer product={collection.find(item => item.id === product.id) ?? product} />
        </>
      )}
    </main>
  )
}
