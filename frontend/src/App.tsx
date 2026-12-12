import { lazy, Suspense, useState } from 'react'
import ProductViewer from './products/ProductViewer'
import { productCatalogue } from './products/catalog'
import './App.css'

const NexTechShowroom = lazy(() => import('./world/nextech/NexTechShowroom'))
const [featuredProduct] = productCatalogue

export default function App() {
  const [view, setView] = useState<'showroom' | 'product'>('showroom')
  const [product, setProduct] = useState(featuredProduct)
  return (
    <main className="showcase">
      <header className="masthead">
        <div><span>Mall</span>Verse</div>
        <nav aria-label="Experience">
          <button aria-pressed={view === 'showroom'} onClick={() => setView('showroom')}>NexTech Showroom</button>
          <button aria-pressed={view === 'product'} onClick={() => setView('product')}>Product Experience</button>
        </nav>
      </header>
      {view === 'showroom' ? (
        <Suspense fallback={<p role="status">Loading NexTech Showroom…</p>}>
          <NexTechShowroom />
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
          <ProductViewer product={product} />
        </>
      )}
    </main>
  )
}
