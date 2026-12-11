import { Component, lazy, Suspense, useCallback, useState, useSyncExternalStore, type ReactNode } from 'react'
import './ProductViewer.css'

const ProductScene = lazy(() => import('./ProductScene'))
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
function subscribeMotion(listener: () => void) {
  motionPreference.addEventListener('change', listener)
  return () => motionPreference.removeEventListener('change', listener)
}

class ViewerBoundary extends Component<{ children: ReactNode }> {
  state = { message: '' }

  static getDerivedStateFromError(error: Error) {
    const modelFailed = /white-wireless-headphones/i.test(error.message)
    return { message: modelFailed
      ? 'The headphone model could not load. Refresh the page to try again.'
      : 'The 3D viewer could not start. Enable WebGL 2 and hardware acceleration, then refresh.' }
  }

  render() {
    return this.state.message
      ? <p className="viewer-message" role="alert">{this.state.message}</p>
      : this.props.children
  }
}

export default function ProductViewer() {
  const [ready, setReady] = useState(false)
  const [reset, setReset] = useState(0)
  const [rotating, setRotating] = useState(false)
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => motionPreference.matches)
  const onReady = useCallback(() => setReady(true), [])
  const stopRotation = useCallback(() => setRotating(false), [])

  return (
    <section className="product" aria-labelledby="product-title">
      <p className="product-label">Product Experience</p>
      <h1 id="product-title">White Wireless Headphones</h1>
      <ViewerBoundary>
        <div className="product-stage">
          <Suspense fallback={null}>
            <ProductScene reset={reset} rotating={rotating && !reducedMotion}
              reducedMotion={reducedMotion} onReady={onReady} onInteract={stopRotation} />
          </Suspense>
          {!ready && <p className="viewer-message" role="status">Loading headphones…</p>}
        </div>
        <div className="product-toolbar">
          <p>Drag to orbit <span aria-hidden="true">·</span> Scroll or pinch to zoom</p>
          <div className="product-actions">
            <button disabled={!ready} onClick={() => { stopRotation(); setReset(value => value + 1) }}>
              Reset camera
            </button>
            <button disabled={!ready || reducedMotion} aria-pressed={rotating && !reducedMotion}
              title={reducedMotion ? 'Disabled by your reduced-motion preference' : undefined}
              onClick={() => setRotating(value => !value)}>Auto-rotate</button>
          </div>
        </div>
      </ViewerBoundary>
    </section>
  )
}
