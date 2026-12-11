import ProductViewer from './products/ProductViewer'
import { productCatalogue } from './products/catalog'
import './App.css'

const [featuredProduct] = productCatalogue

export default function App() {
  return (
    <main className="showcase">
      <header className="masthead"><span>Mall</span>Verse</header>
      <ProductViewer product={featuredProduct} />
    </main>
  )
}
