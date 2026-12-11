import { lazy, Suspense } from 'react'
import './App.css'

const RenderTest = lazy(() => import('./engine/rendering/RenderTest'))

function App() {
  return (
    <main className="welcome">
      <h1>MallVerse</h1>
      <p className="tagline">Walk. Explore. Shop. Beyond Reality.</p>
      <p className="status">Frontend foundation successfully initialised.</p>
      <Suspense fallback={<p className="status" role="status">Loading 3D rendering test…</p>}>
        <RenderTest />
      </Suspense>
    </main>
  )
}

export default App
