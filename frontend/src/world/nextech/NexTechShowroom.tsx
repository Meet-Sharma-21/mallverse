import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { NeutralToneMapping } from 'three'
import { lightShowroom } from './lighting'
import { buildShowroom } from './architecture'
import { viewpoints, type Viewpoint } from './layout'
import { loadSurfaceImages, type SurfaceImages } from './surfaceMaps'
import { productCatalogue } from '../../products/catalog'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from './productSelection'
import { ShowroomProducts } from './ShowroomProducts'
import { ShowroomCamera } from './ShowroomCamera'
import './showroom.css'

function ShowroomFallback() {
  return <p className="zone-message" role="alert">The showroom could not open. Enable WebGL 2 and hardware acceleration, then refresh.</p>
}

class ZoneBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <ShowroomFallback /> : this.props.children }
}

export function NexTechZone({ images }: { images: SurfaceImages }) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { gl, scene, invalidate } = get()
    const { zone, dispose } = buildShowroom(images, Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1)
    scene.add(zone)
    const releaseZone = () => {
      scene.remove(zone)
      dispose()
    }
    try {
      const releaseLighting = lightShowroom(scene, gl)
      invalidate()
      return () => {
        releaseLighting()
        releaseZone()
      }
    } catch (error) {
      releaseZone()
      throw error
    }
  }, [get, images])
  return null
}

export default function NexTechShowroom({ products }: { products: readonly ProductDefinition[] }) {
  const [productStatus, setProductStatus] = useState('')
  const [available, setAvailable] = useState<ProductSelection[]>([])
  const [selected, setSelected] = useState<ProductSelection | null>(null)
  const [hovered, setHovered] = useState<ProductSelection | null>(null)
  const [requested, setRequested] = useState<ProductSelection | null>(null)
  const [cameraStatus, setCameraStatus] = useState('')
  const closeUp = requested && available.includes(requested) ? requested : null
  const closeUpName = productCatalogue.find(product => product.id === closeUp?.productId)?.name
  const backButton = useRef<HTMLButtonElement>(null)
  const viewButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const productMenu = useRef<HTMLElement>(null)
  const dismissButton = useRef<HTMLButtonElement>(null)
  const selectedName = productCatalogue.find(product => product.id === selected?.productId)?.name
  const hoveredName = productCatalogue.find(product => product.id === hovered?.productId)?.name
  const [view, setView] = useState<Viewpoint>('aisle')
  const [revision, setRevision] = useState(0)
  const [images, setImages] = useState<SurfaceImages | null>(null)
  useEffect(() => {
    let active = true
    void loadSurfaceImages().then(result => {
      if (active) setImages(result)
    })
    return () => { active = false }
  }, [])
  const onSelect = useCallback((product: ProductSelection | null) => {
    setSelected(product)
    setCameraStatus('')
    if (!product) setRequested(null)
  }, [])
  const onUnavailable = useCallback(() => {
    restoreFocus.current = true
    setRequested(null)
    setCameraStatus('A clear close-up is unavailable from this display.')
  }, [])
  const back = useCallback(() => {
    restoreFocus.current = true
    setRequested(null)
    setHovered(null)
  }, [])

  useLayoutEffect(() => {
    if (closeUp) backButton.current?.focus({ preventScroll: true })
    else if (restoreFocus.current) {
      viewButton.current?.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [closeUp])

  useEffect(() => {
    if (!selected && !closeUp) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (closeUp) { back(); return }
      if (document.activeElement === dismissButton.current) productMenu.current?.focus()
      setSelected(null)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [back, closeUp, selected])

  function reset() {
    setHovered(null)
    setView('aisle')
    setRevision(value => value + 1)
  }
  return (
    <section className="zone-view" aria-labelledby="zone-title">
      <h1 id="zone-title">NexTech Showroom</h1>
      <ZoneBoundary>
        <div className="zone-stage" data-product-hovered={!!hoveredName}>
          {images ? <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="percentage"
            camera={{ fov: 64, near: 0.08, far: 60 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1 }}
            fallback={<ShowroomFallback />}>
            <NexTechZone images={images} />
            <ShowroomProducts products={products} onStatus={setProductStatus}
              onAvailable={setAvailable} onHover={setHovered} onSelect={onSelect} />
            <ShowroomCamera view={view} revision={revision} closeUp={closeUp} onUnavailable={onUnavailable} />
          </Canvas> : <p className="zone-message" role="status">Loading showroom materials…</p>}
          {hoveredName && <span className="zone-product-hint" aria-hidden="true">{hoveredName}</span>}
        </div>
        {productStatus && <p role="status">{productStatus}</p>}
        {images && (!images.marble || !images.metal) && <p role="status">
          Using a simplified finish for {[
            !images.marble && 'marble', !images.metal && 'titanium',
          ].filter(Boolean).join(' and ')}. Reopen the showroom to retry.
        </p>}
        <div className="zone-controls">
          <p>Click or tap a product · Drag to orbit · Scroll or pinch to zoom</p>
          <label>Viewpoint
            <select disabled={!!closeUp} value={view} onChange={event => {
              setHovered(null)
              setView(event.target.value as Viewpoint)
            }}>
              {(Object.keys(viewpoints) as Viewpoint[]).map(key =>
                <option key={key} value={key}>{viewpoints[key].label}</option>)}
            </select>
          </label>
          <button type="button" disabled={!!closeUp} onClick={reset}>Reset view</button>
        </div>
        <div className="zone-controls zone-selection">
          {available.length > 0 && <details className="zone-product-menu">
            <summary ref={productMenu}>Choose a product</summary>
            <div>
              {available.map(item => (
                <button key={item.displayLocationId} type="button" aria-pressed={selected === item}
                  onClick={() => onSelect(item)}>
                  {productCatalogue.find(product => product.id === item.productId)?.name}
                </button>
              ))}
            </div>
          </details>}
          {closeUpName && <div className="zone-selection-panel">
            <span>Viewing {closeUpName}</span>
            <button ref={backButton} type="button" onClick={back}>Back to showroom</button>
          </div>}
          <div className="zone-selection-panel" hidden={!selectedName || !!closeUp}>
            <span role="status">{selectedName}</span>
            <button ref={viewButton} type="button" onClick={() => {
              setCameraStatus('')
              setHovered(null)
              setRequested(selected)
            }}>View product</button>
            <button ref={dismissButton} type="button" onClick={() => {
              productMenu.current?.focus()
              onSelect(null)
            }}>Dismiss</button>
          </div>
        </div>
        {cameraStatus && <p role="status">{cameraStatus}</p>}
      </ZoneBoundary>
    </section>
  )
}
